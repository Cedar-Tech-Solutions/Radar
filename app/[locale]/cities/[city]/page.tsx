import type { Metadata } from "next";
import { cache } from "react";
import { env } from "cloudflare:workers";
import { notFound, permanentRedirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { englishOnlyAlternates } from "../../../alternates";
import { GUIDES_PATH, cachedCityDeals, cachedGuideCities, cityCardPath, cityFallback, cityHomeQuery, cityPath, lastChecked, publishedTopics, restaurantCount } from "../../../city-pages";
import { relatedGuides } from "../../../city-groups";
import ChromeLink from "../../../ChromeLink";
import PublicPage from "../../../PublicPage";
import { getSiteOrigin, pageMetadata } from "../../../siteMetadata";
import { dealPageTitle } from "../../../deal-meta";
import { BrowseLinks, CityLinks, DealList, cityLabel, itemListJson } from "../CityGuide";
import ShareGuide from "../ShareGuide";
import PageHeader from "../../../templates/PageHeader";

export const dynamic = "force-dynamic";

/** How many other guides a city page points to: its province or state first, then the deepest in its country. */
const RELATED_GUIDES = 12;

const load = cache(async (slug: string) => {
  const cities = await cachedGuideCities(env.DB);
  const city = cities.find((candidate) => candidate.slug === slug);
  return city ? { city, cities, deals: await cachedCityDeals(env.DB, city) } : null;
});

// English only in every locale, the convention the legal pages follow: the deal text is English, so
// a French page of it would be a translation of the frame around English. /fr/cities/... and
// /es/cities/... answer with a redirect to the one address that is indexed.
export async function generateMetadata({ params }: { params: Promise<{ city: string }> }): Promise<Metadata> {
  const found = await load((await params).city);
  if (!found?.deals.length) return {};
  const { city, deals } = found;
  const date = lastChecked(deals);
  return pageMetadata({
    title: dealPageTitle(`${cityLabel(city)} happy hours and food deals`),
    description: `${deals.length} happy hours and daily food deals at ${restaurantCount(deals)} ${cityLabel(city)} restaurants, with the days, hours and prices each one runs.${date ? ` Last checked ${date}.` : ""}`,
    alternates: englishOnlyAlternates(cityPath(city)),
    image: cityCardPath(city),
    imageAlt: `${cityLabel(city)} happy hours and food deals on Radar`,
  });
}

export default async function CityGuidePage({ params }: { params: Promise<{ locale: string; city: string }> }) {
  const { locale, city: slug } = await params;
  if (locale !== "en") permanentRedirect(`/en${GUIDES_PATH}/${encodeURIComponent(slug)}`);
  setRequestLocale(locale);
  const found = await load(slug);
  if (!found?.deals.length) {
    // A city that was a guide and has dropped under the minimum: its index, not a dead end.
    const fallback = await cityFallback(env.DB, slug);
    if (fallback) permanentRedirect(`/en${fallback}`);
    notFound();
  }
  const { city, cities, deals } = found;
  const topics = publishedTopics(deals);
  const origin = (await getSiteOrigin()).origin;
  const happyHours = deals.filter((deal) => deal.category === "Happy hour");
  const foodDeals = deals.filter((deal) => deal.category !== "Happy hour");
  const date = lastChecked(deals);
  const related = relatedGuides(cities, city, RELATED_GUIDES);
  const restaurants = restaurantCount(deals);
  return (
    <PublicPage className="legal city-page city-guide">
      <article lang="en">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: itemListJson(origin, city, `${city.name} deals`, deals) }} />
        <PageHeader
          className="city-hero"
          data-card-place={cityLabel(city)}
          data-card-heading={`${city.name} happy hours and food deals`}
          kicker={cityLabel(city).toUpperCase()}
          title={<>{city.name} happy hours and food deals</>}
          lead={<>
            {deals.length} deals at {restaurants} {city.name} restaurants: {happyHours.length} happy hours and{" "}
            {foodDeals.length} food deals, each with the days and hours it runs.
          </>}
        >
          <ul className="city-stats" aria-label={`${city.name} at a glance`}>
            <li><b>{deals.length}</b> deals</li>
            <li><b>{restaurants}</b> restaurants</li>
            <li><b>{happyHours.length}</b> happy hours</li>
            {date ? <li>Last checked <b>{date}</b></li> : null}
          </ul>
          <div className="city-hero-actions">
            <ChromeLink href={`/en${cityHomeQuery(city).slice(1)}`} className="city-cta">See what&rsquo;s on right now</ChromeLink>
            <a href="#all-deals" className="city-cta-secondary">Browse all {deals.length} deals</a>
            <ShareGuide title={`${city.name} happy hours and food deals`} path={`/en${cityPath(city)}`} />
          </div>
        </PageHeader>

        {!!topics.length && <BrowseLinks city={city} topics={topics} heading={`Browse ${city.name} deals`} />}

        <div id="all-deals" className="city-all-deals">
        {!!happyHours.length && <section className="city-section" aria-labelledby="happy-hours">
          <h2 id="happy-hours">Happy hours <span className="city-section-count">{happyHours.length}</span></h2>
          <DealList city={city} deals={happyHours} />
        </section>}

        {!!foodDeals.length && <section className="city-section" aria-labelledby="food-deals">
          <h2 id="food-deals">Food deals <span className="city-section-count">{foodDeals.length}</span></h2>
          <DealList city={city} deals={foodDeals} />
        </section>}
        </div>

        <aside className="city-note">
          <h2>How Radar checks deals</h2>
          <p>
            Every listing on Radar is read off the restaurant&rsquo;s own page and carries the date it was checked,
            or the date it was listed when nobody has checked it yet. Prices and hours change without notice, so
            confirm with the restaurant before you go. Want to see only what is running right now?{" "}
            <ChromeLink href={`/en${cityHomeQuery(city).slice(1)}`}>Open {city.name} on the map</ChromeLink>.
          </p>
        </aside>

        {related.length > 0 && <section className="city-section city-related">
          <h2>Nearby city guides</h2>
          <CityLinks cities={related} />
          <p>
            <ChromeLink href="/en/cities">All {cities.length} city guides</ChromeLink>, by province and state.
          </p>
        </section>}
      </article>
    </PublicPage>
  );
}
