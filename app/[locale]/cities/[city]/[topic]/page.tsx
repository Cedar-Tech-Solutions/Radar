import type { Metadata } from "next";
import { cache } from "react";
import { env } from "cloudflare:workers";
import { notFound, permanentRedirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { englishOnlyAlternates } from "../../../../alternates";
import { GUIDES_PATH, cachedCityDeals, cachedGuideCities, cityCardPath, cityFallback, cityHomeQuery, cityPath, lastChecked, publishedTopics, restaurantCount } from "../../../../city-pages";
import ChromeLink from "../../../../ChromeLink";
import PublicPage from "../../../../PublicPage";
import { getSiteOrigin, pageMetadata } from "../../../../siteMetadata";
import { dealPageTitle } from "../../../../deal-meta";
import { BrowseLinks, DealList, cityLabel, itemListJson } from "../../CityGuide";
import ShareGuide from "../../ShareGuide";
import PageHeader from "../../../../templates/PageHeader";

export const dynamic = "force-dynamic";

/** The topic's deals, or null when the slugs name no guide, no topic, or one with too little in it to be a page. */
const resolve = cache(async (citySlug: string, topicSlug: string) => {
  const city = (await cachedGuideCities(env.DB)).find((candidate) => candidate.slug === citySlug);
  if (!city) return null;
  const published = publishedTopics(await cachedCityDeals(env.DB, city));
  const entry = published.find(({ topic }) => topic.slug === topicSlug);
  return entry ? { ...entry, city, published } : null;
});

export async function generateMetadata({ params }: { params: Promise<{ city: string; topic: string }> }): Promise<Metadata> {
  const { city: citySlug, topic: slug } = await params;
  const found = await resolve(citySlug, slug);
  if (!found) return {};
  const { city, topic, deals } = found;
  const date = lastChecked(deals);
  return pageMetadata({
    title: dealPageTitle(`${cityLabel(city)} ${topic.label}: ${deals.length} listed`),
    description: `${deals.length} ${topic.label} at ${restaurantCount(deals)} ${cityLabel(city)} restaurants, with the days, hours and prices each one runs.${date ? ` Last checked ${date}.` : ""}`,
    alternates: englishOnlyAlternates(cityPath(city, slug)),
    image: cityCardPath(city, slug),
    imageAlt: `${cityLabel(city)} ${topic.label} on Radar`,
  });
}

export default async function CityTopicPage({ params }: { params: Promise<{ locale: string; city: string; topic: string }> }) {
  const { locale, city: citySlug, topic: slug } = await params;
  if (locale !== "en") permanentRedirect(`/en${GUIDES_PATH}/${encodeURIComponent(citySlug)}/${encodeURIComponent(slug)}`);
  setRequestLocale(locale);
  const found = await resolve(citySlug, slug);
  if (!found) {
    // A topic that has dropped under the minimum: its city's guide, or the index when the city has too.
    const fallback = await cityFallback(env.DB, citySlug, slug);
    if (fallback) permanentRedirect(`/en${fallback}`);
    notFound();
  }
  const { city, topic, deals, published } = found;
  const origin = (await getSiteOrigin()).origin;
  const date = lastChecked(deals);
  const restaurants = restaurantCount(deals);
  // A weekday page mixes happy hours and food deals, so its cards say which each one is.
  const mixed = new Set(deals.map((deal) => deal.category)).size > 1;
  return (
    <PublicPage className="legal city-page city-guide">
      <article lang="en">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: itemListJson(origin, city, `${city.name} ${topic.label}`, deals, slug) }} />
        <PageHeader
          className="city-hero"
          data-card-place={cityLabel(city)}
          data-card-heading={`${city.name} ${topic.label}`}
          crumbs={<nav className="city-crumbs" aria-label="Breadcrumb">
            <ChromeLink href={`/en${cityPath(city)}`}>{cityLabel(city)} guide</ChromeLink>
          </nav>}
          title={<>{city.name} {topic.label}</>}
          lead={<>
            {deals.length} {topic.label} at {restaurants} {city.name} restaurants, each with the days and hours it runs.
          </>}
        >
          <ul className="city-stats" aria-label={`${city.name} ${topic.label} at a glance`}>
            <li><b>{deals.length}</b> deals</li>
            <li><b>{restaurants}</b> restaurants</li>
            {date ? <li>Last checked <b>{date}</b></li> : null}
          </ul>
          <div className="city-hero-actions">
            <ChromeLink href={`/en${cityHomeQuery(city).slice(1)}`} className="city-cta">See what&rsquo;s on right now</ChromeLink>
            <ChromeLink href={`/en${cityPath(city)}`} className="city-cta-secondary">All {city.name} deals</ChromeLink>
            <ShareGuide title={`${city.name} ${topic.label}`} path={`/en${cityPath(city, slug)}`} />
          </div>
        </PageHeader>

        <section className="city-section" aria-label={`${city.name} ${topic.label}`}>
          <DealList city={city} deals={deals} showCategory={mixed} />
        </section>

        <BrowseLinks city={city} topics={published} current={slug} heading={`More ${city.name} deals`} />

        <aside className="city-note">
          <h2>How Radar checks deals</h2>
          <p>
            Each one shows the days it runs and the date Radar last checked it against the restaurant&rsquo;s own
            page. Confirm with the restaurant before you go. This is part of the{" "}
            <ChromeLink href={`/en${cityPath(city)}`}>{city.name} guide</ChromeLink>, or{" "}
            <ChromeLink href={`/en${cityHomeQuery(city).slice(1)}`}>open {city.name} on the map</ChromeLink> to see what is on right now.
          </p>
        </aside>
      </article>
    </PublicPage>
  );
}
