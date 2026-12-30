// The city guides (app/city-pages.ts): which deals it lists, which topics become pages, and that
// a topic with too little in it is not one. Run for real against a SQLite database made from
// drizzle/*.sql (tests/route-harness.mjs).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { freshDatabase, harness } from "./route-harness.mjs";
import { code } from "./source.mjs";

const { cityDeals, cityFallback, cityGuideOrIndex, knownCitySlugs, guideCities, citySlug, cityPath, cityHomeQuery, publishedTopics, restaurantCount, topicBySlug, lastChecked, guidePlacement, unguidedDeals, MIN_RESTAURANTS, MIN_CITY_RESTAURANTS } = await import("../app/city-pages.ts");
const OTTAWA = { name: "Ottawa", region: "ON", country: "CA" };

const db = freshDatabase();
for (const table of ["deals", "restaurants", "restaurant_locations", "deal_locations", "deal_schedules"]) db.exec(`DELETE FROM ${table}`);

const restaurant = db.prepare("INSERT INTO restaurants (id,name,cuisine,is_chain,website,country) VALUES (?,?,'American',?,'https://example.test','CA')");
const branch = db.prepare("INSERT INTO restaurant_locations (id,restaurant_id,address,city,region,country,postal_prefix,latitude,longitude,timezone,status) VALUES (?,?,?,?,?,'CA','K1S',45.4,-75.7,'America/Toronto',?)");
const deal = db.prepare(`INSERT INTO deals (id,slug,restaurant,restaurant_id,location_id,title,category,cuisine,schedule,city,postal_prefix,address,price,emoji,source_url,verification_status,verified_at,created_at,status,active,location_scope,description)
  VALUES (?,?,?,?,?,?,?,'American',?,?,'K1S',?,?,'🍔','https://example.test/offer',?,?,?,?,1,?,?)`);
const days = db.prepare("INSERT INTO deal_schedules (deal_id,display_text,days,timezone) VALUES (?,?,?,'America/Toronto')");

let n = 0;
function offer({ name, title, category = "Food deal", price = "$5", city = "Ottawa", status = "live", scope = null, verified = "verified", at = "2026-09-30 12:00:00", on = ["Mon"], branchStatus = "operating", description = null }) {
  n += 1;
  const rid = `r${n}`, lid = `l${n}`, did = `d${n}`;
  restaurant.run(rid, name, 0);
  branch.run(lid, rid, `${n} Bank St`, city, "ON", branchStatus);
  deal.run(did, did, name, rid, lid, title, category, "Mon", city, `${n} Bank St`, price, verified, at, at, status, scope, description);
  days.run(did, "Mon", JSON.stringify(on));
  return { rid, lid, did };
}

// Five Ottawa wing nights, on three different weekdays; the happy hours are six, one a fortnight old.
for (const [name, on] of [["Alpha Pub", ["Mon"]], ["Bravo Pub", ["Mon"]], ["Charlie Pub", ["Tue"]], ["Delta Pub", ["Tue"]], ["Echo Pub", ["Wed"]]]) {
  offer({ name, title: "Half-price wings", on });
}
for (let i = 1; i <= 6; i += 1) offer({ name: `Happy ${i}`, title: "Happy hour", category: "Happy hour", price: "$6 pints", on: ["Fri"], verified: i === 1 ? "needs_review" : "verified" });
// One taco night only: not enough to be a page.
offer({ name: "Taco Place", title: "Taco Tuesday", on: ["Tue"] });
// Things that must not appear: another city, an ended deal, a national chain promotion, a closed branch.
offer({ name: "Toronto Wings", title: "Half-price wings", city: "Toronto" });
offer({ name: "Gone Wings", title: "Half-price wings", status: "archived" });
offer({ name: "National Wings", title: "Wings for everyone", scope: "national" });
db.prepare("UPDATE deals SET offer_regions='ON' WHERE id=?").run(offer({ name: "Ontario Wings", title: "Wings for Ontario", scope: "national" }).did);
offer({ name: "Closed Wings", title: "Half-price wings", branchStatus: "closed" });

const listed = await cityDeals(harness.env.DB, OTTAWA);

test("the guide lists Ottawa's live deals and nothing from elsewhere, ended, closed or national", () => {
  const names = listed.map((entry) => entry.restaurant);
  assert.equal(listed.length, 12);
  for (const left of ["Toronto Wings", "Gone Wings", "National Wings", "Ontario Wings", "Closed Wings"]) assert.ok(!names.includes(left), `${left} is not an Ottawa deal`);
});

test("a topic is a page only with enough restaurants in it", () => {
  const slugs = publishedTopics(listed).map(({ topic }) => topic.slug);
  assert.ok(slugs.includes("wings") && slugs.includes("happy-hour") && slugs.includes("food-deals"));
  assert.ok(!slugs.includes("tacos"), "one taco night is not a page");
  assert.ok(!slugs.includes("pizza") && !slugs.includes("oysters"), "a topic nobody offers is not a page");
  assert.equal(restaurantCount(topicBySlug("wings") && listed.filter(topicBySlug("wings").match)), 5);
  assert.ok(MIN_RESTAURANTS >= 3);
});

test("a weekday page holds the deals that run that day, and only when three restaurants do", () => {
  const published = Object.fromEntries(publishedTopics(listed).map(({ topic, deals }) => [topic.slug, deals]));
  assert.equal(published.monday, undefined, "two Monday restaurants are too few");
  assert.equal(published.wednesday, undefined, "one is too few");
  assert.equal(published.tuesday.length, 3, "Charlie, Delta and the taco place");
  assert.equal(published.friday.length, 6);
});

test("the same offer at several branches is one entry that says how many", () => {
  const { rid } = offer({ name: "Chain Wings", title: "Wing night" });
  for (const suffix of ["a", "b"]) {
    const lid = `extra-${suffix}`;
    branch.run(lid, rid, `${suffix} Elgin St`, "Ottawa", "ON", "operating");
    n += 1;
    const did = `d${n}`;
    deal.run(did, did, "Chain Wings", rid, lid, "Wing night", "Food deal", "Mon", "Ottawa", `${suffix} Elgin St`, "$5", "verified", "2026-09-30 12:00:00", "2026-09-30 12:00:00", "live", null, null);
  }
  return cityDeals(harness.env.DB, OTTAWA).then((entries) => {
    const chain = entries.filter((entry) => entry.restaurant === "Chain Wings");
    assert.equal(chain.length, 1);
    assert.equal(chain[0].locations, 3);
  });
});

test("'last checked' is the newest check, and says nothing when nothing was checked", () => {
  assert.equal(lastChecked(listed), "Sep 30, 2026");
  assert.equal(lastChecked(listed.filter((entry) => !entry.verified)), null);
});

// A guide entry as the topic matchers read it, for the topics that turn on a cuisine.
const entry = (overrides) => ({ id: "x", slug: "x", restaurant: "X", title: "Special", category: "Food deal", cuisine: "American", price: "$5", schedule: "Tue", address: "", verifiedAt: null, verified: true, createdAt: null, updatedAt: null, days: ["Tue"], locations: 1, text: "special $5", ...overrides });

test("a cuisine topic takes the listing's cuisine, or the dish named in the offer", () => {
  assert.ok(topicBySlug("mexican").match(entry({ cuisine: "Mexican", text: "$3 tuesdays" })), "a taqueria's Tuesday is a Mexican food deal");
  assert.ok(!topicBySlug("mexican").match(entry({ title: "Taco Tuesday", text: "taco tuesday $3 tacos" })), "a pub's taco night is a taco deal, not a Mexican restaurant's");
  assert.ok(topicBySlug("sushi").match(entry({ cuisine: "Japanese", text: "half-price maki rolls" })));
  assert.ok(topicBySlug("steak").match(entry({ cuisine: "Steakhouse", text: "$20 prime rib" })));
  assert.ok(!topicBySlug("steak").match(entry({ text: "$9 philly cheesesteak" })), "a cheesesteak is a sandwich");
  assert.ok(topicBySlug("brunch").match(entry({ cuisine: "Breakfast & Brunch" })));
});

test("a deal's place in the guide is its entry and the published topics that list it", () => {
  const alpha = listed.find((candidate) => candidate.restaurant === "Alpha Pub");
  const placed = guidePlacement(listed, { id: alpha.id, restaurant: "Alpha Pub", title: "Half-price wings" });
  assert.equal(placed.entry.id, alpha.id);
  const slugs = placed.topics.map((topic) => topic.slug);
  assert.ok(slugs.includes("wings") && slugs.includes("food-deals"));
  assert.ok(!slugs.includes("monday"), "Monday has too few restaurants to be a page, so nothing links to it");
  // Another branch's row of the same offer finds the entry it was folded into.
  assert.equal(guidePlacement(listed, { id: "another-branch", restaurant: "alpha pub ", title: "Half-price wings" })?.entry.id, alpha.id);
  assert.equal(guidePlacement(listed, { id: "elsewhere", restaurant: "Toronto Wings", title: "Half-price wings" }), null);
});

test("a city is a guide only with enough restaurants in it, at a slug that names its province", async () => {
  const cities = await guideCities(harness.env.DB);
  const ottawa = cities.find((city) => city.name === "Ottawa");
  assert.equal(ottawa.slug, "ottawa-on");
  assert.equal(cityPath(ottawa), "/cities/ottawa-on");
  assert.equal(cityPath(ottawa, "wings"), "/cities/ottawa-on/wings");
  assert.equal(cityHomeQuery(ottawa), "/?city=Ottawa", "a path without its locale, which ChromeLink adds");
  assert.ok(ottawa.restaurants >= MIN_CITY_RESTAURANTS);
  assert.ok(!cities.some((city) => city.name === "Toronto"), "one Toronto restaurant is not a guide");
  assert.ok(MIN_CITY_RESTAURANTS >= MIN_RESTAURANTS);
});

test("slugs keep two cities of one name apart", () => {
  assert.equal(citySlug("Vancouver", "BC"), "vancouver-bc");
  assert.equal(citySlug("Vancouver", "WA"), "vancouver-wa");
  assert.equal(citySlug("Trois-Rivières", "QC"), "trois-rivieres-qc");
  assert.equal(citySlug("Somewhere", ""), "somewhere");
});

test("a topic that is nearly the whole city, or a weekday in a shallow one, is not a page", () => {
  const pub = (name, title, category, on) => ({ id: name, slug: name, restaurant: name, title, category, cuisine: "Pub", price: "$5", schedule: on.join(", "), address: "", verifiedAt: null, verified: true, createdAt: null, updatedAt: null, days: on, locations: 1, text: title.toLowerCase() });
  // Six pubs, every one a Friday happy hour: "happy hours" and "Fridays" would be the hub again.
  const shallow = ["A", "B", "C", "D", "E", "F"].map((name) => pub(name, "Happy hour", "Happy hour", ["Fri"]));
  const slugs = publishedTopics(shallow).map(({ topic }) => topic.slug);
  assert.ok(!slugs.includes("happy-hour"), "every deal in the city is not a topic");
  assert.ok(!slugs.includes("friday"), "nor is a weekday in a city of six restaurants");
});

// Every public deal is either in a guide or on the guides index (app/[locale]/cities/OtherDeals.tsx),
// so none is reachable from the sitemap alone.
test("the deals no guide lists are the small cities', the national ones and those with no open branch", async () => {
  const others = await unguidedDeals(harness.env.DB);
  const byName = Object.fromEntries(others.map((deal) => [deal.restaurant, deal]));
  assert.deepEqual(
    { city: byName["Toronto Wings"]?.city, region: byName["Toronto Wings"]?.region, country: byName["Toronto Wings"]?.country, national: byName["Toronto Wings"]?.national },
    { city: "Toronto", region: "ON", country: "CA", national: false },
    "one Toronto restaurant is not a guide, so its deal is listed by its city",
  );
  assert.equal(byName["National Wings"]?.national, true, "a national promotion is listed as nationwide");
  assert.equal(byName["National Wings"]?.city, "");
  // Unless it is limited to a province (drizzle/0205), which its line on the index then names.
  assert.deepEqual([byName["National Wings"]?.area, byName["Ontario Wings"]?.area, byName["Ontario Wings"]?.national], ["", "Ontario", true]);
  assert.match(code(readFileSync(new URL("../app/[locale]/cities/OtherDeals.tsx", import.meta.url), "utf8")), / · \{deal\.city \|\| deal\.area\}/);
  assert.equal(byName["Closed Wings"]?.city, "Ottawa", "no operating branch: the city the listing names");
  assert.equal(byName["Closed Wings"]?.country, "");
  assert.ok(!byName["Gone Wings"], "an archived deal is not public");
  const guided = new Set((await cityDeals(harness.env.DB, OTTAWA)).map((deal) => deal.restaurant));
  for (const deal of others) assert.ok(!guided.has(deal.restaurant), `${deal.restaurant} is already in the Ottawa guide`);
  assert.ok(!others.some((deal) => deal.restaurant === "Chain Wings"), "a chain's other branch rows in a guide city are the guide's");
});

test("the guides index files the other deals by country and region, nationwide and unplaced apart", async () => {
  const { groupUnguided } = await import("../app/city-groups.ts");
  const deal = (restaurant, city, region, country, national = false) => ({ id: restaurant, slug: restaurant, restaurant, title: "Deal", national, city, region, country });
  const { countries, nationwide } = groupUnguided([
    deal("A", "Kingston", "ON", "CA"),
    deal("B", "Brandon", "MB", "CA"),
    deal("C", "Butte", "MT", "US"),
    deal("D", "", "", "", true),
    deal("E", "Nowhere", "", ""),
  ]);
  assert.deepEqual(nationwide.map((entry) => entry.restaurant), ["D"]);
  assert.deepEqual(countries.map((country) => country.name), ["Canada", "United States", "Other places"]);
  assert.deepEqual(countries[0].regions.map((region) => region.name), ["Manitoba", "Ontario"]);
  assert.equal(countries[2].regions[0].name, "Elsewhere");
});

// Search Console's "Not found": a guide indexed while it was full answers 404 once its city or topic
// drops under the minimum. The nearest page that still answers takes its place, by a permanent
// redirect; an address that was never a guide stays a 404.
test("a guide address that is not a page falls back to the nearest page that still answers", async () => {
  const { env } = harness;
  // A known topic too thin in a city that is still a guide: the city's guide.
  assert.equal(await cityFallback(env, "ottawa-on", "tacos"), "/cities/ottawa-on");
  assert.equal(await cityFallback(env, "ottawa-on", "oysters"), "/cities/ottawa-on");
  // The guide itself is a page, never a redirect to itself; an unknown topic stays a 404.
  assert.equal(await cityFallback(env, "ottawa-on"), null);
  assert.equal(await cityFallback(env, "ottawa-on", "not-a-topic"), null);
  // A city Radar has a branch in that is not a guide (one Toronto restaurant), and a known topic under it: the index.
  const known = await knownCitySlugs(env.DB);
  assert.ok(known.includes("toronto-on"));
  assert.equal(await cityFallback(env, "toronto-on"), "/cities");
  assert.equal(await cityFallback(env, "toronto-on", "wings"), "/cities");
  assert.equal(await cityFallback(env, "toronto-on", "not-a-topic"), null);
  // A city Radar never had: a 404, with or without a topic.
  assert.ok(!known.includes("atlantis-zz"));
  assert.equal(await cityFallback(env, "atlantis-zz"), null);
  assert.equal(await cityFallback(env, "atlantis-zz", "wings"), null);
});

test("a removed deal goes to its city's guide, or the index when its city has none", async () => {
  const { env } = harness;
  assert.equal(await cityGuideOrIndex(env, { name: "Ottawa", region: "ON", country: "CA" }), "/cities/ottawa-on");
  assert.equal(await cityGuideOrIndex(env, { name: "Ottawa", region: "ON", country: "US" }), "/cities", "another country's Ottawa is not this guide");
  assert.equal(await cityGuideOrIndex(env, { name: "Toronto", region: "ON", country: "CA" }), "/cities");
  assert.equal(await cityGuideOrIndex(env, { name: "" }), "/cities");
  assert.equal(await cityGuideOrIndex(env, null), "/cities");
});

test("the guide pages, and the Worker before them, ask for the fallback before answering 404", () => {
  const read = (path) => code(readFileSync(new URL(path, import.meta.url), "utf8"));
  const hub = read("../app/[locale]/cities/[city]/page.tsx");
  assert.match(hub, /if \(!found\?\.deals\.length\) \{\s*const fallback = await cityFallback\(env, slug\);\s*if \(fallback\) permanentRedirect\(`\/en\$\{fallback\}`\);\s*notFound\(\);/);
  const topic = read("../app/[locale]/cities/[city]/[topic]/page.tsx");
  assert.match(topic, /if \(!found\) \{\s*const fallback = await cityFallback\(env, citySlug, slug\);\s*if \(fallback\) permanentRedirect\(`\/en\$\{fallback\}`\);\s*notFound\(\);/);
  // In production a guide with no baked file never reaches the page: the Worker answers it (missingPage).
  const worker = read("../worker/index.ts");
  const missing = worker.slice(worker.indexOf("async function missingPage"));
  // Only once the deploy's not-found page exists: without it no guide was baked, and the render decides.
  assert.match(missing, /const notFound = await bakedNotFound\(request, env, url, locale\);\s*if \(!notFound\) return null;[\s\S]{0,800}fallback = await cityFallback\(env, city, topic\);/);
  assert.match(missing, /fallback = await cityFallback\(env, city, topic\);[\s\S]{0,200}if \(fallback\) \{[\s\S]{0,80}return new Response\(null, \{ status: 308, headers: \{ Location: `\/en\$\{fallback\}`/);
});

// A deal the research passes add has no deal_schedules row; its days are in its schedule text.
// The day pages read the rows alone and missed every such deal the home page showed.
test("a deal with no schedule rows is on the weekdays its schedule text names", async () => {
  n += 1;
  const rid = `r${n}`, lid = `l${n}`, did = `d${n}`;
  restaurant.run(rid, "Text Only Pub", 0);
  branch.run(lid, rid, `${n} Bank St`, "Ottawa", "ON", "operating");
  deal.run(did, did, "Text Only Pub", rid, lid, "Lunch special", "Food deal", "Mon-Fri 11 AM-3 PM", "Ottawa", `${n} Bank St`, "$12", "verified", "2026-12-10 12:00:00", "2026-12-10 12:00:00", "live", null, null);
  const entry = (await cityDeals(harness.env.DB, OTTAWA)).find((candidate) => candidate.restaurant === "Text Only Pub");
  assert.deepEqual([...entry.days].sort(), ["Fri", "Mon", "Thu", "Tue", "Wed"]);
  assert.ok(topicBySlug("monday").match(entry) && !topicBySlug("saturday").match(entry));
});

test("schedule rows are read in any case, as the home page reads them", async () => {
  n += 1;
  const rid = `r${n}`, lid = `l${n}`, did = `d${n}`;
  restaurant.run(rid, "Lower Case Pub", 0);
  branch.run(lid, rid, `${n} Bank St`, "Ottawa", "ON", "operating");
  deal.run(did, did, "Lower Case Pub", rid, lid, "Wing night", "Food deal", "Thursdays", "Ottawa", `${n} Bank St`, "$5", "verified", "2026-12-10 12:00:00", "2026-12-10 12:00:00", "live", null, null);
  days.run(did, "Thu", JSON.stringify(["thursday"]));
  const entry = (await cityDeals(harness.env.DB, OTTAWA)).find((candidate) => candidate.restaurant === "Lower Case Pub");
  assert.deepEqual(entry.days, ["Thu"]);
});

// A chain's offer is one row on its home branch, which can be in another province, with the
// branches it runs at beside it in deal_locations. The guide showed the home branch's address.
test("a chain offer homed in another city shows its branches here, never the other city's address", async () => {
  n += 1;
  const rid = `r${n}`, home = `l${n}`, did = `d${n}`;
  restaurant.run(rid, "Faraway Pizza", 1);
  branch.run(home, rid, "1 Memorial Dr", "Calgary", "AB", "operating");
  deal.run(did, did, "Faraway Pizza", rid, home, "$15 Lunch", "Food deal", "Mon-Fri 11 AM-3 PM", "Calgary", "1 Memorial Dr", "$15", "verified", "2026-12-10 12:00:00", "2026-12-10 12:00:00", "live", null, null);
  const link = db.prepare("INSERT INTO deal_locations (deal_id,location_id,eligibility) VALUES (?,?,'confirmed')");
  link.run(did, home);
  branch.run(`${home}-o1`, rid, "100 Bank St", "Ottawa", "ON", "operating");
  link.run(did, `${home}-o1`);
  let entry = (await cityDeals(harness.env.DB, OTTAWA)).find((candidate) => candidate.restaurant === "Faraway Pizza");
  assert.equal(entry.locations, 1);
  assert.equal(entry.address, "100 Bank St", "its one Ottawa branch, not Calgary");
  branch.run(`${home}-o2`, rid, "200 Rideau St", "Ottawa", "ON", "operating");
  link.run(did, `${home}-o2`);
  entry = (await cityDeals(harness.env.DB, OTTAWA)).find((candidate) => candidate.restaurant === "Faraway Pizza");
  assert.equal(entry.locations, 2, "reads as 2 Ottawa locations");
});

// The pages read the guides from the lists the deploy baked (app/deploy-lists.ts). Read afresh on
// every live render they cost a scan of the catalogue each, and on 2026-12-13 and again on 2026-12-29
// that used up D1's free 5,000,000 rows for the day.
test("the guides, a guide's deals and a deal's guide come from the deploy's lists, and D1 is not read", async () => {
  const { cachedCityDeals, cachedGuideCities, cachedUnguidedDeals, cityGuide } = await import("../app/city-pages.ts");
  const lists = new Map();
  const reading = { DB: { ...harness.env.DB }, BAKE_LIST: (name, list) => lists.set(`/__baked/lists/${name}.json`, JSON.stringify(list)) };
  const read = {
    guides: await cachedGuideCities(reading),
    ottawa: await cachedCityDeals(reading, OTTAWA),
    others: await cachedUnguidedDeals(reading),
    fallback: await cityFallback(reading, "toronto-on"),
  };
  assert.deepEqual([...lists.keys()].sort(), ["/__baked/lists/cities.json", "/__baked/lists/guides.json", "/__baked/lists/guides/ca/ottawa-on.json", "/__baked/lists/unguided-deals.json"], "each list the prerender is handed, under the name it is read back by");

  const baked = {
    DB: { prepare: () => { throw new Error("D1 was read"); } },
    ASSETS: { fetch: async (request) => { const body = lists.get(new URL(request.url).pathname); return new Response(body ?? "", { status: body ? 200 : 404 }); } },
  };
  assert.deepEqual(await cachedGuideCities(baked), read.guides);
  assert.deepEqual(await cachedCityDeals(baked, OTTAWA), read.ottawa);
  assert.deepEqual(await cachedUnguidedDeals(baked), read.others);
  assert.equal(await cityFallback(baked, "toronto-on"), read.fallback);
  assert.equal(await cityFallback(baked, "atlantis-zz"), null, "a made-up address costs no read either");
  const guide = await cityGuide(baked, OTTAWA);
  assert.equal(guide.city.slug, "ottawa-on");
  assert.deepEqual(guide.deals, read.ottawa);
  assert.equal(await cityGuide(baked, { name: "Toronto", region: "ON", country: "CA" }), null, "a city with no guide is not looked up");
  assert.equal(await cityGuide(baked, { ...OTTAWA, country: "US" }), null, "nor is another country's Ottawa");
});

test("the pages read the guides through the deploy's lists", () => {
  for (const file of ["app/[locale]/cities/page.tsx", "app/[locale]/cities/[city]/page.tsx", "app/[locale]/cities/[city]/[topic]/page.tsx", "app/[locale]/deals/[slug]/page.tsx", "app/[locale]/links/page.tsx", "app/[locale]/page.tsx", "app/sitemap.ts", "worker/index.ts"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\b(guideCities|cityDeals|unguidedDeals|knownCitySlugs|recentChecks|catalogStats)\(/, `${file} works a list out afresh on every render`);
  }
});
