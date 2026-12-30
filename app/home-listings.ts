import { guideCities, type GuideCity } from "./city-pages";
import { publicDealPredicate } from "./deal-lifecycle";
import { deployList, type ListEnv } from "./deploy-lists";
import { offerArea } from "./region-names";

// What the home page's server HTML says about the catalogue, for a reader who never runs its script.
//
// Why. Everything else on the home page that names a deal is drawn in the browser from /api/deals,
// which robots.txt keeps crawlers out of. Google renders the page, finds that fetch blocked, and
// sees a page about restaurant deals that links to none: the page with the most authority on the
// site passed none of it to a deal or a city guide. This is the part of the home page that is in
// the HTML itself: the deals most recently checked against their source, and the city guides.
//
// Why "most recently checked" rather than the first page of the results below. Those depend on the
// reader (their country, their place, their filters) and are worked out in the browser; the server
// copy is one page for everyone, baked at deploy (scripts/prerender-deals.mjs). The deals whose
// checks are newest are the same for everyone, are the ones Radar can most stand behind, and say
// what Radar is for: when each was last checked, which no stale deal directory does.

/** One deal as the home page's server list shows it. */
export interface RecentCheck {
  id: string;
  slug: string | null;
  restaurant: string;
  title: string;
  /** "Ottawa, ON", or "" for a chain's brand-wide or national offer, which runs in many cities. "Ontario" for one limited to it. */
  place: string;
  verifiedAt: string;
}

export interface HomeListings {
  recentChecks: RecentCheck[];
  guides: GuideCity[];
  stats: CatalogStats;
}

/**
 * The size and freshness of the public catalogue, for the hero's figures (app/HomeStats.tsx).
 *
 * Counted over every public deal rather than the cards the list below draws: the list is one card
 * per place (a bar with five nightly specials is one card), and its count was being read as the
 * number of deals. Restaurants are places - a branch where an offer runs - and cities are the
 * cities those places are in, the way the city guides count them (app/city-pages.ts), so the
 * figures agree with what a reader finds by following them. A deal past its own end date is left
 * out even while the cleanup cron has yet to retire it.
 */
export interface CatalogStats {
  deals: number;
  restaurants: number;
  cities: number;
  /** Public deals whose last check against their source was on or after `checkedSince`. */
  checked: number;
  /** The start of that window, as SQL stores timestamps ("2026-09-18 01:40:00", UTC). */
  checkedSince: string;
}

/** How far back the hero's "checked since" figure counts. */
export const CHECKED_WINDOW_DAYS = 30;

/** A time as D1 stores and compares timestamps: "YYYY-MM-DD HH:MM:SS", UTC. */
function sqlTimestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

// The freshness figure is stated against a fixed date ("checked since Sep 18") rather than as "in the
// last 30 days": the home page is baked once per deploy, and a rolling window would quietly
// overstate itself as the page aged, while a count since a date stays true (rounded down, as the
// other figures are, for the deals retired between reads).
export async function catalogStats(db: D1Database, now = Date.now()): Promise<CatalogStats> {
  const current = `${publicDealPredicate} AND (d.expires_at IS NULL OR datetime(d.expires_at) > datetime('now'))`;
  const checkedSince = sqlTimestamp(now - CHECKED_WINDOW_DAYS * 86_400_000);
  const row = await db.prepare(
    `WITH placed AS (
       SELECT d.location_id AS location_id FROM deals d
        WHERE ${current} AND COALESCE(d.location_scope, '') <> 'national' AND d.location_id IS NOT NULL
       UNION
       SELECT dl.location_id FROM deals d JOIN deal_locations dl ON dl.deal_id = d.id
        WHERE ${current} AND COALESCE(d.location_scope, '') <> 'national'
     )
     SELECT (SELECT COUNT(*) FROM deals d WHERE ${current}) AS deals,
            (SELECT COUNT(*) FROM deals d WHERE ${current}
                AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
                AND datetime(d.verified_at) >= datetime(?)) AS checked,
            COUNT(DISTINCT l.id) AS restaurants,
            COUNT(DISTINCT LOWER(TRIM(l.city)) || '|' || COALESCE(l.region, '') || '|' || l.country) AS cities
       FROM placed p JOIN restaurant_locations l ON l.id = p.location_id
      WHERE l.status = 'operating' AND TRIM(COALESCE(l.city, '')) <> '' AND l.country IS NOT NULL`,
  ).bind(checkedSince).first<Omit<CatalogStats, "checkedSince">>();
  return {
    deals: Number(row?.deals || 0),
    restaurants: Number(row?.restaurants || 0),
    cities: Number(row?.cities || 0),
    checked: Number(row?.checked || 0),
    checkedSince,
  };
}

/**
 * A count as the hero states it: rounded down, so the claim stays true as deals come and go
 * between the reads. 1,060 is "1,000+", 557 is "500+", 64 is "60+"; under ten it is exact.
 * `plus` says whether the figure was rounded, and so whether it takes a "+".
 */
export function roundedDown(count: number): { value: number; plus: boolean } {
  const n = Math.max(0, Math.floor(count));
  if (n < 10) return { value: n, plus: false };
  const step = n < 100 ? 10 : 100;
  return { value: Math.floor(n / step) * step, plus: true };
}

/** How many deals the list shows. One per restaurant, so a chain with ten offers cannot fill it. */
export const RECENT_CHECKS = 12;

// Read this many rows to find RECENT_CHECKS restaurants: a restaurant checked in one sitting can
// carry a dozen rows with the same timestamp.
const SCAN = 80;

type Row = {
  id: string;
  slug: string | null;
  restaurant: string;
  title: string;
  verified_at: string;
  location_scope: string | null;
  offer_regions: string | null;
  city: string | null;
  region: string | null;
};

export async function recentChecks(db: D1Database): Promise<RecentCheck[]> {
  const { results } = await db.prepare(
    `SELECT d.id, d.slug, d.restaurant, d.title, d.verified_at, d.location_scope, d.offer_regions,
            COALESCE(l.city, d.city) AS city, l.region AS region
       FROM deals d LEFT JOIN restaurant_locations l ON l.id = d.location_id
      WHERE ${publicDealPredicate}
        AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
        AND (d.expires_at IS NULL OR datetime(d.expires_at) > datetime('now'))
      ORDER BY datetime(d.verified_at) DESC, d.id
      LIMIT ?`,
  ).bind(SCAN).all<Row>();
  const seen = new Set<string>();
  const picked: RecentCheck[] = [];
  for (const row of results || []) {
    const key = row.restaurant.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // A chain's offer runs at many branches, so naming the one the row happens to carry would be
    // wrong for most of them (the share cards follow the same rule). One limited to a province or two
    // says so: its price is no use to a reader anywhere else.
    const chainWide = row.location_scope === "brand" || row.location_scope === "national";
    picked.push({
      id: row.id,
      slug: row.slug,
      restaurant: row.restaurant,
      title: row.title,
      place: chainWide ? offerArea(row.offer_regions) : [row.city, row.region].filter(Boolean).join(", "),
      verifiedAt: row.verified_at,
    });
    if (picked.length === RECENT_CHECKS) break;
  }
  return picked;
}

/**
 * What the home page shows of the catalogue, as the deploy read it (app/deploy-lists.ts). The baked
 * page is made from it, and so is a client navigation to the page, which is rendered live: each of
 * the three reads the whole public catalogue, and none changes faster than staff check deals.
 */
export function homeListings(env: ListEnv, now = Date.now()): Promise<HomeListings> {
  return deployList(env, "home", async (db) => {
    const [checks, guides, stats] = await Promise.all([recentChecks(db), guideCities(db), catalogStats(db, now)]);
    return { recentChecks: checks, guides, stats };
  }, now);
}
