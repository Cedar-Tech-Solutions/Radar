// A chain's offer that does not run everywhere the chain does (deals.offer_regions, drizzle/0205).
//
// McDonald's Canada prices its app offers by province, so its Ontario prices are 'national' deals with
// no branch, limited to Ontario. That limit has to hold everywhere one of them is seen or decided:
// readers elsewhere must not be sent for a price they cannot get, a card must not call it nationwide,
// and staff must be able to publish it, although there is no address to confirm. The handlers here are
// the shipped ones, against a database built from drizzle/*.sql.
import assert from "node:assert/strict";
import test from "node:test";
import { freshDatabase, harness, post } from "./route-harness.mjs";

const { offerArea, offerRegions, soleOfferRegion } = await import("../app/region-names.ts");
const { draftReadiness } = await import("../app/draft-review.ts");
const { drinkIssuesForRow } = await import("../app/drink-rules.ts");
const { GET: adminGet, POST: adminPost } = await import("../app/api/admin/route.ts");
const { GET: listDeals } = await import("../app/api/deals/route.ts");
const { GET: readDeal } = await import("../app/api/deals/[slug]/route.ts");

const ADMIN = "https://radar.cheap/api/admin";
const EDITOR = { userId: "staff", email: "s@example.test", role: "deal_editor", permissions: new Set(["read_admin", "verify_deals", "publish_deals"]) };

// A chain in three provinces, with one offer in Ontario alone and one wherever it trades.
function chainDatabase() {
  const db = freshDatabase();
  db.prepare("INSERT INTO restaurants (id,name,cuisine,is_chain,national_chain,website,country,footprint,locator_url) VALUES ('maple','Maple Burger','American',1,1,'https://maple.example','CA',?,'https://maple.example/find')")
    .run(JSON.stringify({ ON: 40, QC: 20, MB: 5 }));
  const deal = db.prepare(`INSERT INTO deals (id,slug,restaurant,restaurant_id,title,category,cuisine,schedule,city,postal_prefix,address,price,emoji,source_url,status,active,verification_status,location_scope,offer_regions,redemption,redemption_note)
    VALUES (?1,?1,'Maple Burger','maple',?2,'Food deal','American','Daily','','','',?3,'🍔','https://maple.example/deals',?4,?5,?6,'national',?7,'app','Open the app and scan the offer.')`);
  deal.run("maple-ontario", "Burger meal for $9.49", "$9.49 plus tax", "draft", 0, "needs_review", "ON");
  deal.run("maple-ontario-quebec", "Poutine for $7.69", "$7.69 plus tax", "draft", 0, "needs_review", "ON,QC");
  deal.run("maple-canada", "Two meals for $18", "$18 plus tax", "draft", 0, "needs_review", null);
  // The days, as the migration that adds such drafts writes them: "Daily" has no hours to read.
  db.exec(`INSERT INTO deal_schedules (deal_id,display_text,days,timezone) SELECT id,schedule,'["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]','America/Toronto' FROM deals WHERE restaurant_id='maple'`);
  return db;
}
const makeLive = (db, ...ids) => {
  for (const id of ids) db.prepare("UPDATE deals SET status='live',active=1,verification_status='verified',verified_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
};

const drafts = async () => (await (await adminGet(new Request(ADMIN))).json()).draftReview;
async function act(body) {
  const response = await adminPost(post(ADMIN, body));
  return { status: response.status, body: await response.json() };
}
async function list(query) {
  const response = await listDeals(new Request(`https://radar.cheap/api/deals?view=compact&limit=50&country=CA&scope=national&${query}`));
  assert.equal(response.status, 200);
  return (await response.json()).results.filter((deal) => deal.slug.startsWith("maple-"));
}
const slugs = (deals) => deals.map((deal) => deal.slug).sort();

test("the provinces an offer is limited to are read as codes, and said by name", () => {
  assert.deepEqual(offerRegions("ON"), ["ON"]);
  assert.deepEqual(offerRegions(" qc, on ,ON,"), ["ON", "QC"], "in any case and order, each once");
  for (const none of [null, undefined, "", " , "]) {
    assert.deepEqual(offerRegions(none), []);
    assert.equal(offerArea(none, "CA"), "", "no limit has no name: the caller says nationwide");
    assert.equal(soleOfferRegion(none), null);
  }
  assert.equal(offerArea("ON", "CA"), "Ontario");
  assert.equal(offerArea("QC,ON", "CA"), "Ontario, Quebec");
  assert.equal(offerArea("TN", "US"), "Tennessee");
  assert.equal(soleOfferRegion("ON"), "ON");
  assert.equal(soleOfferRegion("ON,QC"), null, "two provinces are not one place to filter by");
});

test("a chain's draft with no branch is ready when its country is known, and one with a branch still needs it", () => {
  const draft = (overrides) => draftReadiness({
    schedule: "Daily", source_url: "https://maple.example/deals", website: "https://maple.example",
    location_id: null, offer_location: 0, schedules: 1, location_scope: "national", offer_regions: "ON", national_country: "CA", ...overrides,
  }).blockers;
  assert.deepEqual(draft({}), []);
  assert.deepEqual(draft({ national_country: null }), ["no_location"], "placed nowhere, it would be shown to nobody");
  assert.deepEqual(draft({ location_scope: null }), ["no_location"]);
  assert.deepEqual(draft({ location_scope: "brand" }), ["no_location"], "a brand-wide offer runs at branches");
});

test("an offer limited to a province answers to that province's drink rules, not its chain's whole footprint", () => {
  const row = {
    id: "d", restaurant: "Maple Burger", title: "$1.50 beer", price: "$1.50 beer", description: null, category: "Food deal", cuisine: "Pub",
    terms: null, restrictions: null, schedule: "Daily 3-6 PM", source_url: "https://maple.example", website: "https://maple.example",
    location_scope: "national", national_country: "CA", footprint: JSON.stringify({ ON: 40, AB: 20 }), places: null, windows: null,
  };
  const blocks = (regions) => drinkIssuesForRow({ ...row, offer_regions: regions }).filter((issue) => issue.severity === "block");
  assert.ok(blocks("ON").length, "under Ontario's minimum price for a beer");
  assert.ok(blocks("ON").every((issue) => /Ontario/.test(issue.message)), JSON.stringify(blocks("ON")));
});

test("the review screen lists a chain's drafts with no branch, how each is redeemed, and where it runs", async () => {
  chainDatabase();
  harness.user = EDITOR;
  const row = (await drafts()).find((draft) => draft.id === "maple-ontario");
  assert.ok(row);
  assert.equal(Boolean(row.covered), true, "every market the chain trades in has readers");
  assert.deepEqual(
    { scope: row.location_scope, regions: row.offer_regions, country: row.national_country, redemption: row.redemption, note: row.redemption_note, branch: row.location_id },
    { scope: "national", regions: "ON", country: "CA", redemption: "app", note: "Open the app and scan the offer.", branch: null },
  );
});

test("a chain's draft with no branch publishes from the review screen, and confirms no address", async () => {
  const db = chainDatabase();
  harness.user = EDITOR;
  const { status, body } = await act({ action: "publish_drafts", items: [{ id: "maple-ontario", schedule: "Daily" }] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.done, body.skipped], [1, []]);
  assert.deepEqual(
    { ...db.prepare("SELECT status,active,verification_status,location_id,offer_regions FROM deals WHERE id='maple-ontario'").get() },
    { status: "live", active: 1, verification_status: "verified", location_id: null, offer_regions: "ON" },
  );
  assert.equal(db.prepare("SELECT COUNT(*) n FROM deal_locations WHERE deal_id='maple-ontario'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM deal_schedules WHERE deal_id='maple-ontario'").get().n, 1);
  const verify = db.prepare("SELECT details FROM audit_log WHERE target_id='maple-ontario' AND action='verify'").get();
  assert.equal(JSON.parse(verify.details).confirmedLocations, 0, "the audit log does not claim a branch nobody confirmed");
});

test("the single publish takes a chain's offer with no branch, once it is checked, and refuses one placed nowhere", async () => {
  const db = chainDatabase();
  harness.user = EDITOR;
  const publish = (id) => act({ action: "lifecycle", id, status: "live" });
  const unchecked = await publish("maple-ontario");
  assert.equal(unchecked.status, 422);
  assert.deepEqual(Object.keys(unchecked.body.error.fields), ["verification"], "no branch is asked for, and the check still is");
  db.prepare("INSERT INTO verification_events (deal_id,status,method,source_url) VALUES ('maple-ontario','verified','source_review','https://maple.example/deals')").run();
  db.prepare("UPDATE restaurants SET country=NULL WHERE id='maple'").run();
  assert.deepEqual(Object.keys((await publish("maple-ontario")).body.error.fields), ["location"]);
  db.prepare("UPDATE restaurants SET country='CA' WHERE id='maple'").run();
  const published = await publish("maple-ontario");
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(db.prepare("SELECT status FROM deals WHERE id='maple-ontario'").get().status, "live");
});

// One database for both lists: the route holds a list in memory between requests, as an isolate does.
test("the lists show an offer limited to a province there, and to nobody they know to be elsewhere", async () => {
  makeLive(chainDatabase(), "maple-ontario", "maple-ontario-quebec", "maple-canada");
  assert.deepEqual(slugs(await list("province=ON")), ["maple-canada", "maple-ontario", "maple-ontario-quebec"]);
  assert.deepEqual(slugs(await list("province=QC")), ["maple-canada", "maple-ontario-quebec"]);
  assert.deepEqual(slugs(await list("province=MB")), ["maple-canada"]);
  assert.deepEqual(slugs(await list("province=BC")), [], "the chain itself is not in B.C.");
  // A reader Radar cannot place sees all three, each saying where it runs.
  const unplaced = await list("");
  assert.deepEqual(
    Object.fromEntries(unplaced.map((deal) => [deal.slug, deal.offer_regions ?? null])),
    { "maple-ontario": "ON", "maple-ontario-quebec": "ON,QC", "maple-canada": null },
  );

  // The one list has a card per brand, with one of its offers on it: never one the reader cannot get.
  const card = async (province) => {
    const response = await listDeals(new Request(`https://radar.cheap/api/deals?view=compact&limit=50&country=CA&chains=merged&when=any&q=Maple%20Burger&province=${province}`));
    const cards = (await response.json()).results.filter((entry) => entry.slug.startsWith("maple-"));
    return cards.map((entry) => [entry, ...(entry.other_day_offers || [])].map((offer) => offer.slug));
  };
  assert.equal((await card("ON")).length, 1);
  const quebec = await card("QC");
  assert.equal(quebec.length, 1);
  assert.ok(!quebec[0].includes("maple-ontario"), `an Ontario price on Quebec's card: ${quebec[0]}`);
  assert.deepEqual(await card("MB"), [["maple-canada"]]);
  assert.deepEqual(await card("BC"), []);
});

test("one deal's answer says whether the offer runs where the reader is, apart from whether the chain does", async () => {
  makeLive(chainDatabase(), "maple-ontario", "maple-canada");
  const read = async (slug, query) => {
    const response = await readDeal(new Request(`https://radar.cheap/api/deals/${slug}?${query}`), { params: Promise.resolve({ slug }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    return { chain: body.in_region, offer: body.offered_in_region, regions: body.deal.offer_regions };
  };
  assert.deepEqual(await read("maple-ontario", "region=ON"), { chain: true, offer: true, regions: "ON" });
  // An app already on a phone reads `chain: false` as "has no restaurants there", which is not so.
  assert.deepEqual(await read("maple-ontario", "region=QC"), { chain: true, offer: false, regions: "ON" });
  assert.deepEqual(await read("maple-ontario", ""), { chain: null, offer: null, regions: "ON" });
  assert.deepEqual(await read("maple-canada", "region=QC"), { chain: true, offer: null, regions: null });
});

test("the branch backfill leaves a chain's offer without the address nobody gave it", async () => {
  const db = chainDatabase();
  harness.user = { ...EDITOR, role: "owner", permissions: new Set(["read_admin", "create_deals"]) };
  const { status, body } = await act({ action: "backfill_locations" });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM deals WHERE restaurant_id='maple' AND location_id IS NOT NULL").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM restaurant_locations WHERE restaurant_id='maple'").get().n, 0);
});
