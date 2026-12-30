#!/usr/bin/env node
// Prerenders every public deal page into dist/client, so the Worker can hand it back from the asset
// binding without rendering anything. Deal pages, city guides and their share cards are packed many
// to a file (app/deploy-packs.mjs, writePacks below): a deploy may hold 20,000 files, and a file for
// each would be four per deal. The home page, the seven static pages and
// the two sign-in shells are baked the same way for every locale (STATIC_PAGES), and sitemap.xml and
// robots.txt too (see bakeCrawlerFiles).
//
// Why this exists
// ---------------
// One deal page render costs several D1 queries and a full React SSR pass, which does not reliably
// fit in the platform's per-request CPU limit. The colo cache in worker/index.ts fixes every
// request after the first, but it cannot fix the first — the cache has to be populated by a render
// that might itself be killed. Baking the HTML at build time removes the render from the request
// path entirely. Assets that match a path are served without invoking the Worker at all, so they
// keep answering even when rendered routes cannot.
//
// Why the pages are rendered here rather than by `vinext build`
// -------------------------------------------------------------
// vinext does have a prerender phase, but it drives the built bundle in plain Node and passes
// `process.env` as the Worker env (see node_modules/vinext/dist/server/prod-server.js). There is
// no D1 there, so a deal page cannot render — which is also why tests/rendered-html.test.mjs only
// covers pages that never touch the database. This script supplies the missing half: a real
// SQLite database holding a copy of production, exposed through a D1-shaped facade, reached by
// aliasing the `cloudflare:workers` module the app imports `env` from.
//
// The copy is local and thrown away. That matters beyond speed: rendering a sponsored deal page
// runs an `UPDATE sponsorships SET clicks=clicks+1`, so pointing this at the live database would
// silently inflate every sponsor's click count by one per locale per deploy.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { PACK_INDEX_PATH, buildPacks, packPath } from "../app/deploy-packs.mjs";
import { renderDealImage } from "./deal-og.mjs";
import { cityCardData, renderCityImage } from "./city-og.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_DIR = path.join(ROOT, "dist", "client");
const SERVER_ENTRY = path.join(ROOT, "dist", "server", "index.js");
const ORIGIN = "https://radar.cheap";
// Every locale the app routes, not just the one the sitemap lists. The sitemap names the English
// URL for each deal and points at the other two through hreflang alternates, so reading it alone
// would leave /fr and /es rendering on the Worker for every request — the languages least likely
// to have a warm colo cache. Kept in step with i18n/routing.ts by tests/prerender.test.mjs.
const LOCALES = ["en", "fr", "es"];

// A slug becomes a filename, so anything outside this set is left to render dynamically rather
// than guessed at — a slug with a slash or an encoded character in it would otherwise write
// outside the directory it belongs in.
const SAFE_SLUG = /^[A-Za-z0-9._-]+$/;

// The pages baked for every locale besides the deal pages, as the path under the locale: the home
// page, the seven static pages, and the bare sign-in and sign-up shells - 30 files. None reads anything
// about its reader, and only the home page and the link-in-bio page read D1 (the home page's list of
// recently checked deals and the city guides, app/home-listings.ts; /links' guide list), which is the
// same for everyone and which this bakes from the copy
// of production below - so the file is the page every signed-out reader of that address gets,
// and it was being rendered once per colo per deploy, then again every fifteen minutes, to produce
// the same bytes. The Worker serves each ahead of its colo cache (BAKED_PAGES in worker/index.ts),
// and wrangler.jsonc routes each to the Worker first; tests/prerender.test.mjs keeps the three lists
// in step.
//
// The sign-in shells render only in a build that carries Clerk's publishable key
// (VITE_CLERK_PUBLISHABLE_KEY, which the deploy's build step has): without it <SignIn/> has no
// provider and the page is a 500, which fails this script - as it should, since the deployed page
// would be broken too.
const STATIC_PAGES = ["", "/terms", "/privacy", "/support", "/age-suitability", "/for-restaurants", "/for-creators", "/links", "/sign-in", "/sign-up"];

// The pages whose forms carry the Turnstile widget, rendered with the site key the Worker passes
// every render (x-turnstile-site-key). A bake made without it would ship a form whose challenge
// never loads, to everyone, until the next deploy.
const TURNSTILE_PAGES = new Set(["", "/for-creators", "/for-restaurants"]);

// Why a rendered page must not be baked, or null when it can be. A status other than 200 and a page
// cut off before </html> are the plain cases. The third is a page that rendered an error inside a
// 200: when something under a Suspense boundary throws on the server - one of vinext's own, around
// the streamed metadata, or a library's - React does not fail the response. It answers 200, ends
// the document properly, and leaves that boundary for the browser to render again, marked one of
// two ways: "<!--$!-->" in place of the boundary when it failed before it was written, or a
// `$RX("B:0", ...)` script after it when it failed while the response was streaming (both from
// react-dom/server; tests/prerender.test.mjs renders each and holds this to them). Served live,
// that is one reader's bad render. Baked, it is what everyone gets until the next deploy, and the
// deploy's own check cannot see it: it compares the served bytes with this very file, and a bad
// file matches itself.
function bakeProblem(status, html) {
  if (status !== 200) return String(status);
  if (!html.includes("</html>")) return "cut off before </html>";
  if (html.includes("<!--$!-->") || html.includes('$RX("')) return "part of the page failed to render (React left it to the browser)";
  return null;
}

function log(message) {
  process.stdout.write(`  ${message}\n`);
}

// D1's API is a thin wrapper over SQLite, so this is a straight translation rather than any kind
// of emulation. Only the shapes the app actually uses are implemented; anything else should throw
// loudly here rather than silently return nothing and bake a page with a section missing.
//
// One difference does need translating: node:sqlite builds each row with a null prototype, and D1
// hands back ordinary objects. React refuses a null-prototype object as a prop crossing from a
// server component to a client one, so a page that passed query rows straight to a client
// component rendered fine on the Worker and failed here - 510 pages at once, the day the deal
// page's week list became a client component. Copying each row makes it the object D1 would have
// returned.
const plain = (row) => ({ ...row });

function d1(db) {
  const statement = (sql, binds) => ({
    bind: (...args) => statement(sql, args.map((value) => (typeof value === "boolean" ? Number(value) : value))),
    first: async (column) => {
      const row = db.prepare(sql).get(...binds);
      if (row === undefined) return null;
      return column === undefined ? plain(row) : (row[column] ?? null);
    },
    all: async () => {
      const results = db.prepare(sql).all(...binds).map(plain);
      return { results, success: true, meta: { rows_read: results.length, changes: 0, duration: 0 } };
    },
    run: async () => {
      const info = db.prepare(sql).run(...binds);
      return {
        results: [],
        success: true,
        meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0), duration: 0 },
      };
    },
    raw: async () => db.prepare(sql).all(...binds).map((row) => Object.values(row)),
  });
  return {
    prepare: (sql) => statement(sql, []),
    batch: async (statements) => Promise.all(statements.map((entry) => entry.all())),
    exec: async (sql) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
}

// The app reaches its bindings through `import { env } from "cloudflare:workers"`, a specifier
// Node has never heard of. The built bundle imports it dynamically (a template-literal import, so
// it is not hoisted), which is what makes intercepting it possible at all: this maps the
// specifier onto a data: module that hands back whatever env is installed on globalThis.
function aliasCloudflareWorkers() {
  const source =
    "export const env = globalThis.__PRERENDER_ENV__;\n" +
    // Real waitUntil keeps the isolate alive for background work. Here the process simply must not
    // die on a rejection from work nobody is waiting for.
    "export const waitUntil = (promise) => { if (promise && typeof promise.catch === 'function') promise.catch(() => {}); };\n";
  const url = `data:text/javascript,${encodeURIComponent(source)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "cloudflare:workers") return { url, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
}

function exportProductionDatabase(workDir) {
  // A local run can reuse an export it already has: each one reads the whole database, a real
  // share of the day's D1 read allowance, and a second run an hour later needs nothing newer. CI
  // never sets this, so every deploy still renders from production as it is.
  if (process.env.RADAR_PRERENDER_SQL) {
    log(`using the export at ${process.env.RADAR_PRERENDER_SQL}`);
    return process.env.RADAR_PRERENDER_SQL;
  }
  const sqlPath = path.join(workDir, "production.sql");
  log("exporting production D1...");
  // Through a shell, because npx on Windows is a .cmd and execFile cannot start one directly
  // (EINVAL). The output path is quoted for the same reason: it comes from mkdtemp, and on Windows
  // that sits under a user profile path that frequently contains a space.
  execSync(`npx wrangler d1 export radar --remote --output="${sqlPath}"`, {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  return sqlPath;
}

function openDatabase(sqlPath) {
  const db = new DatabaseSync(":memory:");
  // The dump wraps its inserts in a transaction and may set pragmas; exec runs the whole script.
  db.exec(readFileSync(sqlPath, "utf8"));
  applyPendingMigrations(db);
  return db;
}

// In CI the migrations are applied to production before this runs, so the export already has them
// and this finds nothing to do. Run locally ahead of a push that adds one, the export is the schema
// production has now, and a page that reads a new column 500s here while it would render in CI.
// Applying what d1_migrations does not record makes the local run render what CI will render.
function applyPendingMigrations(db) {
  const applied = new Set(db.prepare("SELECT name FROM d1_migrations").all().map((row) => row.name));
  const pending = readdirSync(path.join(ROOT, "drizzle")).filter((name) => name.endsWith(".sql") && !applied.has(name)).sort();
  for (const name of pending) {
    log(`applying ${name} to the local copy (not yet in production)`);
    db.exec(readFileSync(path.join(ROOT, "drizzle", name), "utf8"));
  }
}

// The deal pages, the city guides and both kinds of share card, as they are baked: kind -> key ->
// what the pack holds for it. A kind and its keys are the Worker's (packedPage and shareCard in
// worker/index.ts): "deals-<locale>" by slug, "guides" by the path under /en/, "og-deals" by slug and
// "og-cities" by the path under /og/cities/. Written out last, by writePacks.
const PACK_KINDS = [...LOCALES.map((locale) => `deals-${locale}`), "guides", "og-deals", "og-cities"];

/** A short hash of what a reader is sent, which the Worker answers as the page's or the card's ETag. */
const tagOf = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** Adds a page to its pack, gzipped: a fifth of its size, in the deploy and in what a request reads. */
function packPage(packs, kind, key, html) {
  const bytes = Buffer.from(html, "utf8");
  // Level 9 costs half a millisecond a page more than the default and is the same bytes every run,
  // so a page that has not changed leaves its pack's file unchanged and the deploy does not upload it.
  packs.get(kind).set(key, { bytes: gzipSync(bytes, { level: 9 }), tag: tagOf(bytes) });
}

/** Adds a share card to its pack as it is: a PNG is already compressed. */
function packCard(packs, kind, key, png) {
  packs.get(kind).set(key, { bytes: png, tag: tagOf(png) });
}

// A share card is flat colour and text, and satori's PNG spends four bytes a pixel on it. Redrawn
// with a palette it is the same picture at under half the size (42 KB to 16 KB for a deal's), which
// is what a preview fetches and most of what the deploy uploads once the pages are gzipped. sharp
// comes with wrangler; where it is missing or refuses an image the card ships as it was drawn.
let sharpLoad = null;
async function smallerPng(png) {
  sharpLoad ??= import("sharp").then((module) => module.default, () => null);
  const sharp = await sharpLoad;
  if (!sharp) return png;
  try {
    const small = await sharp(png).png({ palette: true, effort: 1, compressionLevel: 9 }).toBuffer();
    return small.length < png.length ? small : png;
  } catch {
    return png;
  }
}

/** `work` over `items`, a few at a time: the palette pass runs off the main thread, so cards overlap. */
async function inBatches(items, size, work) {
  for (let start = 0; start < items.length; start += size) await Promise.all(items.slice(start, start + size).map(work));
}
const CARD_BATCH = 4;

// Every pack and the index that says how many each kind has, under dist/client/__baked/packs/. A kind
// with nothing in it still gets its one empty pack, so the Worker finds a file that says the page is
// not there rather than no file at all.
//
// The last thing checked is the number that made this necessary: the files a deploy may hold. Past
// it the upload is refused and the site stays as the last deploy left it, so the count is printed on
// every deploy and a deploy that would be refused fails here, where the log says why.
const DEPLOY_FILE_LIMIT = 20_000;

function countFiles(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) count += entry.isDirectory() ? countFiles(path.join(dir, entry.name)) : 1;
  return count;
}

function writePacks(packs, failures) {
  const index = {};
  let files = 0;
  let bytes = 0;
  for (const [kind, entries] of packs) {
    const built = buildPacks(entries);
    index[kind] = built.length;
    built.forEach((pack, number) => {
      const outPath = path.join(CLIENT_DIR, packPath(kind, number));
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, pack);
      bytes += pack.length;
    });
    files += built.length;
  }
  writeFileSync(path.join(CLIENT_DIR, PACK_INDEX_PATH), JSON.stringify(index), "utf8");
  const entries = [...packs.values()].reduce((sum, kind) => sum + kind.size, 0);
  log(`packed ${entries} pages and share cards into ${files} files (${Math.round(bytes / 1024 / 1024)} MB)`);
  const total = countFiles(CLIENT_DIR);
  log(`dist/client holds ${total} files of the ${DEPLOY_FILE_LIMIT} a deploy may have`);
  if (total > DEPLOY_FILE_LIMIT) failures.push(`dist/client holds ${total} files, more than the ${DEPLOY_FILE_LIMIT} a deploy may have (docs/COSTS.md)`);
}

// sitemap.xml and robots.txt, rendered once here and written into dist/client beside the deal
// pages, so the Worker never renders either for a visitor.
//
// Both used to be rendered on every request. The sitemap is 342 KB — every public deal, three
// hreflang links each — rebuilt from a D1 query, and serializing it alone costs more than a
// request's CPU allowance on a cold isolate; under load the runtime killed it, and the killed
// requests kept their admission slots, so robots.txt then got the Worker's OVERLOADED 503. A
// crawler that gets a 5xx for robots.txt stops crawling the site. As files neither
// can fail that way. Both are listed in run_worker_first, but only so the Worker can send plain
// http to https (the asset layer would serve them over either): it hands the baked file straight
// back from the asset binding, ahead of its admission gate and without rendering anything
// (topLevelFile in worker/index.ts).
//
// app/sitemap.ts and app/robots.ts stay the source: this fetches them through the built Worker,
// exactly as a crawler would, so `vinext dev` (which has no dist/client) and any deploy that skips
// this script keep serving the dynamic versions. That is also why the stand-in asset binding below
// answers 404: finding no baked file, the Worker renders the route. The price is freshness: a deal
// published after a deploy is in the sitemap from the next one. Deploys run at least daily
// (.github/workflows/deploy.yml), and the deal page itself is live the moment it is published.
//
// Files in dist/client are served for every hostname the Worker is bound to, so
// affiliate.radar.cheap/robots.txt is now radar.cheap's, naming radar.cheap's sitemap. The dynamic
// affiliate copy listed hundreds of affiliate.radar.cheap/en/... URLs that answer 404, so that is
// no loss. (www.radar.cheap/robots.txt is a redirect to radar.cheap's, like everything on www.)
const CRAWLER_FILES = [
  { name: "sitemap.xml", looksRight: (body) => body.includes("<urlset") && body.includes("</urlset>") },
  { name: "robots.txt", looksRight: (body) => /^user-agent:/im.test(body) },
];

async function bakeCrawlerFiles(worker, env) {
  const bodies = {};
  for (const { name, looksRight } of CRAWLER_FILES) {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/${name}`, { headers: { host: "radar.cheap" } }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );
    const body = await response.text();
    // Fatal, like a deal page that fails to render: a deploy that shipped an error page as its
    // sitemap would tell every search engine the site had no pages.
    if (!response.ok || !looksRight(body)) throw new Error(`${name} render failed with ${response.status}`);
    writeFileSync(path.join(CLIENT_DIR, name), body, "utf8");
    bodies[name] = body;
  }
  return bodies;
}

// The set of pages to bake is taken from the site's own sitemap rather than re-implementing
// `publicDealPredicate` here. That predicate decides what counts as a public deal — live, active,
// published, not expired past its grace period, not soft-deleted — and a second copy of it in
// this script would drift from the real one without anything failing. Reading the sitemap means
// the prerendered set is exactly the set of URLs the site tells search engines about.
//
// A deal whose slug was rewritten by scripts/backfill-deal-slugs.mjs is also reachable at its old
// /deals/deal-<uuid> path, and this used to bake that path as a second full copy of the page. The
// Worker now answers it with a 301 to the slug (canonicalDealRedirect in worker/index.ts) before
// it would ever look for a file, so only the slug is baked.
function dealSlugsFromSitemap(xml) {
  const slugs = new Set();
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const segments = new URL(match[1]).pathname.split("/").filter(Boolean);
    const dealsAt = segments.indexOf("deals");
    // Only a ".../deals/<slug>" path, and only its final segment. Everything else in the sitemap
    // is the home page or a static page, baked from STATIC_PAGES instead; /pro, which reads the
    // reader's country and is kept in the Worker's colo cache once per currency; or /launch, once
    // it exists, which the colo cache holds like any other page.
    if (dealsAt !== -1 && segments.length === dealsAt + 2) slugs.add(segments[dealsAt + 1]);
  }
  return [...slugs];
}

// The home page, the static pages and the sign-in shells, for every locale, through the same
// worker.fetch as the deal pages below. A page bakeProblem refuses is a failure - one that does not
// render, renders without its closing tag, or renders an error inside a 200 - and so is a Turnstile
// page without the site key: each would be served to everyone, in place of a render, until the
// next deploy.
async function bakeStaticPages(worker, env, failures) {
  let baked = 0;
  for (const locale of LOCALES) {
    for (const page of STATIC_PAGES) {
      const pathname = `/${locale}${page}`;
      const response = await worker.fetch(
        new Request(`${ORIGIN}${pathname}`, { headers: { host: "radar.cheap", accept: "text/html" } }),
        env,
        { waitUntil() {}, passThroughOnException() {} },
      );
      const html = await response.text();
      const problem = bakeProblem(response.status, html);
      if (problem) {
        failures.push(`${problem} ${pathname}`);
        continue;
      }
      // The home page renders without its server list when the read fails, which is right for one
      // reader and wrong for a file everyone gets until the next deploy: the list is the home page's
      // only links to deals a crawler can see (app/home-listings.ts).
      if (page === "" && !html.includes('class="recent-checks"')) {
        failures.push(`${pathname} has no list of recently checked deals`);
        continue;
      }
      if (TURNSTILE_PAGES.has(page) && env.TURNSTILE_SITE_KEY && !html.includes(env.TURNSTILE_SITE_KEY)) {
        failures.push(`${pathname} has no Turnstile site key`);
        continue;
      }
      // "en.html" beside the "en" directory and "en/terms.html", never ".../index.html". With
      // Cloudflare's default auto-trailing-slash handling a directory index is served by redirecting
      // /x to /x/, which would change the page's canonical URL; a sibling .html file is served at /x.
      const outPath = path.join(CLIENT_DIR, `${locale}${page}.html`);
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, html, "utf8");
      baked += 1;
    }
  }
  return baked;
}

// The city guides' pages (app/city-pages.ts): /en/cities, each city's hub and the topics the
// catalogue can fill, as the sitemap lists them. English only - /fr/cities/... and /es/cities/...
// redirect to these - and baked
// the way the home and static pages are, so a crawler's first request is a file. Which topics exist
// is the data's decision, so the list comes from the sitemap rather than from this script, the way
// the deal pages' does.
function cityPathsFromSitemap(xml) {
  const paths = new Set();
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const pathname = new URL(match[1]).pathname;
    if (/^\/en\/cities(\/[a-z0-9-]+){0,2}$/.test(pathname)) paths.add(pathname);
  }
  return [...paths];
}

async function bakeCityPages(worker, env, failures, paths, packs, pages = new Map()) {
  let baked = 0;
  for (const pathname of paths) {
    const response = await worker.fetch(
      new Request(`${ORIGIN}${pathname}`, { headers: { host: "radar.cheap", accept: "text/html" } }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );
    const html = await response.text();
    const problem = bakeProblem(response.status, html);
    if (problem) {
      failures.push(`${problem} ${pathname}`);
      continue;
    }
    packPage(packs, "guides", pathname.slice("/en/".length), html);
    pages.set(pathname, html);
    baked += 1;
  }
  return baked;
}

// One share card per city guide and topic page, served at /og/cities/<city>[/<topic>].png
// (scripts/city-og.mjs, cityCardPath in app/city-pages.ts), drawn from the page just baked so the
// card and the page never disagree. The index (/en/cities) keeps the site's own image. A card that
// cannot be drawn leaves its page with /og.png, as a deal's does, up to the same failure limit.
async function bakeCityCards(db, pages, packs, failures) {
  const deals = new Map(
    db.prepare("SELECT COALESCE(slug, id) AS key, restaurant, title, category FROM deals WHERE status = 'live'")
      .all().map((row) => [row.key, row]),
  );
  let drawn = 0;
  let broken = 0;
  const cards = [];
  for (const [pathname, html] of pages) {
    const match = pathname.match(/^\/en\/cities\/([a-z0-9-]+(?:\/[a-z0-9-]+)?)$/);
    if (!match) continue;
    const data = cityCardData(html, deals);
    if (!data) {
      failures.push(`no share card data in ${pathname}`);
      continue;
    }
    cards.push({ pathname, key: match[1], data });
  }
  const wanted = cards.length;
  await inBatches(cards, CARD_BATCH, async ({ pathname, key, data }) => {
    try {
      packCard(packs, "og-cities", key, await smallerPng(await renderCityImage(data)));
      drawn += 1;
    } catch (error) {
      broken += 1;
      log(`no share card for ${pathname}: ${error?.message || error}`);
    }
  });
  if (wanted && broken / wanted > CARD_FAILURE_LIMIT) failures.push(`${broken} of ${wanted} city share cards failed to draw`);
  return drawn;
}

// The not-found page, once per locale, at dist/client/__baked/404/<locale>.html.
//
// Every address under a locale that no route claims was a render of this page - header, footer
// and flight data, 13-30 ms of CPU locally against the platform's ten - and a scanner or a broken
// link asks for a different one each time. The Worker answers those from this file instead
// (unknownAddress and missingPage in worker/index.ts), with the 404 status and the locale cookie the
// render would have given them. Rendered here at an address no page can have, so the Worker, which
// finds no baked file on this pass, lets the render through.
const NOT_FOUND_DIR = path.join(CLIENT_DIR, "__baked", "404");

async function bakeNotFoundPages(worker, env, failures) {
  let baked = 0;
  for (const locale of LOCALES) {
    const pathname = `/${locale}/__not-a-page__/${Date.now()}`;
    const response = await worker.fetch(
      new Request(`${ORIGIN}${pathname}`, { headers: { host: "radar.cheap", accept: "text/html" } }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );
    const html = await response.text();
    if (response.status !== 404 || !html.includes("</html>") || !html.includes("<html")) {
      failures.push(`not-found page for ${locale}: ${response.status}, ${html.length} bytes`);
      continue;
    }
    mkdirSync(NOT_FOUND_DIR, { recursive: true });
    writeFileSync(path.join(NOT_FOUND_DIR, `${locale}.html`), html, "utf8");
    baked += 1;
  }
  return baked;
}

// Every shard of the deals snapshot, at dist/client/__baked/deals-snapshot/v<N>/<key>.json.
//
// A colo that holds no copy of a shard built it from D1 inside the first request that needed it:
// fifty to two hundred milliseconds of CPU, on every cell, after every deploy that changed the
// snapshot's format and in every colo traffic reached for the first time. The route now reads
// these files last, after the colo's and R2's copies, and serves one while it rebuilds the current
// revision behind the request (readBakedSnapshot and catchUp in app/api/deals/route.ts).
//
// Built the way a request builds them, through the Worker, with the Cache API stood in for by a
// map: a request placed in each cell that holds a branch makes the route build that cell (and the
// meta shard), one per country its country and nationwide shards, and what the route publishes
// under the fixed "latest" name is what is written. The keys and the format are the route's own;
// this script knows neither, which is the point.
const SNAPSHOT_DIR = path.join(CLIENT_DIR, "__baked", "deals-snapshot");

async function bakeSnapshotShards(worker, env, db, failures) {
  const captured = new Map();
  const pending = [];
  let cells = [];
  const countries = new Set();
  const key = (request) => (typeof request === "string" ? request : request.url);
  globalThis.caches = {
    default: {
      match: async () => undefined,
      delete: async () => false,
      put: async (request, response) => {
        const url = key(request);
        const match = /\/__deals-snapshot\/(v\d+)\/latest\/([^/]+)$/.exec(url);
        if (!match) return;
        const read = response.text().then((body) => { captured.set(`${match[1]}/${match[2]}`, body); });
        pending.push(read);
        await read;
      },
    },
  };
  try {
    cells = db.prepare(
      "SELECT DISTINCT CAST(floor(latitude) AS INTEGER) lat, CAST(floor(longitude) AS INTEGER) lng FROM restaurant_locations WHERE latitude IS NOT NULL AND longitude IS NOT NULL",
    ).all();
    for (const row of db.prepare("SELECT DISTINCT UPPER(country) country FROM restaurants WHERE country IS NOT NULL UNION SELECT DISTINCT UPPER(country) FROM restaurant_locations WHERE country IS NOT NULL").all()) {
      if (/^[A-Z]{2}$/.test(row.country || "")) countries.add(row.country);
    }
    const requests = [
      ...cells.map((cell) => `/api/deals?lat=${cell.lat + 0.5}&lng=${cell.lng + 0.5}&radius=1&limit=1&tz=UTC`),
      ...[...countries].flatMap((country) => [`/api/deals?country=${country}&limit=1`, `/api/deals?scope=national&country=${country}&limit=1`]),
    ];
    for (const pathname of requests) {
      const response = await worker.fetch(
        new Request(`${ORIGIN}${pathname}`, { headers: { host: "radar.cheap", accept: "application/json" } }),
        env,
        { waitUntil(promise) { pending.push(Promise.resolve(promise).catch(() => {})); }, passThroughOnException() {} },
      );
      await response.body?.cancel();
      if (response.status !== 200) failures.push(`snapshot shard request ${pathname}: ${response.status}`);
    }
    // Whatever the route scheduled behind those requests, including the publishes themselves.
    for (let round = 0; round < 5 && pending.length; round++) {
      const batch = pending.splice(0);
      await Promise.all(batch);
    }
  } finally {
    delete globalThis.caches;
  }
  if (!captured.has([...captured.keys()].find((name) => name.endsWith("/meta")) || "")) failures.push("the snapshot's meta shard was not built");
  for (const [name, body] of captured) {
    // "cell:43:-80" is written as cell_43_-80.json: a colon cannot be in a file name on Windows,
    // where this script also runs. The route asks for the same spelling (bakedSnapshotPath).
    const outPath = path.join(SNAPSHOT_DIR, `${name.replace(/:/g, "_")}.json`);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, body, "utf8");
  }
  return { shards: captured.size, cells: cells.length, countries: countries.size };
}

// The lists those pages were made from, at dist/client/__baked/lists/<name>.json.
//
// Which cities have a guide, each guide's deals, the home page's figures, the offers similar to each
// deal: each takes the whole catalogue or a whole city to work out, and the app hands over every one
// it reads on this pass (BAKE_LIST, app/deploy-lists.ts). A live render of the same page, which is
// what every in-app navigation gets, then reads the list from its file; without one it reads
// production D1 again, up to tens of thousands of rows at a time. The names and the contents are the
// app's own. This script only knows which lists it must not ship without.
const LISTS_DIR = path.join(CLIENT_DIR, "__baked", "lists");
const REQUIRED_LISTS = ["home", "guides", "unguided-deals", "cities"];

/** What the app hands a list to: a list whole, or one entry of a list that has one for every deal. */
const listTaker = (lists) => (name, value, key) => {
  if (key === undefined) lists.set(name, value);
  else lists.set(name, { ...lists.get(name), [key]: value });
};

async function bakeLists(worker, env, lists, deals, failures) {
  // Every page asks for its own lists as it is baked but one: the list of every city Radar has a
  // branch in is read only to tell a guide address that was one from one that never was.
  const response = await worker.fetch(
    new Request(`${ORIGIN}/en/cities/not-a-city`, { headers: { host: "radar.cheap", accept: "text/html" } }),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  await response.body?.cancel();
  for (const name of REQUIRED_LISTS) if (!lists.has(name)) failures.push(`the list "${name}" was not read`);
  const guides = new Set((lists.get("guides") || []).map((city) => `${city.country}/${city.slug}`)).size;
  const cities = [...lists.keys()].filter((name) => name.startsWith("guides/")).length;
  if (cities < guides) failures.push(`${guides - cities} of ${guides} city guides have no list of their deals`);
  const similar = [...lists].filter(([name]) => name.startsWith("similar/")).reduce((sum, [, entries]) => sum + Object.keys(entries).length, 0);
  if (similar < deals) failures.push(`${deals - similar} of ${deals} deals have no list of similar offers`);
  for (const [name, list] of lists) {
    const outPath = path.join(LISTS_DIR, `${name}.json`);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(list), "utf8");
  }
  return lists.size;
}

// One share card per deal in the sitemap, served at /og/deals/<slug>.png (scripts/deal-og.mjs).
// The deal page's og:image names that address, and a deal without a file there gets /og.png from the
// Worker, so a card that cannot be drawn costs one preview its picture, not the deploy - up to a
// point: a handful failing is a font or a title, but a tenth failing is the generator being broken,
// and that fails the deploy so it is seen.
const CARD_FAILURE_LIMIT = 0.1;

async function bakeShareCards(db, slugs, lists, packs, failures) {
  // The province a chain's offer is limited to, by name, from the guides index the app has just made
  // (unguidedDeals in app/city-pages.ts), which holds every nationwide offer. The names live in a
  // TypeScript module, and a deploy's Node may be too old to load one.
  const areas = new Map((lists.get("unguided-deals") || []).map((deal) => [deal.slug || deal.id, deal.area || ""]));
  const rows = new Map(
    db.prepare(
      `SELECT COALESCE(d.slug, d.id) AS key, d.restaurant, d.title, d.price, d.schedule, d.category, d.location_scope, COALESCE(l.city, d.city) AS city, l.region
         FROM deals d LEFT JOIN restaurant_locations l ON l.id = d.location_id
        WHERE d.status = 'live'`,
    ).all().map((row) => [row.key, row]),
  );
  let drawn = 0;
  let broken = 0;
  const cards = slugs.filter((slug) => rows.has(slug) && SAFE_SLUG.test(slug));
  const wanted = cards.length;
  await inBatches(cards, CARD_BATCH, async (slug) => {
    const row = rows.get(slug);
    // A chain's offer runs at many branches; naming the one the row happens to carry would be wrong
    // for most of them. One limited to a province says which.
    const chainWide = row.location_scope === "brand" || row.location_scope === "national";
    const where = chainWide ? areas.get(slug) || "" : [row.city, row.region].filter(Boolean).join(", ");
    try {
      packCard(packs, "og-deals", slug, await smallerPng(await renderDealImage({ ...row, city: where })));
      drawn += 1;
    } catch (error) {
      broken += 1;
      log(`no share card for ${slug}: ${error?.message || error}`);
    }
  });
  if (wanted && broken / wanted > CARD_FAILURE_LIMIT) failures.push(`${broken} of ${wanted} share cards failed to draw`);
  return drawn;
}

async function main() {
  const workDir = mkdtempSync(path.join(tmpdir(), "radar-prerender-"));
  let db = null;
  let rendered = 0;
  let staticPages = 0;
  let skipped = 0;
  let imageCount = 0;
  const failures = [];
  const lists = new Map();
  const packs = new Map(PACK_KINDS.map((kind) => [kind, new Map()]));
  try {
    db = openDatabase(exportProductionDatabase(workDir));

    const vars = JSON.parse(readFileSync(path.join(ROOT, "dist", "server", "wrangler.json"), "utf8")).vars || {};
    const env = {
      ...vars,
      // Tells a page its reads are free. The deal page counts a national brand's branches only
      // here - against production D1 that count reads every one of them (see locationCount).
      RADAR_PRERENDER: "1",
      // The Worker gives up on a page render after eight seconds and answers without it (the render
      // watchdog in worker/index.ts), which is right for a visitor and wrong here: a national chain's
      // page read from an in-memory copy of production can be slow in plain Node, and a page cut
      // short would fail the deploy. Nothing here is waiting on a person.
      RENDER_DEADLINE_MS: String(10 * 60_000),
      DB: d1(db),
      // Returning 404 is what makes the Worker fall through to rendering. The prerendered files do
      // not exist yet on this pass, and a stub that pretended otherwise would bake empty pages.
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
      // Every list the pages below read from the copy (bakeLists).
      BAKE_LIST: listTaker(lists),
    };
    globalThis.__PRERENDER_ENV__ = env;
    aliasCloudflareWorkers();

    const { default: worker } = await import(`${new URL("../dist/server/index.js", import.meta.url).href}?prerender=${Date.now()}`);
    void SERVER_ENTRY;

    const crawlerFiles = await bakeCrawlerFiles(worker, env);
    log(`wrote ${CRAWLER_FILES.map(({ name }) => name).join(" and ")} to dist/client`);
    staticPages = await bakeStaticPages(worker, env, failures);
    log(`prerendered ${staticPages} of ${STATIC_PAGES.length * LOCALES.length} home, static and sign-in pages`);
    const cityPaths = cityPathsFromSitemap(crawlerFiles["sitemap.xml"]);
    const cityHtml = new Map();
    const cityPages = await bakeCityPages(worker, env, failures, cityPaths, packs, cityHtml);
    log(`prerendered ${cityPages} of ${cityPaths.length} city guide pages`);
    const cityCards = await bakeCityCards(db, cityHtml, packs, failures);
    log(`drew ${cityCards} city guide share cards`);
    const notFoundPages = await bakeNotFoundPages(worker, env, failures);
    log(`prerendered ${notFoundPages} of ${LOCALES.length} not-found pages`);
    const shards = await bakeSnapshotShards(worker, env, db, failures);
    log(`baked ${shards.shards} snapshot shards (${shards.cells} cells, ${shards.countries} countries)`);
    const slugs = dealSlugsFromSitemap(crawlerFiles["sitemap.xml"]);
    log(`${slugs.length} deals x ${LOCALES.length} locales to prerender`);

    const targets = [];
    for (const slug of slugs) {
      if (!SAFE_SLUG.test(slug)) {
        skipped += LOCALES.length;
        continue;
      }
      for (const locale of LOCALES) targets.push({ locale, slug });
    }

    for (const { locale, slug } of targets) {
      const pathname = `/${locale}/deals/${slug}`;
      const response = await worker.fetch(
        new Request(`${ORIGIN}${pathname}`, { headers: { host: "radar.cheap", accept: "text/html" } }),
        env,
        { waitUntil() {}, passThroughOnException() {} },
      );
      const html = await response.text();
      const problem = bakeProblem(response.status, html);
      if (problem) {
        failures.push(`${problem} ${pathname}`);
        continue;
      }
      packPage(packs, `deals-${locale}`, slug, html);
      rendered += 1;
    }

    // Last, because every page above adds the lists it was made from.
    log(`baked ${await bakeLists(worker, env, lists, targets.length / LOCALES.length, failures)} lists`);
    imageCount = await bakeShareCards(db, slugs, lists, packs, failures);
    writePacks(packs, failures);
  } finally {
    if (db) db.close();
    rmSync(workDir, { recursive: true, force: true });
  }

  log(`prerendered ${rendered} deal pages across ${LOCALES.length} locales (${skipped} skipped)`);
  log(`drew ${imageCount} share cards`);
  if (failures.length) {
    // Loud, and fatal. A page that failed to prerender silently would fall back to rendering on
    // the Worker, which is the exact cost this script exists to remove — and it would look fine in
    // every test, because the page still works.
    log(`FAILED to prerender ${failures.length}:`);
    for (const failure of failures) log(`  ${failure}`);
    process.exitCode = 1;
  }
}

await main();
