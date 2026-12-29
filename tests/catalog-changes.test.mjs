// A public copy brought up to date is the copy a full read gives.
//
// Public search is answered from copies of the catalogue kept outside D1. When something changes, a
// copy is not read again: the triggers of drizzle/0202 say which deals changed, and carryShard in
// app/api/deals/route.ts reads those and puts them in their place. Two things have to hold for that
// to be right, and neither is visible in the code that depends on it: every write that changes what
// a reader sees is recorded, and what is put together deal by deal is what a full read would have
// been.
//
// So this makes every such write there is - each column of each table a shard is built from, an
// insert and a delete in each, and the ways the app and the migrations really write - and after each
// one compares the carried copy of six shards with a full read of the same database. A column added
// to a shard but not to a trigger fails here, by name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { freshDatabase, harness } from "./route-harness.mjs";

// The route's own functions, exported for this file only: a handler may export nothing else.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    return url.endsWith("?internals")
      ? { ...loaded, source: `${loaded.source}\nexport const internals = { buildSnapshot, carry, serializeSnapshot, readRevision };` }
      : loaded;
  },
});
const { internals } = await import(new URL("../app/api/deals/route.ts?internals", import.meta.url).href);
const { buildSnapshot, carry, serializeSnapshot, readRevision } = internals;

const OTTAWA = [45.42, -75.69], TORONTO = [43.65, -79.38], AUSTIN = [30.27, -97.74];
const SHARDS = ["cell:45:-76", "cell:43:-80", "cell:30:-98", "country:CA", "country:US", "national:CA"];

/** One of each kind of deal, at restaurants of its own, and nothing else in the catalogue. */
function catalogue() {
  const db = freshDatabase();
  for (const table of ["deals", "restaurants", "restaurant_locations", "deal_locations", "deal_schedules", "deal_translations", "search_terms", "reports", "favorites", "deal_aliases", "market_coverage", "catalog_changes"]) {
    db.exec(`DELETE FROM ${table}`);
  }
  const restaurant = db.prepare("INSERT INTO restaurants(id,name,cuisine,is_chain,country,footprint) VALUES(?,?,'Pub',?,?,?)");
  const branch = db.prepare("INSERT INTO restaurant_locations(id,restaurant_id,address,city,region,country,postal_prefix,latitude,longitude,timezone) VALUES(?,?,?,?,?,?,'K1P',?,?,'America/Toronto')");
  const deal = db.prepare("INSERT INTO deals(id,slug,restaurant,restaurant_id,location_id,title,category,cuisine,schedule,city,postal_prefix,address,price,emoji,source_url,verified_at,location_scope) VALUES(?,?,?,?,?,'Half-price wings','Food deal','Pub','Daily',?,'K1P',?,'$9','x','https://example.test/',?,?)");
  restaurant.run("own", "The Own", 0, "CA", null);
  branch.run("own-1", "own", "1 Bank St", "Ottawa", "ON", "CA", ...OTTAWA);
  deal.run("own-deal", "own-deal", "The Own", "own", "own-1", "Ottawa", "1 Bank St", "2026-12-01 00:00:00", null);
  deal.run("own-second", "own-second", "The Own", "own", "own-1", "Ottawa", "1 Bank St", "2026-12-02 00:00:00", null);
  restaurant.run("chain", "The Chain", 1, "CA", null);
  branch.run("chain-1", "chain", "2 Bank St", "Ottawa", "ON", "CA", OTTAWA[0] + 0.01, OTTAWA[1]);
  branch.run("chain-2", "chain", "3 King St", "Toronto", "ON", "CA", ...TORONTO);
  branch.run("chain-3", "chain", "4 Congress Ave", "Austin", "TX", "US", ...AUSTIN);
  deal.run("everywhere", "everywhere", "The Chain", "chain", "chain-1", "Ottawa", "2 Bank St", "2026-12-03 00:00:00", "brand");
  deal.run("somewhere", "somewhere", "The Chain", "chain", "chain-1", "Ottawa", "2 Bank St", "2026-12-04 00:00:00", null);
  restaurant.run("spare", "The Spare", 0, "CA", null);
  branch.run("spare-1", "spare", "5 Bank St", "Ottawa", "ON", "CA", OTTAWA[0] + 0.02, OTTAWA[1]);
  deal.run("spare-deal", "spare-deal", "The Spare", "spare", "spare-1", "Ottawa", "5 Bank St", "2026-12-05 00:00:00", null);
  restaurant.run("nation", "The Nation", 1, "CA", '{"ON":40}');
  deal.run("nationwide", "nationwide", "The Nation", "nation", null, "", "", "2026-12-06 00:00:00", "national");
  deal.run("draft", "draft", "The Own", "own", "own-1", "Ottawa", "1 Bank St", "2026-12-07 00:00:00", null);
  db.exec(`
    UPDATE deals SET status='draft', active=0 WHERE id='draft';
    INSERT INTO deal_locations(deal_id,location_id,eligibility) VALUES('somewhere','chain-2','confirmed'), ('somewhere','chain-3','unconfirmed');
    INSERT INTO deal_schedules(deal_id,display_text,days,start_time,end_time,timezone) VALUES('own-deal','Weekdays','[1,2]','15:00','18:00','America/Toronto'), ('somewhere','Daily','[]',NULL,NULL,'America/Toronto');
    INSERT INTO deal_translations(deal_id,locale,title,source_updated_at) VALUES('own-deal','fr','Ailes','x'), ('somewhere','es','Alitas','x');
    INSERT INTO search_terms(entity_type,entity_id,term) VALUES('deal','own-deal','wings'), ('restaurant','chain','poutine');
    INSERT INTO reports(deal_id,category,status) VALUES('own-deal','deal_ended','open'), ('somewhere','incorrect_price','resolved');
    INSERT INTO market_coverage(market,region,country) VALUES('Ottawa','ON','CA');`);
  return db;
}

/** What a shard says, without when it was read; and in one order where the order says nothing. */
function contents(stored) {
  const copy = JSON.parse(serializeSnapshot(stored));
  for (const field of ["builtAt", "expiresAt", "revision"]) delete copy[field];
  copy.translations?.sort(([a], [b]) => (a < b ? -1 : 1));
  return copy;
}

const db = catalogue();
const full = Object.fromEntries(await Promise.all(SHARDS.map(async (key) => [key, await buildSnapshot(key)])));

/**
 * Makes one write and compares every shard, carried forward over it, with a full read; then takes
 * the write back. Answers whether it changed what any shard says, and the revision after it.
 */
async function after(write, name) {
  db.exec("BEGIN");
  try {
    write();
    let changed = false;
    for (const key of SHARDS) {
      const carried = await carry(full[key]);
      assert.ok(carried, `${name}: ${key} could not be carried forward`);
      const want = contents(await buildSnapshot(key));
      assert.deepEqual(contents(carried), want, `${name}: the carried copy of ${key} is not what a full read gives`);
      changed ||= JSON.stringify(want) !== JSON.stringify(contents(full[key]));
    }
    return { changed, revision: await readRevision() };
  } finally {
    db.exec("ROLLBACK");
  }
}

test("the fixture is in the shards it is meant for", () => {
  const ids = Object.fromEntries(SHARDS.map((key) => [key, full[key].bases.map((base) => base.id).sort()]));
  assert.deepEqual(ids, {
    "cell:45:-76": ["everywhere", "own-deal", "own-second", "somewhere", "spare-deal"],
    "cell:43:-80": ["everywhere", "somewhere"],
    "cell:30:-98": ["everywhere"],
    "country:CA": ["everywhere", "own-deal", "own-second", "somewhere", "spare-deal"],
    "country:US": [],
    "national:CA": ["nationwide"],
  });
  const own = full["cell:45:-76"].bases.find((base) => base.id === "own-deal");
  assert.equal(own.under_review, 1);
  assert.equal(own.schedule_days, "[1,2]");
});

// Where a made-up value would only take the row out of every shard, one that moves it instead.
const MOVES = {
  "deals.restaurant_id": "spare", "deals.location_id": "spare-1", "restaurant_locations.restaurant_id": "spare",
  "deal_locations.deal_id": "own-deal", "deal_locations.location_id": "chain-1", "deal_schedules.deal_id": "own-second",
  "deal_translations.deal_id": "own-second", "deal_translations.locale": "pt", "search_terms.entity_id": "somewhere", "search_terms.entity_type": "restaurant", "reports.deal_id": "own-second",
};
// An id is what everything else refers to a row by, and nothing rewrites one.
const TABLES = ["deals", "restaurants", "restaurant_locations", "deal_locations", "deal_schedules", "deal_translations", "search_terms", "reports"];

for (const table of TABLES) {
  test(`a copy follows every write to ${table}`, async () => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    const rows = db.prepare(`SELECT rowid AS at, * FROM ${table}${table === "deals" ? " WHERE status='live'" : ""}`).all();
    let changes = 0;
    for (const { at, ...row } of rows) {
      for (const { name, type } of columns) {
        if (name === "id") continue;
        const value = row[name];
        const next = MOVES[`${table}.${name}`] ?? (type === "TEXT" ? `${value ?? ""}!` : Number(value ?? 0) + 1);
        const { changed } = await after(() => db.prepare(`UPDATE ${table} SET ${name}=? WHERE rowid=?`).run(next, at), `${table}.${name}`);
        changes += Number(changed);
      }
      const { changed } = await after(() => db.prepare(`DELETE FROM ${table} WHERE rowid=?`).run(at), `a ${table} row deleted`);
      changes += Number(changed);
      // The same row under another id: what an insert would have made it.
      const copied = columns.filter(({ name, type }) => !(name === "id" && type === "INTEGER")).map(({ name }) => name);
      const fresh = (name) => (["id", "slug", "term", "address"].includes(name) ? `${name}||'-2'` : name === "locale" && table === "deal_translations" ? "'pt'" : name === "location_id" && table === "deal_locations" ? "'chain-1'" : name);
      await after(() => db.prepare(`INSERT INTO ${table}(${copied.join(",")}) SELECT ${copied.map(fresh).join(",")} FROM ${table} WHERE rowid=? LIMIT 1`).run(at), `a ${table} row inserted`);
    }
    assert.ok(changes > 0, `no write to ${table} changed any shard: the fixture is not reaching it`);
  });
}

// The writes below are the shapes in use: a trigger takes over the conflict rule of the statement
// that fired it, so a rule that records nothing under one of these would lose that change.
test("a copy follows a write whatever its conflict rule", async () => {
  const writes = {
    "insert or ignore": "INSERT OR IGNORE INTO deal_schedules(deal_id,display_text,timezone) VALUES('own-second','Now','America/Toronto')",
    "insert or replace": "INSERT OR REPLACE INTO deal_translations(deal_id,locale,title,source_updated_at) VALUES('own-deal','fr','Des ailes','y')",
    "update or ignore": "UPDATE OR IGNORE deals SET price='$3' WHERE id='own-deal'",
    "upsert": "INSERT INTO deal_translations(deal_id,locale,title,source_updated_at) VALUES('own-deal','fr','Des ailes','y') ON CONFLICT(deal_id,locale) DO UPDATE SET title=excluded.title",
  };
  for (const [name, sql] of Object.entries(writes)) {
    // Twice over the same deal: the second is the one that finds a row already there.
    const { changed } = await after(() => { db.exec("UPDATE deals SET emoji=emoji WHERE restaurant_id='own'"); db.exec(sql); }, name);
    assert.ok(changed, `${name}: expected the write to change a shard`);
  }
});

test("a copy is carried from one change to the next", async () => {
  const steps = [
    "UPDATE deals SET price='$1' WHERE id='own-deal'",
    "UPDATE deals SET status='live', active=1 WHERE id='draft'",
    "UPDATE restaurants SET name='The Renamed' WHERE id='own'",
    "UPDATE restaurant_locations SET latitude=43.6, longitude=-79.4, city='Toronto' WHERE id='own-1'",
    "UPDATE deals SET status='archived', active=0 WHERE id='own-second'",
    "UPDATE deals SET sponsored=1 WHERE id='spare-deal'",
    "UPDATE reports SET status='resolved' WHERE deal_id='own-deal'",
    "DELETE FROM restaurant_locations WHERE id='chain-2'",
    "UPDATE deals SET location_scope='brand' WHERE id='somewhere'",
  ];
  let from = full;
  db.exec("SAVEPOINT chain");
  try {
    for (const step of steps) {
      db.exec(step);
      const next = {};
      for (const key of SHARDS) {
        next[key] = await carry(from[key]);
        assert.deepEqual(contents(next[key]), contents(await buildSnapshot(key)), `${step}: ${key}`);
      }
      from = next;
    }
  } finally {
    db.exec("ROLLBACK TO chain; RELEASE chain");
  }
});

// Each of these used to move the revision and re-read every copy in use.
test("a write no reader sees moves nothing", async () => {
  const before = await readRevision();
  const quiet = {
    "a draft edited": "UPDATE deals SET price='$1' WHERE id='draft'",
    "a draft's schedule": "INSERT INTO deal_schedules(deal_id,display_text,timezone) VALUES('draft','Now','America/Toronto')",
    "a restaurant with nothing live": "INSERT INTO restaurants(id,name,cuisine) VALUES('new','New','Pub'); UPDATE restaurants SET name='Newer' WHERE id='new'",
    "an address the geocoder could not place": "UPDATE restaurant_locations SET geocoded_at=CURRENT_TIMESTAMP",
    "a branch of a chain with only nationwide promotions": "INSERT INTO restaurant_locations(id,restaurant_id,address,city,postal_prefix,timezone) VALUES('nation-1','nation','9 Bank St','Ottawa','K1P','America/Toronto')",
  };
  for (const [name, sql] of Object.entries(quiet)) {
    const { changed, revision } = await after(() => db.exec(sql), name);
    assert.equal(changed, false, `${name}: expected no shard to change`);
    assert.equal(revision, before, `${name}: moved the revision`);
  }
  // A save does change what a card says, by one, and is left for the daily rebuild on purpose.
  db.exec("SAVEPOINT save; INSERT INTO favorites(user_id,deal_id) VALUES('user','own-deal')");
  const saved = await readRevision();
  db.exec("ROLLBACK TO save; RELEASE save");
  assert.equal(saved, before, "a save moved the revision");
});

// The one change no trigger sees: a time passes.
test("a scheduled deal joins a copy when its time comes", async () => {
  db.exec("BEGIN");
  try {
    db.exec("UPDATE deals SET publish_at=datetime('now','+1 hour') WHERE id='own-deal'");
    const waiting = await buildSnapshot("cell:45:-76");
    assert.ok(!waiting.bases.some((base) => base.id === "own-deal"));
    const recorded = db.prepare("SELECT * FROM catalog_changes").all();
    // As if the hour had passed since: the time is behind us, and no write was recorded.
    db.exec("UPDATE deals SET publish_at=datetime('now','-5 minutes') WHERE id='own-deal'; DELETE FROM catalog_changes");
    for (const row of recorded) db.prepare("INSERT INTO catalog_changes(entity_type,entity_id,seq) VALUES(?,?,?)").run(row.entity_type, row.entity_id, row.seq);
    assert.notEqual(await readRevision(), waiting.revision, "the revision counts the deals still waiting");
    const carried = await carry({ ...waiting, builtAt: Date.now() - 60 * 60_000 });
    assert.deepEqual(contents(carried), contents(await buildSnapshot("cell:45:-76")));
  } finally {
    db.exec("ROLLBACK");
  }
});

test("a copy is read whole when carrying it would be wrong, or dearer", async () => {
  const copy = full["cell:45:-76"];
  assert.equal(await carry({ ...copy, expiresAt: Date.now() - 1 }), null, "past its TTL");
  assert.equal(await carry({ ...copy, revision: "" }), null, "without a revision");
  assert.equal(await carry({ ...copy, revision: copy.revision.replace(/^\d+/, "999999") }), null, "ahead of the database, which was put back to an earlier day");
  db.exec("BEGIN");
  try {
    const change = db.prepare("INSERT INTO catalog_changes(entity_type,entity_id,seq) VALUES('deal',?,(SELECT MAX(seq)+1 FROM catalog_changes))");
    for (let i = 0; i < 50; i++) change.run(`bulk-${i}`);
    assert.ok(await carry(copy), "fifty changes are carried");
    change.run("bulk-50");
    assert.equal(await carry(copy), null, "more than the shard holds are not");
  } finally {
    db.exec("ROLLBACK");
  }
});

// The meta shard's counts are over every public deal, so they are not taken again for each edit.
test("the meta shard keeps its counts for an hour of edits, and takes a new market or alias at once", async () => {
  const meta = await buildSnapshot("meta");
  db.exec("BEGIN");
  try {
    db.exec("UPDATE deals SET status='archived', active=0 WHERE id='own-deal'");
    const carried = await carry(meta);
    assert.equal(carried.revision, await readRevision(), "stamped with the revision it stands for");
    assert.equal(carried.counts, meta.counts);
    assert.equal(carried.expiresAt, meta.builtAt + 60 * 60_000, "and due again an hour after it was counted, edits or none");
    assert.ok(await carry(carried), "a second edit inside the hour is no reason to count again");
    assert.equal(await carry({ ...meta, builtAt: Date.now() - 61 * 60_000 }), null, "an hour later it is");
    for (const sql of ["INSERT INTO deal_aliases(alias_id,canonical_deal_id) VALUES('old','own-deal')", "UPDATE market_coverage SET minimum_offers=minimum_offers+1 WHERE market='Ottawa'"]) {
      db.exec("SAVEPOINT one");
      db.exec(sql);
      assert.equal(await carry(meta), null, sql);
      db.exec("ROLLBACK TO one; RELEASE one");
    }
  } finally {
    db.exec("ROLLBACK");
  }
});

// The guard behind all of this: what a full read asks for is what the tests above write to.
test("a shard is built from the tables this file writes to, and no other", async () => {
  const asked = new Set();
  const { DB } = harness.env;
  harness.env.DB = { ...DB, prepare: (sql) => { for (const [, table] of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/g)) asked.add(table); return DB.prepare(sql); } };
  try {
    for (const key of SHARDS) await buildSnapshot(key);
  } finally {
    harness.env.DB = DB;
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
  const read = [...asked].filter((name) => tables.has(name)).sort();
  // The revision's own tables, and favorites: a count of saves a day behind is not worth a re-read per tap.
  assert.deepEqual(read, [...TABLES, "catalog_changes", "data_changes", "deal_aliases", "favorites"].sort());
});
