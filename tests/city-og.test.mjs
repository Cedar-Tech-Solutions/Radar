// The city guide share card (scripts/city-og.mjs): what it reads from a baked guide page, and that
// what it draws is a PNG of the right size whatever the page says.
import assert from "node:assert/strict";
import test from "node:test";

const { cityCardData, cityCard, renderCityImage, unescapeHtml } = await import("../scripts/city-og.mjs");
const { WIDTH, HEIGHT } = await import("../scripts/deal-og.mjs");

const itemList = (slugs, count = slugs.length) => `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "BreadcrumbList", itemListElement: [] },
    {
      "@type": "ItemList",
      name: "Ottawa deals",
      numberOfItems: count,
      itemListElement: slugs.map((slug, index) => ({ "@type": "ListItem", position: index + 1, url: `https://radar.cheap/en/deals/${encodeURIComponent(slug)}`, name: slug })),
    },
  ],
})}</script>`;

const page = (slugs, { place = "Ottawa, ON", heading = "Ottawa happy hours and food deals" } = {}) =>
  `<html><body><article>${itemList(slugs)}<header class="city-hero" data-card-place="${place}" data-card-heading="${heading}"><h1>x</h1></header></article></body></html>`;

const DEALS = new Map([
  ["a-wings", { restaurant: "Corner Pub", title: "50¢ wings", category: "Food deal" }],
  ["a-pints", { restaurant: "corner pub", title: "$5 pints", category: "Happy hour" }],
  ["b-tacos", { restaurant: "Taco Spot", title: "$2 tacos Tuesdays", category: "Food deal" }],
  ["c-hh", { restaurant: "Elgin Beer Project", title: "Happy hour", category: "Happy hour" }],
  ["d-hh", { restaurant: "Fifth Place", title: "Oysters $1", category: "Happy hour" }],
]);

test("React's escaped attribute values are read back as written", () => {
  assert.equal(unescapeHtml("Fish &amp; Chips &quot;Co&quot; &#x27;s &#39;t &lt;3"), "Fish & Chips \"Co\" 's 't <3");
  assert.equal(unescapeHtml("&unknown; stays"), "&unknown; stays");
});

test("a guide page gives its place, heading, counts and up to three deals from different restaurants, in page order", () => {
  const data = cityCardData(page(["a-wings", "a-pints", "b-tacos", "c-hh", "d-hh"], { place: "Fish &amp; Co, ON" }), DEALS);
  assert.equal(data.place, "Fish & Co, ON");
  assert.equal(data.heading, "Ottawa happy hours and food deals");
  assert.equal(data.deals, 5);
  assert.equal(data.restaurants, 4, "restaurants counted case-insensitively, as the page counts them");
  assert.deepEqual(data.samples.map((sample) => sample.restaurant), ["Corner Pub", "Taco Spot", "Elgin Beer Project"]);
});

test("the page's own count stands even where a deal has no row to describe it", () => {
  const data = cityCardData(page(["a-wings", "gone"]), DEALS);
  assert.equal(data.deals, 2);
  assert.equal(data.restaurants, 1);
  assert.equal(data.samples.length, 1);
});

test("a page that is not a guide gives no card", () => {
  assert.equal(cityCardData("<html><body>nothing</body></html>", DEALS), null);
  assert.equal(cityCardData(page([]), DEALS), null, "no deals");
  assert.equal(cityCardData(itemList(["a-wings"]), DEALS), null, "no hero attributes");
  assert.equal(cityCardData(`${page(["a-wings"]).replace(/<script[^]*?<\/script>/, '<script type="application/ld+json">{not json</script>')}`, DEALS), null, "a broken list");
});

test("a long heading leaves room for two deals, a short one for three", () => {
  const samples = [...DEALS.values()].map(({ restaurant, title }) => ({ restaurant, title }));
  const rows = (card) => card.props.children[2].props.children.length;
  assert.equal(rows(cityCard({ place: "Ottawa, ON", heading: "Ottawa happy hours", deals: 5, restaurants: 4, samples })), 3);
  assert.equal(rows(cityCard({ place: "Ottawa, ON", heading: "Ottawa happy hours and food deals", deals: 5, restaurants: 4, samples })), 3);
  assert.equal(rows(cityCard({ place: "Saint-Jean-sur-Richelieu, QC", heading: "Saint-Jean-sur-Richelieu happy hours and food deals", deals: 5, restaurants: 4, samples })), 2);
});

test("a card is a 1200 x 630 PNG, whatever the guide says", async () => {
  for (const data of [
    { place: "Ottawa, ON", heading: "Ottawa happy hours and food deals", deals: 148, restaurants: 91, samples: [...DEALS.values()] },
    { place: "Saint-Jean-sur-Richelieu, QC", heading: `Saint-Jean-sur-Richelieu ${"deals on Wednesdays ".repeat(4)}`, deals: 1, restaurants: 1, samples: [{ title: "x".repeat(200), restaurant: "🍕🍕" }] },
    { place: "Austin, TX", heading: "Austin taco deals", deals: 7, restaurants: 0, samples: [] },
  ]) {
    const png = await renderCityImage(data);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
    assert.equal(png.readUInt32BE(16), WIDTH);
    assert.equal(png.readUInt32BE(20), HEIGHT);
    assert.ok(png.length > 5_000 && png.length < 400_000, `${png.length} bytes`);
  }
});
