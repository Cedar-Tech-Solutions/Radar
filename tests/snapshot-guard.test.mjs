import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { code } from "./source.mjs";

// Comments stripped: the guard this file tests is explained at length right above it, in prose
// that names every identifier the assertions look for. Reading the stripped source means an
// assertion passes because the code does the thing, not because a comment describes it.
const route = () => code(readFileSync(new URL("../app/api/deals/route.ts", import.meta.url), "utf8"));

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `expected to find ${signature}`);
  const end = source.indexOf("\n}", start);
  assert.ok(end > start, `expected a closing brace for ${signature}`);
  return source.slice(start, end);
}

// The single-flight guard holds the in-progress build so a burst doesn't launch five copies of
// the queries. It clears itself in a `.finally`, which covers a build that resolves and a build
// that rejects — but not a build inside a request the Workers runtime hard-kills for exceeding
// its own resource limit. That one is torn down without settling either way, so `.finally` never
// runs and the guard keeps pointing at a promise that will never complete. Every later request on
// that isolate then awaits it forever.
//
// On /api/deals that looks like almost no CPU, then wall time until the client gives up. No
// exception — just a hang, on an isolate that stays wedged while its neighbors serve the same
// URL fine. A deadline is the only thing that recovers it, because every
// cleanup path a `finally` can reach is precisely what a killed request skips.
test("an in-flight snapshot build is abandoned once it passes its deadline", () => {
  const body = bodyOf(route(), "function refreshSnapshot");
  assert.match(
    body,
    /running && Date\.now\(\) - running\.startedAt < SNAPSHOT_BUILD_DEADLINE_MS\) return running\.promise;/,
    "the guard must be ignored once the build has outlived its deadline",
  );
});

// An abandoned build can still settle later — nothing cancels it, it is simply no longer waited
// on. If it cleared the guard unconditionally it would clear the guard belonging to the newer
// build that replaced it, letting a third request start a third concurrent build and undoing the
// single-flight property the guard exists for.
test("a settling build only clears the guard if it still owns it", () => {
  const body = bodyOf(route(), "function refreshSnapshot");
  assert.match(
    body,
    /if \(buildsInFlight\.get\(key\)\?\.promise === build\) buildsInFlight\.delete\(key\);/,
    "the guard must be cleared by identity, not unconditionally",
  );
});

// The deadline is only useful if it is shorter than how long a caller would otherwise wait. A
// value at or above the client-visible timeout would let the wedge outlive the request it is
// supposed to rescue, which is the same as having no deadline at all.
test("the snapshot deadline is short enough to rescue a request", () => {
  const source = route();
  const match = source.match(/const SNAPSHOT_BUILD_DEADLINE_MS = ([0-9_]+);/);
  assert.ok(match, "expected a SNAPSHOT_BUILD_DEADLINE_MS constant");
  const deadline = Number(match[1].replace(/_/g, ""));
  assert.ok(deadline > 0 && deadline <= 15_000, `deadline ${deadline}ms must be well under a client timeout`);
});

// The revision is the snapshot's only invalidation: the Cache API is per-colo, so nothing can
// purge another datacenter's copy and the key has to change instead. A change the revision does not
// see is a change that can never publish, and one it sees too readily is read again by every colo.
//
// It has been wrong both ways. drizzle/0037 was written after a chain merge stayed invisible for 48
// minutes, drizzle/0046 after 740 eligibility rows were written and deployed and /api/deals went on
// reporting Popeyes as one confirmed Ottawa address out of thirteen; the COUNT(*) per table that
// fixed those read 46,182 rows a check. Since drizzle/0202 it is the place of the newest change in a
// log kept by triggers, and what those have to cover is run for real, column by column, in
// tests/catalog-changes.test.mjs. This holds the statement itself to four rows.
const revisionSql = (source) => source.slice(source.indexOf("const REVISION_SQL ="), source.indexOf("type RevisionRow"));

test("the revision is the place of the newest change, and is read from four rows", () => {
  const sql = revisionSql(route());
  assert.match(sql, /MAX\(seq\) FROM catalog_changes\) change/);
  assert.match(sql, /n FROM data_changes WHERE name='market_coverage'\) markets/, "market_coverage has no deal to be recorded under");
  assert.doesNotMatch(sql, /updated_at|MAX\(rowid\) FROM (?!deal_aliases)/, "a maximum over a table says something changed and never what");
  // The one count is over a partial index that holds only the scheduled deals.
  assert.equal([...sql.matchAll(/COUNT\(/g)].length, 1);
});

// A shard is brought up to date by reading what changed. The TTL is what is left: it must outlast
// the day between deploys, whose baked copies are what an expired one is replaced with.
test("nothing re-reads a shard on a timer before the next deploy has baked it", () => {
  const ttl = Number(route().match(/const SNAPSHOT_TTL_MS = ([0-9_ *]+);/)[1].replace(/_/g, "").split("*").reduce((a, b) => a * Number(b), 1));
  assert.ok(ttl > 25 * 60 * 60_000, `a TTL of ${ttl / 3_600_000} hours runs out before the daily deploy lands`);
});

// A colo runs the Worker on as many machines as its traffic needs, each its own isolate. Asking D1
// from every isolate would make the revision check grow with traffic; the answer is shared through
// the colo's Cache API instead, and only the check that finds it old asks D1.
test("D1 is asked for the revision once per colo, not once per isolate", () => {
  const source = route();
  const calls = [...source.matchAll(/(?<!function )readRevision\(\)/g)].length;
  assert.equal(calls, 2, "readRevision() should be called only by currentRevision and carryMeta");
  assert.ok(bodyOf(source, "async function currentRevision").includes("readRevision()"));
  assert.ok(bodyOf(source, "async function carryMeta(").includes("readRevision()"));
  // Each read of a shard asks for it in the same batch as its deals, one transaction, so a copy
  // names exactly what it was read at.
  for (const name of ["async function buildSnapshot(", "async function buildMeta()", "async function carryShard("]) {
    assert.match(bodyOf(source, name), /batched<[\s\S]+?>\(\[\s*env\.DB\.prepare\(REVISION_SQL\)/, name);
  }
  for (const name of ["function checkRevision", "function catchUp", "async function loadSnapshot", "async function loadShards"]) {
    const body = bodyOf(source, name);
    assert.ok(!body.includes("readRevision()"), `${name} must ask currentRevision, not D1`);
  }
  assert.match(bodyOf(source, "function checkRevision"), /currentRevision\(cacheOrigin\)/);
  const current = bodyOf(source, "async function currentRevision");
  assert.match(current, /Date\.now\(\) - record\.askedAt < REVISION_SHARED_MS/);
});

// The Cache API is per colo, so without a shared copy every colo builds every revision from D1.
test("a revision another colo built is read from R2 before D1 is asked", () => {
  const source = route();
  const catchUp = bodyOf(source, "function catchUp");
  assert.match(catchUp, /readSharedSnapshot\(cacheOrigin, key, revision\)[\s\S]{0,80}readGlobalSnapshot\(cacheOrigin, key, revision\)/);
  assert.match(catchUp, /readGlobalSnapshot\(cacheOrigin, key, null\)/, "and when D1 will not answer, whatever R2 holds");
  // Every path to a shard goes through it: a cold isolate and a stale copy alike.
  assert.match(bodyOf(source, "async function loadSnapshot"), /return catchUp\(cacheOrigin, key\);/);
  // Only the revision it asked for: anything else is left unread.
  assert.match(bodyOf(source, "async function readGlobalSnapshot"), /customMetadata\?\.revision !== revision/);
  // A key the photo route refuses to serve: it answers image extensions only.
  const key = source.match(/const SNAPSHOT_OBJECT_KEY = `([^`]+)`/)[1];
  const photoRoute = readFileSync(new URL("../app/api/photo/[...key]/route.ts", import.meta.url), "utf8");
  const allowed = new RegExp(photoRoute.match(/if \(!(\/\^.+\/i)\.test\(key\)\)/)[1].slice(1, -2), "i");
  assert.ok(!allowed.test(key.replace("${SNAPSHOT_CACHE_VERSION}", "3")), "the snapshot object must not be servable by /api/photo");
});

// A deal scheduled for later goes public when its time passes, without a row changing. The count of
// deals still waiting falls at that moment, so the revision moves and every colo rebuilds.
test("the revision notices a scheduled deal going live", () => {
  assert.match(revisionSql(route()), /COUNT\(\*\) FROM deals WHERE publish_at IS NOT NULL AND datetime\(publish_at\)>datetime\('now'\)/);
});

// The snapshot holds deal_aliases, so a Saved list asking for a folded duplicate's old id finds the
// deal kept. An alias is only ever inserted; its rowid is what tells the revision one was.
test("the revision notices a new deal alias", () => {
  const source = route();
  assert.ok(bodyOf(source, "async function buildMeta()").includes("FROM deal_aliases"), "expected buildMeta to read deal_aliases");
  assert.ok(revisionSql(source).includes("MAX(rowid) FROM deal_aliases)"), "the revision needs MAX(rowid) for deal_aliases");
});

// Where each market is comes from a pass over every deal. Built with the snapshot and carried in
// its copies, it is paid once per revision; worked out on a request, it was paid by the first
// located request of every cold isolate, the one that can least afford it.
test("market centres are built with the snapshot, not on a request", () => {
  const source = route();
  assert.ok(bodyOf(source, "async function buildMeta()").includes("marketCenters("), "buildMeta works out the centres");
  assert.ok(bodyOf(source, "function serializeSnapshot(").includes("centers:"), "the colo's copy carries them");
  assert.ok(bodyOf(source, "function deserializeSnapshot(").includes("data.centers"), "and reads them back");
  assert.ok(!bodyOf(source, "export async function GET(").includes("marketCenters("), "GET must not rebuild them");
  // And the offers a market holds are counted only as far as its minimum.
  assert.match(bodyOf(source, "function marketOfferCount("), /if \(offers\.size >= enough\) break;/);
});
