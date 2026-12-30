// The share card for a city guide page: a 1200 x 630 PNG that names the city, says how many deals
// the guide holds, and shows a few of them.
//
// The guides are where every campaign, bio and creator link lands, and until this they all
// previewed as the site-wide /og.png - the same picture for Ottawa's happy hours as for Austin's
// tacos. The card puts the city and its deals in the preview, which is the part of a shared link
// people actually see.
//
// Drawn at deploy by scripts/prerender-deals.mjs from the page it has just baked, so the card says
// exactly what the page says: the city and heading from the hero's data-card-* attributes, the
// deals, in the page's order, from its ItemList, and each deal's words from the database the page
// was rendered from. Packed with the deals' cards (app/deploy-packs.mjs) and answered by the Worker at
// /og/cities/<city>[/<topic>].png (cityCardPath in app/city-pages.ts), or with /og.png when there is
// none.
import { ImageResponse } from "@vercel/og";
import { BACKGROUND, CORAL, HEIGHT, INK, MUTED, WIDTH, box, clip, printable, text } from "./deal-og.mjs";

const ENTITIES = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };

/** An HTML attribute's value as React wrote it, unescaped. */
export function unescapeHtml(value) {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const attribute = (html, name) => {
  const match = html.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? unescapeHtml(match[1]).trim() : "";
};

/** The page's ItemList: its count, and its deals' slugs in the order the page lists them. */
function itemList(html) {
  for (const match of html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)) {
    let parsed;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }
    const list = (parsed["@graph"] || [parsed]).find((node) => node && node["@type"] === "ItemList");
    if (!list) continue;
    const slugs = (list.itemListElement || []).flatMap((item) => {
      try {
        const segments = new URL(item.url).pathname.split("/");
        return segments[2] === "deals" && segments[3] ? [decodeURIComponent(segments[3])] : [];
      } catch {
        return [];
      }
    });
    return { count: Number(list.numberOfItems) || slugs.length, slugs };
  }
  return null;
}

/**
 * What the card for one baked guide page says, or null when the page is not a guide (no hero
 * attributes, or no deals in its list).
 * @param {string} html the baked page
 * @param {Map<string, { restaurant: string, title: string, category?: string }>} dealsBySlug
 */
export function cityCardData(html, dealsBySlug) {
  const place = attribute(html, "data-card-place");
  const heading = attribute(html, "data-card-heading");
  const list = itemList(html);
  if (!place || !heading || !list || !list.count) return null;
  const rows = list.slugs.map((slug) => dealsBySlug.get(slug)).filter(Boolean);
  // Restaurants counted the way the page counts them (restaurantCount in app/city-pages.ts).
  const restaurants = new Set(rows.map((row) => String(row.restaurant).toLowerCase())).size;
  const samples = [];
  const seen = new Set();
  for (const row of rows) {
    const key = String(row.restaurant).toLowerCase();
    if (seen.has(key) || !printable(row.title) || !printable(row.restaurant)) continue;
    seen.add(key);
    samples.push({ title: row.title, restaurant: row.restaurant });
    if (samples.length === 3) break;
  }
  return { place, heading, deals: list.count, restaurants, samples };
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function headingSize(heading) {
  if (heading.length <= 28) return 72;
  if (heading.length <= 44) return 60;
  return 52;
}

/** The element satori draws. */
export function cityCard({ place, heading, deals, restaurants, samples }) {
  const title = clip(heading, 64);
  // A heading that wraps to a second line leaves room for two deals, not three.
  const shown = samples.slice(0, title.length > 34 ? 2 : 3);
  const stats = restaurants ? `${plural(deals, "deal", "deals")} at ${plural(restaurants, "restaurant", "restaurants")}` : plural(deals, "deal", "deals");
  return box({ flexDirection: "column", justifyContent: "space-between", width: WIDTH, height: HEIGHT, padding: "52px 72px", background: BACKGROUND, color: INK, fontFamily: "Noto Sans" }, [
    box({ justifyContent: "space-between", alignItems: "center" }, [
      box({ alignItems: "baseline", fontSize: 44 }, [text({}, "Radar"), text({ color: CORAL }, ".")]),
      text({ fontSize: 24, letterSpacing: 4, color: BACKGROUND, background: CORAL, padding: "8px 20px", borderRadius: 999 }, "CITY GUIDE"),
    ]),
    box({ flexDirection: "column" }, [
      text({ fontSize: 26, letterSpacing: 3, color: MUTED }, clip(place, 40).toUpperCase()),
      text({ fontSize: headingSize(title), lineHeight: 1.08, marginTop: 10, color: INK }, title),
      text({ fontSize: 36, marginTop: 16, color: CORAL }, stats),
    ]),
    box({ flexDirection: "column" }, shown.map((sample, index) =>
      box({ alignItems: "baseline", fontSize: 28, marginTop: index ? 10 : 0, color: MUTED }, [
        text({ color: CORAL, marginRight: 14 }, "•"),
        text({ color: INK }, clip(sample.title, 34)),
        text({ marginLeft: 12 }, `at ${clip(sample.restaurant, 24)}`),
      ]),
    )),
    box({ justifyContent: "space-between", alignItems: "center", fontSize: 26, color: MUTED }, [
      text({}, "Days, hours and prices for every deal"),
      text({}, "radar.cheap"),
    ]),
  ]);
}

/** The card as PNG bytes. */
export async function renderCityImage(data) {
  const response = new ImageResponse(cityCard(data), { width: WIDTH, height: HEIGHT });
  return Buffer.from(await response.arrayBuffer());
}
