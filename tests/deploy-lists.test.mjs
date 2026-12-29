// The lists worked out once per deploy (app/deploy-lists.ts): taken from the file the prerender
// wrote, from D1 only where there is none, and held so that one isolate reads each once.
import assert from "node:assert/strict";
import test from "node:test";
import { DEPLOY_LISTS_PATH, deployEntry, deployList } from "../app/deploy-lists.ts";

const MINUTE = 60_000;
const T0 = 1_000_000;

/** An env whose deploy holds `files`, by list name, and whose asset binding counts what it is asked. */
function deploy(files = {}) {
  const asked = [];
  return {
    asked,
    DB: {},
    ASSETS: {
      fetch: async (request) => {
        const name = new URL(request.url).pathname.slice(DEPLOY_LISTS_PATH.length + 1).replace(/\.json$/, "");
        asked.push(name);
        return name in files ? new Response(files[name], { status: 200 }) : new Response("", { status: 404 });
      },
    },
  };
}

test("a list the deploy baked is read from its file, never from D1, and once per isolate", async () => {
  const env = deploy({ "guides/ca/ottawa-on": '[{"id":"wings"}]' });
  const never = async () => { throw new Error("D1 was read"); };
  assert.deepEqual(await deployList(env, "guides/ca/ottawa-on", never, T0), [{ id: "wings" }]);
  // A deploy replaces every isolate, so its file is good for as long as this one lives.
  assert.deepEqual(await deployList(env, "guides/ca/ottawa-on", never, T0 + 24 * 60 * MINUTE), [{ id: "wings" }]);
  assert.deepEqual(env.asked, ["guides/ca/ottawa-on"]);
});

test("with no file the list is read from D1, handed to the prerender, and held for ten minutes", async () => {
  const env = deploy();
  const baked = [];
  env.BAKE_LIST = (name, list) => baked.push([name, list]);
  let reads = 0;
  const read = async (db) => { assert.equal(db, env.DB); return [++reads]; };
  assert.deepEqual(await deployList(env, "home", read, T0), [1]);
  assert.deepEqual(await deployList(env, "home", read, T0 + 9 * MINUTE), [1], "held");
  assert.deepEqual(await deployList(env, "home", read, T0 + 11 * MINUTE), [2], "read again after");
  assert.deepEqual(baked, [["home", [1]], ["home", [2]]]);
  // vinext dev and the route tests have no asset binding at all.
  assert.deepEqual(await deployList({ DB: {} }, "home", async () => ["dev"], T0), ["dev"]);
});

test("a torn file and an asset binding that throws are misses, not errors", async () => {
  assert.equal(await deployList(deploy({ torn: '[{"id":' }), "torn", async () => "read", T0), "read");
  const broken = { DB: {}, ASSETS: { fetch: async () => { throw new Error("assets are down"); } } };
  assert.equal(await deployList(broken, "broken", async () => "read", T0), "read");
});

test("a failed read is not held, and one still unanswered is not waited on for ever", async () => {
  const env = deploy();
  await assert.rejects(deployList(env, "failing", async () => { throw new Error("D1 refused"); }, T0));
  assert.equal(await deployList(env, "failing", async () => "read", T0 + 1), "read", "the next render tries again");

  // A read belongs to the request that began it: when that reader leaves, it may never settle.
  let started = 0;
  const abandoned = () => { started += 1; return new Promise(() => {}); };
  void deployList(env, "abandoned", abandoned, T0);
  void deployList(env, "abandoned", abandoned, T0 + 1_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 1, "two renders at once share the read");
  assert.equal(await deployList(env, "abandoned", async () => "read", T0 + 11_000), "read");
});

test("an entry of a list with one per deal is found in the file it was handed to the prerender under", async () => {
  // As the prerender runs: no files yet, and every entry read is handed over with its key.
  const files = new Map();
  const baking = { ...deploy(), BAKE_LIST: (name, value, key) => files.set(name, { ...files.get(name), [key]: value }) };
  const deals = Array.from({ length: 300 }, (_, i) => `deal-${i}`);
  for (const id of deals) assert.deepEqual(await deployEntry(baking, "similar", id, async () => [`like ${id}`], T0), [`like ${id}`]);
  assert.ok(files.size > 40 && files.size <= 64, `300 deals over ${files.size} files`);
  assert.ok(Math.max(...[...files.values()].map((entries) => Object.keys(entries).length)) <= 15, "spread evenly enough");

  const env = deploy(Object.fromEntries([...files].map(([name, entries]) => [name, JSON.stringify(entries)])));
  const never = async () => { throw new Error("D1 was read"); };
  for (const id of deals) assert.deepEqual(await deployEntry(env, "similar", id, never, T0), [`like ${id}`]);
  assert.equal(env.asked.length, files.size, "each file is read once per isolate");
  // A deal published since the deploy is in no file: its own read, held like any other.
  let reads = 0;
  const read = async () => [`read ${++reads}`];
  assert.deepEqual(await deployEntry(env, "similar", "published-since", read, T0), ["read 1"]);
  assert.deepEqual(await deployEntry(env, "similar", "published-since", read, T0 + 9 * MINUTE), ["read 1"]);
  assert.deepEqual(await deployEntry(env, "similar", "constructor", read, T0), ["read 2"], "nothing an object inherits is an entry");
});

test("two databases never share a list, and the lists held are bounded", async () => {
  assert.equal(await deployList({ DB: {} }, "cities", async () => "one", T0), "one");
  assert.equal(await deployList({ DB: {} }, "cities", async () => "two", T0), "two");
  const env = { DB: {} };
  let reads = 0;
  const read = async () => ++reads;
  for (let i = 0; i <= 500; i += 1) await deployList(env, `guides/${i}`, read, T0);
  assert.equal(reads, 501);
  await deployList(env, "guides/500", read, T0);
  assert.equal(reads, 501, "the newest are held");
  await deployList(env, "guides/0", read, T0);
  assert.equal(reads, 502, "the oldest was dropped to make room");
});
