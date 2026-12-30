// The packs a deploy keeps its deal pages, city guides and share cards in (app/deploy-packs.mjs):
// what the deploy writes is what the Worker reads back, however the file arrives, a miss is a miss
// and never an error, and the number of files follows the bytes baked, not the number of deals.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { PACK_BYTES, PACK_INDEX_PATH, buildPacks, packIndex, packPath, packedEntry } from "../app/deploy-packs.mjs";
import { asDeployed, packFiles, packedAddress, tagOf } from "./packed-assets.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** An asset binding over `files`, sending each in pieces of `piece` bytes and counting what it is asked and how much of it is read. */
function binding(files, piece = 0) {
  const asked = [];
  let sent = 0;
  return {
    asked,
    get sent() { return sent; },
    async fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      const file = files[pathname];
      if (!file) return new Response("Not found", { status: 404 });
      if (!piece) return new Response(file, { status: 200 });
      let at = 0;
      return new Response(new ReadableStream({
        pull(controller) {
          if (at >= file.length) return controller.close();
          const part = file.subarray(at, at + piece);
          at += part.length;
          sent += part.length;
          controller.enqueue(new Uint8Array(part));
        },
      }, { highWaterMark: 0 }), { status: 200 });
    },
  };
}

const page = (n) => `<!doctype html><html lang="en"><body>deal ${n} ${"wings and a pint ".repeat(40)}</body></html>`;

test("every entry the deploy packs is read back as it was written, whatever size the pieces arrive in", async () => {
  const pages = Object.fromEntries(Array.from({ length: 60 }, (_, n) => [`/en/deals/deal-${n}`, page(n)]));
  // Small packs, so the sixty pages are spread over several and most are not the first in theirs.
  const files = packFiles(pages, 500);
  const packs = Object.keys(files).filter((name) => name.endsWith(".bin"));
  assert.ok(packs.length > 5, `${packs.length} packs`);
  for (const piece of [0, 1, 7, 4096]) {
    const assets = binding(files, piece);
    for (const [pathname, html] of Object.entries(pages)) {
      const { kind, key } = packedAddress(pathname);
      const entry = await packedEntry(assets, kind, key);
      assert.ok(entry, `${pathname} in pieces of ${piece}`);
      assert.equal(gunzipSync(entry.bytes).toString("utf8"), html, pathname);
      assert.equal(entry.tag, tagOf(Buffer.from(html)), pathname);
    }
    // The index is read once for the binding; after it, a page is one file.
    assert.equal(assets.asked.filter((name) => name === PACK_INDEX_PATH).length, 1);
    assert.equal(assets.asked.length, 1 + Object.keys(pages).length);
  }
});

test("a pack is read as far as the entry asked for and no further", async () => {
  const entries = new Map(Array.from({ length: 40 }, (_, n) => [`k${String(n).padStart(2, "0")}`, { bytes: Buffer.alloc(1000, n), tag: `t${n}` }]));
  const [pack] = buildPacks(entries, 1_000_000);
  const files = { [PACK_INDEX_PATH]: Buffer.from(JSON.stringify({ cards: 1 })), [packPath("cards", 0)]: pack };
  const assets = binding(files, 500);
  const first = await packedEntry(assets, "cards", "k00");
  assert.deepEqual(first, { bytes: new Uint8Array(1000).fill(0), tag: "t0" });
  assert.ok(assets.sent < 4000, `${assets.sent} bytes of a ${pack.length}-byte pack were read for its first entry`);
});

test("a miss is null, never an error: no index, no such kind, no such key, a missing or torn file", async () => {
  const files = packFiles({ "/en/deals/a": page(1), "/en/deals/b": page(2) });
  const never = { fetch: async () => { throw new Error("the binding failed"); } };
  assert.equal(await packedEntry(undefined, "deals-en", "a"), null);
  assert.equal(await packedEntry(never, "deals-en", "a"), null);
  assert.equal(await packedEntry(binding({}), "deals-en", "a"), null, "a deploy that baked no packs");
  const assets = binding(files);
  assert.equal(await packedEntry(assets, "deals-fr", "a"), null, "a kind the deploy has none of");
  assert.equal(await packedEntry(assets, "deals-en", "published-since"), null);
  assert.equal(await packedEntry(assets, "../lists", "a"), null, "a kind is a file name and nothing else");
  assert.equal(await packedEntry(assets, "deals-en", "__proto__"), null);
  assert.equal(await packedEntry(assets, "deals-en", "constructor"), null);
  const pack = files[packPath("deals-en", 0)];
  for (const cut of [2, 20, pack.length - 5]) {
    const torn = binding({ ...files, [packPath("deals-en", 0)]: pack.subarray(0, cut) });
    assert.equal(await packedEntry(torn, "deals-en", "b"), null, `a pack cut off at ${cut} bytes`);
  }
  assert.equal(await packedEntry(binding({ ...files, [packPath("deals-en", 0)]: Buffer.from("not a pack at all, only words") }), "deals-en", "a"), null);
});

test("an index that could not be read is not remembered: the next page asks again, and is served once it is there", async () => {
  const files = {};
  const assets = binding(files);
  assert.equal(await packedEntry(assets, "deals-en", "a"), null);
  assert.equal(await packedEntry(assets, "deals-en", "a"), null);
  assert.deepEqual(assets.asked, [PACK_INDEX_PATH, PACK_INDEX_PATH]);
  // The index arrives (a read that failed once, files still on their way after a deploy).
  Object.assign(files, packFiles({ "/en/deals/a": page(1) }));
  const entry = await packedEntry(assets, "deals-en", "a");
  assert.equal(gunzipSync(entry.bytes).toString("utf8"), page(1));
  // A binding that throws once is the same.
  let calls = 0;
  const flaky = { fetch: async (request) => { calls += 1; if (calls === 1) throw new Error("once"); return assets.fetch(request); } };
  assert.equal(await packedEntry(flaky, "deals-en", "a"), null);
  assert.ok(await packedEntry(flaky, "deals-en", "a"));
});

test("the files follow the bytes baked: a few hundred for today's catalogue, and the same pages make the same files", () => {
  // 3,500 deal pages of 20 KB gzipped, as production's are.
  const entries = new Map(Array.from({ length: 3500 }, (_, n) => [`restaurant-${n}-happy-hour-and-wings`, { bytes: new Uint8Array(20_000), tag: "t" }]));
  const packs = buildPacks(entries);
  assert.equal(packs.length, Math.ceil((3500 * 20_000) / PACK_BYTES));
  assert.ok(packs.length < 150, `${packs.length} files for 3,500 pages`);
  // Even enough that no pack is far past its size: a request reads at most one.
  const largest = Math.max(...packs.map((pack) => pack.length));
  assert.ok(largest < PACK_BYTES * 2, `the largest pack is ${largest} bytes`);
  // Insertion order does not matter, so an unchanged page leaves its pack's bytes unchanged.
  const reversed = buildPacks(new Map([...entries].reverse()));
  assert.ok(packs.every((pack, n) => Buffer.from(pack).equals(Buffer.from(reversed[n]))));
  assert.equal(buildPacks(new Map()).length, 1, "a kind with nothing in it is one empty pack, so a miss is read from a file");
  assert.ok(packIndex("a", 7) < 7);
});

test("the deploy's kinds and keys are the ones the Worker asks for", () => {
  const script = read("scripts/prerender-deals.mjs");
  const worker = read("worker/index.ts");
  // Written: deals-<locale> by slug, guides by the path under /en/, og-deals by slug, og-cities by the path under /og/cities/.
  assert.match(script, /const PACK_KINDS = \[\.\.\.LOCALES\.map\(\(locale\) => `deals-\$\{locale\}`\), "guides", "og-deals", "og-cities"\];/);
  assert.match(script, /packPage\(packs, `deals-\$\{locale\}`, slug, html\)/);
  assert.match(script, /packPage\(packs, "guides", pathname\.slice\("\/en\/"\.length\), html\)/);
  assert.match(script, /packCard\(packs, "og-deals", slug, /);
  assert.match(script, /packCard\(packs, "og-cities", key, /);
  // Read: the same names, from the address.
  assert.match(worker, /if \(deal\) return \{ kind: `deals-\$\{deal\[1\]\}`, key: deal\[2\] \};/);
  assert.match(worker, /return \{ kind: "guides", key: pathname\.slice\("\/en\/"\.length\) \};/);
  assert.match(worker, /packedEntry\(env\.ASSETS, `og-\$\{match\[1\]\}`, match\[2\]\)/);
  // And the test helper every Worker test bakes with says the same.
  assert.deepEqual(packedAddress("/fr/deals/taco-bar-tue"), { kind: "deals-fr", key: "taco-bar-tue", page: true });
  assert.deepEqual(packedAddress("/en/cities/ottawa-on/wings"), { kind: "guides", key: "cities/ottawa-on/wings", page: true });
  assert.deepEqual(packedAddress("/og/cities/ottawa-on/wings.png"), { kind: "og-cities", key: "ottawa-on/wings", page: false });
  assert.equal(packedAddress("/en/terms"), null);
  assert.deepEqual(Object.keys(asDeployed({ "/en": "home" })), ["/en"]);
});

test("the deploy counts its files against the limit, prints the count, and fails before an upload that would be refused", () => {
  const script = read("scripts/prerender-deals.mjs");
  assert.match(script, /const DEPLOY_FILE_LIMIT = 20_000;/);
  assert.match(script, /if \(total > DEPLOY_FILE_LIMIT\) failures\.push\(/);
  assert.match(script, /writePacks\(packs, failures\);/);
  // Nothing writes a file per deal or per guide any more.
  assert.doesNotMatch(script, /path\.join\(CLIENT_DIR, locale, "deals"/);
  assert.doesNotMatch(script, /path\.join\(CLIENT_DIR, "og"/);
  assert.doesNotMatch(script, /path\.join\(CLIENT_DIR, `\$\{pathname\}\.html`\)/);
});
