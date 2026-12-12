// "On now" is decided by the clock at the restaurant, and a list is about what is on now.
//
// Moe, 2026-12-12: "Fix the time and date checker to be local to the restaurant time/location based
// on zip code. Don't show deals that aren't running." And then: "Later today should be included." So the same instant is 4:30 PM at an Ottawa
// bar and mid-afternoon at a Calgary one, whoever is asking and from where; a list a reader did not
// point at another time holds only what is on now or starts later today; and an offer past its end date is in no list.
// These drive the built worker against a real SQLite database made from drizzle/*.sql.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ALIAS = `data:text/javascript,${encodeURIComponent(`
export const env = new Proxy({}, { get: (_target, key) => globalThis.__LOCAL_TIME_TEST_ENV__?.[key] });
export const waitUntil = (promise) => { if (promise && typeof promise.then === "function") globalThis.__LOCAL_TIME_TEST_WAITS__.push(promise.catch(() => {})); };
`)}`;
globalThis.__LOCAL_TIME_TEST_WAITS__ = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") return { url: ALIAS, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

// D1's API over node:sqlite, as scripts/prerender-deals.mjs does it.
function d1(db) {
  const plain = (row) => ({ ...row });
  const statement = (sql, binds) => ({
    bind: (...args) => statement(sql, args),
    first: async (column) => { const row = db.prepare(sql).get(...binds); if (row === undefined) return null; return column === undefined ? plain(row) : (row[column] ?? null); },
    all: async () => ({ results: db.prepare(sql).all(...binds).map(plain), success: true, meta: {} }),
    run: async () => { const info = db.prepare(sql).run(...binds); return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } }; },
  });
  return { prepare: (sql) => statement(sql, []), batch: async (list) => Promise.all(list.map((entry) => entry.all())) };
}

const OTTAWA = [45.4215, -75.6972];
// Western Canada stopped changing its clocks in 2026, so whether Calgary is two hours behind Ottawa
// in December or one depends on how new the runtime's zone data is. Every instant below is chosen
// to read the same way under both.
const CALGARY = [51.0447, -114.0719];

function database() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(new URL("../drizzle/", import.meta.url)).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  }
  // Only this file's places: the catalogue the migrations carry is real, and changes daily.
  db.exec("UPDATE deals SET status='archived'");
  const restaurant = db.prepare("INSERT INTO restaurants (id,name,cuisine,is_chain,national_chain,website,country) VALUES (?,?,?,?,?,?,'CA')");
  const branch = db.prepare("INSERT INTO restaurant_locations (id,restaurant_id,address,city,region,country,postal_prefix,latitude,longitude,timezone) VALUES (?,?,?,?,?,'CA',?,?,?,?)");
  const deal = db.prepare(`INSERT INTO deals (id,slug,restaurant,restaurant_id,location_id,title,category,cuisine,schedule,city,postal_prefix,address,price,emoji,source_url,location_scope,expires_at)
    VALUES (?,?,?,?,?,?,'Food deal','Pub',?,?,?,?,'$5','🍺','https://example.test/offer',?,?)`);
  const place = (id, name, city, region, prefix, [latitude, longitude], zone) => {
    restaurant.run(id, name, "Pub", 0, 0, `https://${id}.example`);
    branch.run(`${id}-loc`, id, `1 ${name} St`, city, region, prefix, latitude, longitude, zone);
    return (dealId, title, schedule, expiresAt = null) => deal.run(dealId, dealId, name, id, `${id}-loc`, title, schedule, city, prefix, `1 ${name} St`, null, expiresAt);
  };
  place("east-tap", "East Tap", "Ottawa", "ON", "K1P", OTTAWA, "America/Toronto")("east-hh", "Happy hour", "Daily 4-6 PM");
  place("west-tap", "West Tap", "Calgary", "AB", "T2P", CALGARY, "America/Edmonton")("west-hh", "Happy hour", "Daily 4-6 PM");
  place("wing-house", "Wing House", "Ottawa", "ON", "K1N", [45.4268, -75.6907], "America/Toronto")("wings-wed", "Wing night", "Wed");
  place("taco-bar", "Taco Bar", "Ottawa", "ON", "K1S", [45.4001, -75.6880], "America/Toronto")("tacos-tue", "Taco Tuesday", "Tue");
  // One place with a different night each: only what is on leads its card.
  const week = place("week-pub", "Week Pub", "Ottawa", "ON", "K2P", [45.4150, -75.6900], "America/Toronto");
  week("week-mon", "Burger Monday", "Mon");
  week("week-wed", "Steak Wednesday", "Wed 5-9 PM");
  // On every day, and past its own end date: still 'live' until the expiry cron retires it.
  place("gone-grill", "Gone Grill", "Ottawa", "ON", "K1R", [45.4100, -75.7000], "America/Toronto")("gone-daily", "Closing special", "Daily", "2026-12-01 05:00:00");
  // A nationwide promotion, with no branch and so no clock of its own.
  restaurant.run("tuesday-chain", "Tuesday Chain", "Burgers", 1, 1, "https://tuesday.example");
  deal.run("chain-tue", "chain-tue", "Tuesday Chain", "tuesday-chain", null, "Two for Tuesday", "Tue", "", "", "", "national", null);
  return db;
}

const answers = new Map();
globalThis.caches = {
  default: {
    match: async (request) => { const hit = answers.get(request.url); return hit ? new Response(hit.body, hit.init) : undefined; },
    put: async (request, response) => { answers.set(request.url, { body: await response.text(), init: { status: response.status, headers: [...response.headers] } }); },
  },
};
globalThis.__LOCAL_TIME_TEST_ENV__ = { DB: d1(database()), ASSETS: { fetch: async () => new Response("", { status: 404 }) } };

const { default: worker } = await import(new URL("../dist/server/index.js", import.meta.url).href);
/** A request answered at `iso`, under its own URL so the shared-answer cache never hands back another hour's. */
async function at(iso, path) {
  mock.timers.enable({ apis: ["Date"], now: new Date(iso) });
  try {
    const response = await worker.fetch(new Request(`https://radar.cheap${path}&at=${encodeURIComponent(iso)}`), globalThis.__LOCAL_TIME_TEST_ENV__, { waitUntil() {}, passThroughOnException() {} });
    for (let i = 0; i < 5 && globalThis.__LOCAL_TIME_TEST_WAITS__.length; i++) { const pending = globalThis.__LOCAL_TIME_TEST_WAITS__; globalThis.__LOCAL_TIME_TEST_WAITS__ = []; await Promise.all(pending); }
    assert.equal(response.status, 200, `${path} answered ${response.status}`);
    return response.json();
  } finally {
    mock.timers.reset();
  }
}
const near = ([latitude, longitude]) => `/api/deals?lat=${latitude}&lng=${longitude}&radius=25&country=CA`;
const ids = (body) => body.results.map((deal) => deal.id).sort();

// Wednesday 9 December 2026.
const OTTAWA_430PM = "2026-12-09T21:30:00Z"; // 2:30 or 3:30 PM in Calgary
const OTTAWA_630PM = "2026-12-09T23:30:00Z"; // 4:30 or 5:30 PM in Calgary
// And half past midnight on Wednesday in Ottawa, which is still late on Tuesday evening in Calgary.
const OTTAWA_AFTER_MIDNIGHT = "2026-12-09T05:30:00Z";

test("the same instant is read by each restaurant's own clock", async () => {
  const east = await at(OTTAWA_430PM, `${near(OTTAWA)}&when=now`);
  assert.ok(ids(east).includes("east-hh"), "4:30 PM in Ottawa: the Ottawa happy hour is on");
  assert.equal(east.results.find((deal) => deal.id === "east-hh").available_now, true);
  const west = await at(OTTAWA_430PM, `${near(CALGARY)}&when=now`);
  assert.deepEqual(ids(west), [], "mid-afternoon in Calgary: the same hours have not started there");
  assert.deepEqual(west.notRunning, { laterToday: 1, otherTimes: 0 }, "and the answer says one place starts later today");
  // The list as it is by default takes in what starts later today, and says which it is.
  const upcoming = (await at(OTTAWA_430PM, near(CALGARY))).results.find((deal) => deal.id === "west-hh");
  assert.equal(upcoming?.availability_phase, "upcoming", "in Calgary it is still to come");
  assert.equal(upcoming.available_now, false);

  assert.equal((await at(OTTAWA_630PM, near(CALGARY))).results.find((deal) => deal.id === "west-hh")?.available_now, true, "after four in Calgary: on");
  assert.ok(!ids(await at(OTTAWA_630PM, near(OTTAWA))).includes("east-hh"), "6:30 PM in Ottawa: over for today, and out of the list");
});

test("the reader's own clock does not move a restaurant's", async () => {
  // A reader whose device is on Calgary time, looking at Ottawa, and one on Toronto time looking at Calgary.
  assert.ok(ids(await at(OTTAWA_430PM, `${near(OTTAWA)}&when=now&tz=America/Edmonton`)).includes("east-hh"));
  assert.deepEqual(ids(await at(OTTAWA_430PM, `${near(CALGARY)}&when=now&tz=America/Toronto`)), []);
});

test("a list holds what is on now or starts later today, and leads a place's card with it", async () => {
  const body = await at(OTTAWA_430PM, near(OTTAWA));
  assert.deepEqual(ids(body), ["east-hh", "week-wed", "wings-wed"], "the happy hour in its hours, the all-day Wednesday offer and the steak night that starts at five; not Tuesday's tacos");
  assert.equal(body.appliedFilters.when, "today");
  assert.deepEqual(body.notRunning, { laterToday: 0, otherTimes: 1 });
  assert.equal(body.totalMatches, 3);
  assert.ok(!ids(body).includes("week-mon"), "the pub's card leads with Wednesday's steak, not Burger Monday");

  // Asked for what is on right now alone, the steak night waits for five.
  const now = await at(OTTAWA_430PM, `${near(OTTAWA)}&when=now`);
  assert.deepEqual(ids(now), ["east-hh", "wings-wed"]);
  assert.deepEqual(now.notRunning, { laterToday: 1, otherTimes: 1 });
  // And what is over for today is gone from both.
  const late = await at("2026-12-10T03:30:00Z", near(OTTAWA)); // 10:30 PM
  assert.deepEqual(ids(late), ["wings-wed"], "the happy hour and the steak night have ended for today");
});

test("another day, a restaurant by name and a saved deal are there when asked for", async () => {
  const all = await at(OTTAWA_430PM, `${near(OTTAWA)}&when=any`);
  assert.ok(ids(all).includes("tacos-tue"), "when=any is every day");
  assert.equal(all.notRunning, null);
  assert.ok(ids(await at(OTTAWA_430PM, `${near(OTTAWA)}&day=tue`)).includes("tacos-tue"), "a named day is about that day");
  assert.ok(ids(await at(OTTAWA_430PM, `${near(OTTAWA)}&q=taco%20bar`)).includes("tacos-tue"), "a restaurant asked for by name is shown whenever it runs");
  assert.deepEqual(ids(await at(OTTAWA_430PM, "/api/deals?id=tacos-tue")), ["tacos-tue"], "and so is a saved deal");
});

test("an offer past its end date is in no list", async () => {
  for (const query of ["", "&when=now", "&when=any", "&day=wed", "&q=gone%20grill"]) {
    assert.ok(!ids(await at(OTTAWA_430PM, `${near(OTTAWA)}${query}`)).includes("gone-daily"), `not with "${query}"`);
  }
  const saved = await at(OTTAWA_430PM, "/api/deals?id=gone-daily");
  assert.equal(saved.results[0]?.availability_phase, "ended", "a reader who saved it is still told it ended");
});

test("a nationwide offer is read by the clock of the place asked about, not the reader's device", async () => {
  const promotion = (body) => body.results.find((deal) => deal.id === "chain-tue");
  // Tuesday evening in Calgary, already Wednesday in Ottawa - and on the reader's phone.
  const west = await at(OTTAWA_AFTER_MIDNIGHT, `${near(CALGARY)}&chains=merged&tz=America/Toronto`);
  assert.ok(promotion(west), "a Tuesday offer is on in Calgary while it is still Tuesday there");
  const east = await at(OTTAWA_AFTER_MIDNIGHT, `${near(OTTAWA)}&chains=merged&tz=America/Edmonton`);
  assert.equal(promotion(east), undefined, "and over in Ottawa, where it is Wednesday, whatever the device says");
});
