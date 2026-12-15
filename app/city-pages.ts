import { currentDealPredicate } from "./deal-lifecycle";
import { scheduleRowDays, scheduleWeekdays } from "./search";
import { slugify } from "./slug";

// The city guides: /en/cities, one hub per city (/en/cities/ottawa-on) and the topic pages under
// it (/en/cities/ottawa-on/happy-hour, /wings, /monday ...).
//
// Why these pages exist. Every deal already has a page, but nobody searches for "Finnigan's Cove
// 50c wings"; they search for "happy hour Ottawa" and "wing night Ottawa". The home page cannot
// answer those: a city on it is a client-side filter over one URL, canonical to the bare home page,
// with the list drawn in the browser. A topic page is a real address whose server HTML names every
// deal in it, so a crawler - and a reader who never runs the script - sees the answer.
//
// Why only cities and topics with enough in them. A page for a city with two listings, or for
// "tacos" with one, is the thin page a search engine learns to ignore (Google's doorway and scaled
// content policies), and it would say Radar is bigger than it is. A city is a guide only with at
// least MIN_CITY_RESTAURANTS restaurants in it, and a topic only with MIN_RESTAURANTS; anything less
// is not a page at all: 404, and not in the sitemap. The catalogue decides which pages exist, so a
// city or a topic appears the day it has enough in it, with no code change.
//
// It started as Ottawa alone, at /en/ottawa. Those addresses now redirect here (LEGACY_CITY).

/** A city with enough in it to be a guide. */
export interface GuideCity {
  /** As the branches spell it: "Ottawa". */
  name: string;
  /** "ottawa-on": the name and the province or state, so Vancouver BC and Vancouver WA never meet. */
  slug: string;
  /** "ON", or "" when no branch recorded one. */
  region: string;
  country: string;
  restaurants: number;
  deals: number;
}

/** The fewest restaurants a city needs to be a guide. */
export const MIN_CITY_RESTAURANTS = 5;

/** The city guides' index, and each guide's address under it. Without the locale; they are English only. */
export const GUIDES_PATH = "/cities" as const;
export const cityPath = (city: Pick<GuideCity, "slug">, topic?: string): `/${string}` => `${GUIDES_PATH}/${city.slug}${topic ? `/${topic}` : ""}`;

/**
 * A guide page's share card: /og/cities/ottawa-on.png, /og/cities/ottawa-on/happy-hour.png. Drawn at
 * deploy by scripts/prerender-deals.mjs (scripts/city-og.mjs) from the baked page, the way a deal's
 * is; a guide that has none yet is answered with /og.png by the Worker.
 */
export const cityCardPath = (city: Pick<GuideCity, "slug">, topic?: string): `/og/${string}.png` => `/og${cityPath(city, topic)}.png`;

/** The slug a city's guide lives at: "ottawa-on". */
export function citySlug(name: string, region: string | null | undefined): string {
  const code = String(region || "").trim().toLowerCase();
  return [slugify(name), code ? slugify(code) : ""].filter(Boolean).join("-");
}

/** Where the home page's search opens on this city, for "see what is on right now". */
export const cityHomeQuery = (city: Pick<GuideCity, "name">): `/${string}` => `/?city=${encodeURIComponent(city.name)}`;

/** The one city the guide began with, for the redirects from its old addresses (app/[locale]/ottawa). */
export const LEGACY_CITY = { name: "Ottawa", region: "ON", country: "CA" } as const;

export const MIN_RESTAURANTS = 3;

/** One deal as a city page lists it. Branches of the same offer are folded into `locations`. */
export interface CityDeal {
  id: string;
  slug: string | null;
  restaurant: string;
  title: string;
  category: string;
  cuisine: string;
  price: string;
  schedule: string;
  address: string;
  verifiedAt: string | null;
  verified: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  days: string[];
  locations: number;
  /** Everything the topic matchers read: title, price, description. Lower-cased. */
  text: string;
}

export interface Topic {
  slug: string;
  /** "happy hours": the plural noun phrase the title, headings and links are built from. */
  label: string;
  match: (deal: CityDeal) => boolean;
}

const DAYS = [
  ["monday", "Mon"], ["tuesday", "Tue"], ["wednesday", "Wed"], ["thursday", "Thu"],
  ["friday", "Fri"], ["saturday", "Sat"], ["sunday", "Sun"],
] as const;

/** Weekday short names by number, 0 = Sunday, as search.ts numbers them. */
const SHORT_DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const word = (pattern: RegExp) => (deal: CityDeal) => pattern.test(deal.text);
const cuisine = (...names: string[]) => (deal: CityDeal) => names.includes(deal.cuisine);
const either = (...tests: ((deal: CityDeal) => boolean)[]) => (deal: CityDeal) => tests.some((match) => match(deal));

export const TOPICS: readonly Topic[] = [
  { slug: "happy-hour", label: "happy hours", match: (d) => d.category === "Happy hour" },
  { slug: "food-deals", label: "food deals", match: (d) => d.category === "Food deal" },
  { slug: "wings", label: "wing deals", match: word(/\bwings?\b/) },
  { slug: "pizza", label: "pizza deals", match: word(/\bpizzas?\b/) },
  { slug: "burgers", label: "burger deals", match: word(/\bburgers?\b/) },
  { slug: "tacos", label: "taco deals", match: word(/\btacos?\b/) },
  { slug: "oysters", label: "oyster deals", match: word(/\boysters?\b|\bshuck/) },
  // The dishes and cuisines people search a city for ("cheap sushi Ottawa", "Mexican food deals").
  // A cuisine topic reads the listing's cuisine as well as the offer's words: a taqueria's
  // "$3 Tuesdays" says nothing about Mexican food, and is still the answer.
  { slug: "sushi", label: "sushi deals", match: either(cuisine("Sushi"), word(/\bsushi\b|\bmaki\b|\bsashimi\b/)) },
  { slug: "nachos", label: "nacho deals", match: word(/\bnachos?\b/) },
  { slug: "steak", label: "steak deals", match: either(cuisine("Steakhouse"), word(/\bsteaks?\b|\bstriploin\b|\bsirloin\b|\bribeye\b/)) },
  { slug: "brunch", label: "brunch deals", match: either(cuisine("Breakfast & Brunch"), word(/\bbrunch\b/)) },
  { slug: "mexican", label: "Mexican food deals", match: cuisine("Mexican") },
  { slug: "italian", label: "Italian food deals", match: cuisine("Italian") },
  ...DAYS.map(([slug, short]): Topic => ({
    slug,
    label: `deals on ${slug[0].toUpperCase()}${slug.slice(1)}s`,
    match: (d) => d.days.includes(short),
  })),
];

export function topicBySlug(slug: string): Topic | undefined {
  return TOPICS.find((topic) => topic.slug === slug);
}

/** How many distinct restaurants a list of deals is spread over. */
export const restaurantCount = (deals: readonly CityDeal[]) => new Set(deals.map((deal) => deal.restaurant.toLowerCase())).size;

/** A weekday page is only worth having in a city with this many restaurants; in a smaller one it lists the hub again. */
export const MIN_WEEKDAY_CITY_RESTAURANTS = 10;

/** A topic holding this share of the hub's deals or more is the hub under another name, and not a page of its own. */
export const MAX_TOPIC_SHARE = 0.8;

const isWeekday = (topic: Topic) => DAYS.some(([slug]) => slug === topic.slug);

/**
 * The topics with enough in them to be a page, each with the deals that make it up. Enough means
 * MIN_RESTAURANTS restaurants, and less than MAX_TOPIC_SHARE of the city's deals; a weekday also
 * needs a city deep enough that its Monday is not just its whole list again. Across many cities
 * those near-copies are what search engines treat as doorway pages.
 */
export function publishedTopics(deals: readonly CityDeal[]): { topic: Topic; deals: CityDeal[] }[] {
  const deepCity = restaurantCount(deals) >= MIN_WEEKDAY_CITY_RESTAURANTS;
  return TOPICS.filter((topic) => deepCity || !isWeekday(topic))
    .map((topic) => ({ topic, deals: deals.filter(topic.match) }))
    .filter(({ deals: matched }) => restaurantCount(matched) >= MIN_RESTAURANTS && matched.length < deals.length * MAX_TOPIC_SHARE);
}

/**
 * What folds two rows into one guide entry: the same offer, by name, at the same restaurant. A
 * deal page uses it to find the entry it was folded into, when another branch's row leads it.
 */
export function cityDealKey(restaurant: string, title: string): string {
  return `${restaurant.trim().toLowerCase()}\u0000${title.trim().toLowerCase()}`;
}

/**
 * Where a deal sits in the guide: its entry, and the published topics that entry is listed under.
 * Null when the deal is not in the guide at all (another city, a national promotion, a closed
 * branch), so a deal page only links to topic pages that exist and actually list it.
 */
export function guidePlacement(deals: readonly CityDeal[], deal: { id: string; restaurant: string; title: string }) {
  const key = cityDealKey(deal.restaurant, deal.title);
  const entry = deals.find((candidate) => candidate.id === deal.id)
    ?? deals.find((candidate) => cityDealKey(candidate.restaurant, candidate.title) === key);
  if (!entry) return null;
  return { entry, topics: publishedTopics(deals).filter(({ topic }) => topic.match(entry)).map(({ topic }) => topic) };
}

interface Row {
  id: string;
  slug: string | null;
  restaurant: string;
  title: string;
  category: string;
  cuisine: string;
  price: string;
  schedule: string;
  address: string;
  verification_status: string | null;
  verified_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  description: string | null;
}

const IN_CITY = `l.city = ? AND COALESCE(l.region, '') = ? AND l.country = ? AND l.status = 'operating'`;

/** Where a city's deals are looked up: the three columns a branch is placed by. */
export type CityKey = Pick<GuideCity, "name" | "region" | "country">;

/**
 * Every public deal that runs at an operating branch in the city, one entry per restaurant and
 * offer. A deal is in the city when its own branch is, or when it lists a branch there
 * (deal_locations) - a chain's offer carries its home branch on the row and the rest beside it.
 * National chain promotions are left out: they run everywhere, and say nothing about this city.
 */
export async function cityDeals(db: D1Database, city: CityKey): Promise<CityDeal[]> {
  const where = [city.name, city.region || "", city.country];
  const [dealRows, scheduleRows, branchRows] = await Promise.all([
    db.prepare(
      `SELECT d.id, d.slug, d.restaurant, d.title, d.category, d.cuisine, d.price, d.schedule, d.address,
              d.verification_status, d.verified_at, d.created_at, d.updated_at, d.description
         FROM deals d
        WHERE ${currentDealPredicate}
          AND COALESCE(d.location_scope, '') <> 'national'
          AND (d.location_id IN (SELECT l.id FROM restaurant_locations l WHERE ${IN_CITY})
               OR d.id IN (SELECT dl.deal_id FROM deal_locations dl JOIN restaurant_locations l ON l.id = dl.location_id WHERE ${IN_CITY}))
        ORDER BY d.restaurant, d.title, d.id`,
    ).bind(...where, ...where).all<Row>(),
    db.prepare(
      `SELECT s.deal_id, s.days FROM deal_schedules s
         JOIN deals d ON d.id = s.deal_id
        WHERE ${currentDealPredicate}
          AND (d.location_id IN (SELECT l.id FROM restaurant_locations l WHERE ${IN_CITY})
               OR d.id IN (SELECT dl.deal_id FROM deal_locations dl JOIN restaurant_locations l ON l.id = dl.location_id WHERE ${IN_CITY}))`,
    ).bind(...where, ...where).all<{ deal_id: string; days: string }>(),
    // The deal's branches in this city: its own, and the ones it lists. A chain's offer carries its
    // home branch on the row, which may be in another city entirely.
    db.prepare(
      `SELECT d.id AS deal_id, l.id AS location_id, l.address AS address FROM deals d
         JOIN restaurant_locations l ON l.id = d.location_id
        WHERE ${currentDealPredicate} AND ${IN_CITY}
       UNION
       SELECT d.id, l.id, l.address FROM deals d
         JOIN deal_locations dl ON dl.deal_id = d.id
         JOIN restaurant_locations l ON l.id = dl.location_id
        WHERE ${currentDealPredicate} AND ${IN_CITY}`,
    ).bind(...where, ...where).all<{ deal_id: string; location_id: string; address: string }>(),
  ]);

  // A deal's weekdays, as the topic pages name them ("Mon"). From its deal_schedules rows when it
  // has any that name a day, read the way the home page reads them (any case, whole or short, or
  // 0-6); otherwise from its schedule text, as the home page's "on now" and day filter do. The day
  // pages used to read the rows alone, and the research passes add deals with no rows, so every
  // deal listed since then was missing from /monday ... /sunday while the home page showed it.
  const daysOf = new Map<string, Set<string>>();
  for (const { deal_id, days } of scheduleRows.results || []) {
    const set = daysOf.get(deal_id) || new Set<string>();
    for (const day of scheduleRowDays(days)) set.add(SHORT_DAY[day]);
    daysOf.set(deal_id, set);
  }
  const weekdaysOf = (row: Row) => {
    const fromRows = daysOf.get(row.id);
    if (fromRows && fromRows.size) return fromRows;
    return new Set(scheduleWeekdays(String(row.schedule || "")).map((day) => SHORT_DAY[day]));
  };

  const branchesOf = new Map<string, Map<string, string>>();
  for (const { deal_id, location_id, address } of branchRows.results || []) {
    const branches = branchesOf.get(deal_id) || new Map<string, string>();
    branches.set(location_id, address);
    branchesOf.set(deal_id, branches);
  }
  // Per entry, every branch in this city that it runs at, so a chain's offer counts its branches
  // here and never shows the address of a branch somewhere else.
  const entryBranches = new Map<string, Map<string, string>>();

  const folded = new Map<string, CityDeal>();
  for (const row of dealRows.results || []) {
    const key = cityDealKey(row.restaurant, row.title);
    const existing = folded.get(key);
    const branches = entryBranches.get(key) || new Map<string, string>();
    for (const [id, address] of branchesOf.get(row.id) || []) branches.set(id, address);
    entryBranches.set(key, branches);
    if (existing) {
      for (const day of weekdaysOf(row)) if (!existing.days.includes(day)) existing.days.push(day);
      continue;
    }
    folded.set(key, {
      id: row.id,
      slug: row.slug,
      restaurant: row.restaurant,
      title: row.title,
      category: row.category,
      cuisine: row.cuisine,
      price: row.price,
      schedule: row.schedule,
      address: row.address,
      verifiedAt: row.verified_at,
      verified: row.verification_status === "verified",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      days: [...weekdaysOf(row)],
      locations: 1,
      text: `${row.title} ${row.price} ${row.description || ""}`.toLowerCase(),
    });
  }
  for (const [key, entry] of folded) {
    const branches = [...(entryBranches.get(key) || new Map<string, string>()).values()];
    entry.locations = Math.max(1, branches.length);
    if (branches.length === 1 && branches[0]) entry.address = branches[0];
  }
  return [...folded.values()];
}

/**
 * Every city with enough in it to be a guide, the deepest first. The same placement rule as
 * cityDeals - a deal counts where its own branch is and where it lists a branch, never when it is a
 * national promotion - counted in one pass over the catalogue rather than one query per city.
 * Restaurants are counted by name, the way restaurantCount does, so a chain's branches are one.
 */
export async function guideCities(db: D1Database): Promise<GuideCity[]> {
  const { results } = await db.prepare(
    `WITH placed AS (
       SELECT d.id, d.restaurant, d.location_id AS location_id FROM deals d
        WHERE ${currentDealPredicate} AND COALESCE(d.location_scope, '') <> 'national' AND d.location_id IS NOT NULL
       UNION
       SELECT d.id, d.restaurant, dl.location_id FROM deals d JOIN deal_locations dl ON dl.deal_id = d.id
        WHERE ${currentDealPredicate} AND COALESCE(d.location_scope, '') <> 'national'
     )
     SELECT l.city AS name, COALESCE(l.region, '') AS region, l.country AS country,
            COUNT(DISTINCT LOWER(p.restaurant)) AS restaurants, COUNT(DISTINCT p.id) AS deals
       FROM placed p JOIN restaurant_locations l ON l.id = p.location_id
      WHERE l.status = 'operating' AND TRIM(COALESCE(l.city, '')) <> '' AND l.country IS NOT NULL
      GROUP BY l.city, COALESCE(l.region, ''), l.country
     HAVING restaurants >= ?
      ORDER BY restaurants DESC, l.city`,
  ).bind(MIN_CITY_RESTAURANTS).all<Omit<GuideCity, "slug">>();
  return (results || []).map((row) => ({ ...row, slug: citySlug(row.name, row.region) }));
}

// The guide reads, held for ten minutes per isolate, the way homeListings holds the home page's.
//
// Every guide page, every topic and day page under it, and every deal page in a guide city read
// cityDeals for that city, and the guide pages read guideCities too. Each of those queries walks
// the whole public catalogue: the predicates that place a deal in a city are an OR across its own
// branch and the branches it lists, which no index answers, so a read costs about as many rows as
// there are deals, whichever city it is for. Read afresh on every render, Ottawa's deal pages alone
// read Ottawa's guide once each, and a deploy - a new cache namespace, so every page in every colo
// renders again on its next visit - turned a crawl of the site into millions of rows in a morning:
// on 2026-12-13 the account passed D1's free 5,000,000 rows a day before 3:05 AM Toronto, and D1
// refused every read until midnight UTC.
//
// Held, an isolate reads each city's guide once per TTL however many pages it renders from it. The
// guides change only when staff check or publish deals, and the pages built from them are already
// served up to EDGE_CACHE_FRESH_MS old (worker/index.ts), so ten minutes more is not news to a
// reader. The raw readers stay exported unheld: tests change the catalogue between reads, and a
// caller that must see a write it just made should call them directly.
const GUIDE_TTL_MS = 10 * 60_000;
// A ceiling on the cities held at once, well above the number of guides, so a run of addresses for
// cities that are not guides cannot grow the map without bound.
const GUIDE_CITIES_HELD = 500;

interface Held<T> { at: number; db: D1Database; value: Promise<T> }

let heldGuideCities: Held<GuideCity[]> | null = null;
const heldCityDeals = new Map<string, Held<CityDeal[]>>();

function hold<T>(read: () => Promise<T>, db: D1Database, now: number, drop: (held: Held<T>) => void): Held<T> {
  const held: Held<T> = { at: now, db, value: read() };
  // A failed read is not kept: the next render tries again rather than serving the failure for the
  // whole TTL - which matters most on exactly the day D1 is refusing reads.
  held.value.catch(() => drop(held));
  return held;
}

/** guideCities, held per isolate for GUIDE_TTL_MS. What the pages should call. */
export function cachedGuideCities(db: D1Database, now = Date.now()): Promise<GuideCity[]> {
  if (heldGuideCities && heldGuideCities.db === db && now - heldGuideCities.at < GUIDE_TTL_MS) return heldGuideCities.value;
  heldGuideCities = hold(() => guideCities(db), db, now, (held) => { if (heldGuideCities === held) heldGuideCities = null; });
  return heldGuideCities.value;
}

/** cityDeals, held per isolate and city for GUIDE_TTL_MS. What the pages should call. */
export function cachedCityDeals(db: D1Database, city: CityKey, now = Date.now()): Promise<CityDeal[]> {
  const key = [city.name, city.region || "", city.country].join("\u0000");
  const found = heldCityDeals.get(key);
  if (found && found.db === db && now - found.at < GUIDE_TTL_MS) return found.value;
  if (!found && heldCityDeals.size >= GUIDE_CITIES_HELD) {
    for (const [stored, held] of heldCityDeals) if (now - held.at >= GUIDE_TTL_MS) heldCityDeals.delete(stored);
    if (heldCityDeals.size >= GUIDE_CITIES_HELD) heldCityDeals.delete(heldCityDeals.keys().next().value as string);
  }
  const held = hold(() => cityDeals(db, city), db, now, (dropped) => { if (heldCityDeals.get(key) === dropped) heldCityDeals.delete(key); });
  heldCityDeals.set(key, held);
  return held.value;
}

/** The guide a slug names, or undefined when no city with enough in it has that slug. */
export async function guideCityBySlug(db: D1Database, slug: string): Promise<GuideCity | undefined> {
  return (await guideCities(db)).find((city) => city.slug === slug);
}

/** A city Radar has, or had, a branch in, whether or not it is a guide now. */
export interface KnownCity extends CityKey {
  slug: string;
}

/**
 * The city a guide slug names among every city Radar has a branch in, of any status: the cities
 * that are guides, and the ones that were (or never had enough to be). Undefined for a slug no
 * branch was ever placed under. One short row per city, slugged here the way guideCities slugs
 * them, so the two cannot disagree about what a slug names. Read only on the not-found path.
 */
export async function knownCityBySlug(db: D1Database, slug: string): Promise<KnownCity | undefined> {
  const { results } = await db.prepare(
    `SELECT DISTINCT city AS name, COALESCE(region, '') AS region, country FROM restaurant_locations
      WHERE TRIM(COALESCE(city, '')) <> '' AND country IS NOT NULL`,
  ).all<CityKey>();
  for (const row of results || []) {
    if (citySlug(row.name, row.region) === slug) return { ...row, slug };
  }
  return undefined;
}

/**
 * Where a guide address that is not a page should send its reader, or null when it should stay a
 * 404. A guide is not permanent: a city drops under MIN_CITY_RESTAURANTS, a topic under
 * MIN_RESTAURANTS, and the pages search engines indexed while they were full turn into 404s
 * (Search Console's "Not found"). The nearest page that still answers the question is the better
 * answer, and a permanent redirect tells the index to move on.
 *
 *   - a known topic in a city that is still a guide          -> that city's guide
 *   - a city that was never a guide or no longer is one,
 *     or a known topic under it                              -> the guides index
 *   - an unknown topic, or a city Radar never had a branch in -> null: a 404, so junk addresses do
 *     not become redirects to real pages
 *
 * Called only once a page has decided it is a 404, so the two reads cost nothing on a page that
 * renders. Paths are without the locale (the guides are English only).
 */
export async function cityFallback(db: D1Database, city: string, topic?: string): Promise<`/${string}` | null> {
  if (topic !== undefined && !topicBySlug(topic)) return null;
  const guide = await guideCityBySlug(db, city);
  if (guide) return topic === undefined ? null : cityPath(guide);
  return (await knownCityBySlug(db, city)) ? GUIDES_PATH : null;
}

/**
 * The guide a deal's city has, or the guides index when it has none (too few restaurants, or a
 * deal with no city on record): where a public deal's address goes once the deal is gone for good.
 */
export async function cityGuideOrIndex(db: D1Database, city: { name?: string | null; region?: string | null; country?: string | null } | null | undefined): Promise<`/${string}`> {
  const name = String(city?.name || "").trim();
  if (!name) return GUIDES_PATH;
  const guide = await guideCityBySlug(db, citySlug(name, city?.region));
  return guide && (!city?.country || guide.country === city.country) ? cityPath(guide) : GUIDES_PATH;
}

/** "Oct 1, 2026" from a D1 timestamp, or null when there is none. */
export function shortDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(/[Zz]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The newest check among the deals, which is what "last checked" can honestly claim. */
export function lastChecked(deals: readonly CityDeal[]): string | null {
  const dates = deals.filter((deal) => deal.verified && deal.verifiedAt).map((deal) => deal.verifiedAt as string).sort();
  return shortDate(dates[dates.length - 1]);
}

/** The newest change among the deals, for the sitemap's lastmod. */
export function lastChanged(deals: readonly CityDeal[]): string | undefined {
  const dates = deals.map((deal) => deal.updatedAt).filter((value): value is string => Boolean(value)).sort();
  const newest = dates[dates.length - 1];
  return newest ? new Date(`${newest.replace(" ", "T")}Z`).toISOString() : undefined;
}

/** A public deal no city guide lists, as the guides index links to it (OtherDeals in app/[locale]/cities). */
export interface UnguidedDeal {
  id: string;
  slug: string | null;
  restaurant: string;
  title: string;
  /** A chain's promotion that runs everywhere it has restaurants (location_scope 'national'). */
  national: boolean;
  /** "Kingston"; for a deal with no operating branch on record, the city its listing names; "" for a national one. */
  city: string;
  region: string;
  country: string;
}

/**
 * Every public deal that no city guide lists: the deals in cities with too few restaurants to be a
 * guide, the national chain promotions, and any deal with no operating branch on record.
 *
 * Why. The sitemap names every public deal, but a sitemap entry is a hint; what gets a page crawled
 * and kept is a link from a page that is itself crawled. The guides link only to the deals in their
 * own city, the home page's results are drawn in the browser from /api/deals (which robots.txt
 * closes), and a similar-deals link is chance. So these pages were reachable from the sitemap alone,
 * the pages Search Console reports as "Discovered - currently not indexed". The guides index (baked
 * at deploy) lists them, so every public deal is one link from a page the footer links to.
 *
 * A deal is placed by the same rule as guideCities: its own branch and the branches it lists, never
 * a national promotion, an operating branch in a named city, restaurants counted by name. A deal
 * any guide lists is left out, by id. One row per deal, placed at the first of its places by
 * country, region and city; grouped in SQL, so the Worker parses one short row per deal.
 */
export async function unguidedDeals(db: D1Database): Promise<UnguidedDeal[]> {
  const operating = `l.status = 'operating' AND TRIM(COALESCE(l.city, '')) <> '' AND l.country IS NOT NULL`;
  const local = `${currentDealPredicate} AND COALESCE(d.location_scope, '') <> 'national'`;
  const { results } = await db.prepare(
    `WITH placed AS (
       SELECT d.id, LOWER(d.restaurant) AS restaurant, l.city, COALESCE(l.region, '') AS region, l.country
         FROM deals d JOIN restaurant_locations l ON l.id = d.location_id
        WHERE ${local} AND ${operating}
       UNION
       SELECT d.id, LOWER(d.restaurant), l.city, COALESCE(l.region, ''), l.country
         FROM deals d JOIN deal_locations dl ON dl.deal_id = d.id JOIN restaurant_locations l ON l.id = dl.location_id
        WHERE ${local} AND ${operating}
     ),
     guides AS (
       SELECT city, region, country FROM placed GROUP BY city, region, country HAVING COUNT(DISTINCT restaurant) >= ?
     ),
     guided AS (
       SELECT DISTINCT p.id FROM placed p JOIN guides g ON g.city = p.city AND g.region = p.region AND g.country = p.country
     ),
     first_place AS (
       SELECT id, MIN(country || char(31) || region || char(31) || city) AS place FROM placed GROUP BY id
     )
     SELECT d.id, d.slug, d.restaurant, d.title, COALESCE(f.place, '') AS place, d.city AS deal_city,
            CASE WHEN COALESCE(d.location_scope, '') = 'national' THEN 1 ELSE 0 END AS national
       FROM deals d LEFT JOIN first_place f ON f.id = d.id
      WHERE ${currentDealPredicate} AND d.id NOT IN (SELECT id FROM guided)
      ORDER BY d.restaurant, d.title, d.id`,
  ).bind(MIN_CITY_RESTAURANTS).all<{ id: string; slug: string | null; restaurant: string; title: string; place: string; deal_city: string | null; national: number }>();
  return (results || []).map(({ place, deal_city, national, ...deal }) => {
    if (place) {
      const [country = "", region = "", city = ""] = place.split("\u001f");
      return { ...deal, national: false, city, region, country };
    }
    // No operating branch on record: the city the listing itself names, with no region to file it under.
    return { ...deal, national: Boolean(national), city: national ? "" : String(deal_city || "").trim(), region: "", country: "" };
  });
}
