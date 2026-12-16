import type { Metadata } from "next";
import { env } from "cloudflare:workers";
import { ArrowRight, Compass, Smartphone, Sparkles, Store, Megaphone, MapPin } from "lucide-react";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { localizedAlternates } from "../../alternates";
import { appStoreListingUrl } from "../../app-release";
import { GUIDES_PATH, cachedGuideCities, cityPath, type GuideCity } from "../../city-pages";
import ChromeLink from "../../ChromeLink";
import PublicPage from "../../PublicPage";
import { pageMetadata } from "../../siteMetadata";

// The link-in-bio page: the one address on Radar's TikTok, Instagram and other profiles.
//
// A profile allows one link, and a visitor who taps it from a video wants the deals, not a home page
// that asks where they are first. So the page leads with "what's on near me now", then the launch
// cities' guides, then everything else Radar offers, each one tap away.
//
// Per-platform counting needs nothing here: the bio link is a tagged link made in Admin →
// Campaigns (?utm_source=tiktok...), recorded on arrival by app/CreatorLink.tsx like every other
// campaign visit, and a creator's ?c= link works on this page as on any other. The Worker serves
// the baked page whatever that query string says (SERVER_READ_PARAMS in worker/index.ts).
//
// Baked at deploy (STATIC_PAGES in scripts/prerender-deals.mjs), so its one D1 read, the guide list,
// is made once a day rather than per visit.

/** The cities Radar markets first (Moe, 2026-10-21), in this order, when each still has a guide. */
const LAUNCH_CITIES: readonly string[] = ["ottawa-on", "toronto-on"];

/** How many more guides follow the launch cities, by deals. */
const MORE_CITIES = 4;

/** The launch cities that are guides, then the deepest other guides, at most LAUNCH + MORE in all. */
function featuredCities(cities: readonly GuideCity[]): GuideCity[] {
  const launch = LAUNCH_CITIES.flatMap((slug) => cities.filter((city) => city.slug === slug));
  const rest = cities
    .filter((city) => !LAUNCH_CITIES.includes(city.slug))
    .sort((a, b) => b.deals - a.deals || a.name.localeCompare(b.name))
    .slice(0, MORE_CITIES);
  return [...launch, ...rest];
}

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "links" });
  const meta = await getTranslations({ locale, namespace: "metadata" });
  return {
    ...pageMetadata({ title: t("pageTitle"), description: t("pageDescription"), alternates: localizedAlternates(locale, "/links"), imageAlt: meta("ogImageAlt") }),
    // A page of links to other pages: worth following, not worth a place in search results.
    robots: { index: false, follow: true },
  };
}

export default async function LinksPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("links");
  // A guide list that cannot be read leaves the page with its other links rather than an error: it
  // is the one address on every profile.
  let cities: GuideCity[] = [];
  let guideCount = 0;
  try {
    const all = await cachedGuideCities(env.DB);
    guideCount = all.length;
    cities = featuredCities(all);
  } catch (cause) {
    console.error("links: the city guide list could not be read", cause);
  }
  let appStore: string | null = null;
  try { appStore = await appStoreListingUrl(); } catch { appStore = null; }

  return (
    <PublicPage className="legal links-page">
      <article>
        <header className="links-hero">
          <span className="kicker">{t("kicker")}</span>
          <h1>{t("heading")}</h1>
          <p className="links-intro">{t("intro")}</p>
        </header>

        <ChromeLink href={`/${locale}`} className="links-primary">
          <Compass aria-hidden="true" size={22} />
          <span>{t("nowCta")}</span>
          <ArrowRight aria-hidden="true" size={20} />
        </ChromeLink>

        {cities.length ? (
          <section className="links-section" aria-labelledby="links-cities">
            <h2 id="links-cities">{t("citiesHeading")}</h2>
            <ul className="links-list">
              {cities.map((city) => (
                <li key={city.slug}>
                  {/* The guides are English only (app/city-pages.ts), whatever this page's locale. */}
                  <ChromeLink href={`/en${cityPath(city)}`} className="links-item">
                    <MapPin aria-hidden="true" size={18} />
                    <span className="links-item-text">
                      <b>{city.region ? `${city.name}, ${city.region}` : city.name}</b>
                      <small>{t("cityCount", { deals: city.deals, restaurants: city.restaurants })}</small>
                    </span>
                    <ArrowRight aria-hidden="true" size={18} />
                  </ChromeLink>
                </li>
              ))}
              {guideCount > cities.length ? (
                <li>
                  <ChromeLink href={`/en${GUIDES_PATH}`} className="links-item links-item-quiet">
                    <span className="links-item-text"><b>{t("allCities", { count: guideCount })}</b></span>
                    <ArrowRight aria-hidden="true" size={18} />
                  </ChromeLink>
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}

        <section className="links-section" aria-labelledby="links-more">
          <h2 id="links-more">{t("moreHeading")}</h2>
          <ul className="links-list">
            {appStore ? (
              <li>
                <a href={appStore} className="links-item" rel="noopener">
                  <Smartphone aria-hidden="true" size={18} />
                  <span className="links-item-text"><b>{t("app")}</b></span>
                  <ArrowRight aria-hidden="true" size={18} />
                </a>
              </li>
            ) : null}
            <li>
              <ChromeLink href={`/${locale}/pro`} className="links-item">
                <Sparkles aria-hidden="true" size={18} />
                <span className="links-item-text"><b>{t("pro")}</b><small>{t("proDetail")}</small></span>
                <ArrowRight aria-hidden="true" size={18} />
              </ChromeLink>
            </li>
            <li>
              <ChromeLink href={`/${locale}/for-restaurants`} className="links-item">
                <Store aria-hidden="true" size={18} />
                <span className="links-item-text"><b>{t("restaurants")}</b><small>{t("restaurantsDetail")}</small></span>
                <ArrowRight aria-hidden="true" size={18} />
              </ChromeLink>
            </li>
            <li>
              <ChromeLink href={`/${locale}/for-creators`} className="links-item">
                <Megaphone aria-hidden="true" size={18} />
                <span className="links-item-text"><b>{t("creators")}</b><small>{t("creatorsDetail")}</small></span>
                <ArrowRight aria-hidden="true" size={18} />
              </ChromeLink>
            </li>
          </ul>
        </section>
      </article>
    </PublicPage>
  );
}
