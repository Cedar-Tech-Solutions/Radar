import ChromeLink from "../../ChromeLink";
import { GUIDES_PATH, cityPath, shortDate, type CityDeal, type GuideCity, type Topic } from "../../city-pages";

// The server-rendered list every city guide page shares. Plain links and plain text, no client
// state: the point of these pages is that the deals are in the HTML (see app/city-pages.ts).

function checkedLine(deal: CityDeal): string {
  if (deal.verified) {
    const date = shortDate(deal.verifiedAt);
    return date ? `Checked ${date}` : "Checked";
  }
  const date = shortDate(deal.createdAt);
  return date ? `Listed ${date}` : "Listed";
}

/** "Ottawa, ON": the name a reader knows the city by, with its province or state when there is one. */
export const cityLabel = (city: Pick<GuideCity, "name" | "region">) => (city.region ? `${city.name}, ${city.region}` : city.name);

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const isDayTopic = (slug: string) => (WEEKDAYS as readonly string[]).includes(slug);

/** "wing deals" -> "Wing deals": a chip reads as a label, not the tail of a sentence. */
const chipLabel = (label: string) => `${label[0].toUpperCase()}${label.slice(1)}`;

/** Where a deal runs, in the fewest words: its street address, or how many of the city's branches run it. */
function placeLine(city: Pick<GuideCity, "name">, deal: CityDeal): string {
  return deal.locations > 1 ? `${deal.locations} ${city.name} locations` : deal.address;
}

/**
 * The guide's deals as cards: the restaurant and the offer up top, what it costs, then when and
 * where it runs, and the date it was checked at the foot. The whole card is the link (its ::after
 * covers it, site-chrome.css), so a thumb can land anywhere on it. Still plain server-rendered HTML:
 * the point of these pages is that every deal is in the document (see app/city-pages.ts).
 */
export function DealList({ city, deals, showCategory = false, id }: { city: Pick<GuideCity, "name">; deals: readonly CityDeal[]; showCategory?: boolean; id?: string }) {
  return (
    <ul className="city-deals" id={id}>
      {deals.map((deal) => {
        const place = placeLine(city, deal);
        return (
          <li key={deal.id} className="city-deal">
            <div className="city-deal-head">
              {showCategory && deal.category ? <span className="city-deal-tag">{deal.category}</span> : null}
              <ChromeLink href={`/en/deals/${encodeURIComponent(deal.slug || deal.id)}`} className="city-deal-link">
                <span className="city-deal-restaurant">{deal.restaurant}</span>
                <span className="city-deal-title">{deal.title}</span>
              </ChromeLink>
            </div>
            {deal.price ? <p className="city-deal-price">{deal.price}</p> : null}
            <dl className="city-deal-facts">
              {deal.schedule ? <div className="city-deal-when"><dt>When</dt><dd>{deal.schedule}</dd></div> : null}
              {place ? <div className="city-deal-where"><dt>Where</dt><dd>{place}</dd></div> : null}
            </dl>
            <span className="city-deal-checked">{checkedLine(deal)}</span>
          </li>
        );
      })}
    </ul>
  );
}

type TopicEntry = { topic: Topic; deals: readonly CityDeal[] };

/**
 * A guide's topic pages as two rows a reader can scan: the kinds of deal and food, then the days of
 * the week. Same addresses and the same link text as before (the topic's label), so nothing a search
 * engine has followed moves; only the layout does.
 */
export function BrowseLinks({ city, topics, current, heading }: { city: Pick<GuideCity, "slug" | "name">; topics: readonly TopicEntry[]; current?: string; heading: string }) {
  const kinds = topics.filter(({ topic }) => !isDayTopic(topic.slug));
  const days = topics.filter(({ topic }) => isDayTopic(topic.slug));
  if (!kinds.length && !days.length) return null;
  return (
    <nav className="city-browse" aria-label={heading}>
      <h2>{heading}</h2>
      {!!kinds.length && (
        <div className="city-browse-group">
          <h3>By food or drink</h3>
          <ul className="city-chips">
            {kinds.map(({ topic, deals }) => (
              <li key={topic.slug}>
                {topic.slug === current
                  ? <strong aria-current="page">{chipLabel(topic.label)} <span className="city-chip-count">{deals.length}</span></strong>
                  : <ChromeLink href={`/en${cityPath(city, topic.slug)}`}>{chipLabel(topic.label)} <span className="city-chip-count">{deals.length}</span></ChromeLink>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!days.length && (
        <div className="city-browse-group">
          <h3>By day</h3>
          <ul className="city-days">
            {days.map(({ topic, deals }) => {
              const name = `${topic.slug[0].toUpperCase()}${topic.slug.slice(1)}`;
              const body = <>
                <span className="city-day-name" aria-hidden="true">{name.slice(0, 3)}</span>
                <span className="sr-only">{chipLabel(topic.label)}</span>
                <span className="city-day-count" aria-hidden="true">{deals.length} deals</span>
                <span className="sr-only"> ({deals.length})</span>
              </>;
              return (
                <li key={topic.slug}>
                  {topic.slug === current
                    ? <strong aria-current="page">{body}</strong>
                    : <ChromeLink href={`/en${cityPath(city, topic.slug)}`}>{body}</ChromeLink>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </nav>
  );
}

export function TopicLinks({ city, topics, current }: { city: Pick<GuideCity, "slug">; topics: readonly TopicEntry[]; current?: string }) {
  return (
    <ul className="city-topics">
      {topics.map(({ topic, deals }) => (
        <li key={topic.slug}>
          {topic.slug === current
            ? <strong aria-current="page">{topic.label} ({deals.length})</strong>
            : <ChromeLink href={`/en${cityPath(city, topic.slug)}`}>{topic.label} ({deals.length})</ChromeLink>}
        </li>
      ))}
    </ul>
  );
}

/** Other guides as chips: a city page's nearby guides (app/city-groups.ts relatedGuides), or a topic page's. */
export function CityLinks({ cities, current }: { cities: readonly GuideCity[]; current?: string }) {
  const others = cities.filter((city) => city.slug !== current);
  if (!others.length) return null;
  return (
    <ul className="city-topics">
      {others.map((city) => (
        <li key={city.slug}><ChromeLink href={`/en${cityPath(city)}`}>{cityLabel(city)} ({city.deals})</ChromeLink></li>
      ))}
    </ul>
  );
}

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** schema.org breadcrumb and ItemList of the page's deals, escaped for a <script> the way the home page's FAQ is. */
export function itemListJson(origin: string, city: GuideCity, name: string, deals: readonly CityDeal[], topic?: string): string {
  const hub = `${origin}/en${cityPath(city)}`;
  return json({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Radar", item: `${origin}/en` },
          { "@type": "ListItem", position: 2, name: "City guides", item: `${origin}/en${GUIDES_PATH}` },
          { "@type": "ListItem", position: 3, name: `${city.name} deals`, item: hub },
          ...(topic ? [{ "@type": "ListItem", position: 4, name, item: `${origin}/en${cityPath(city, topic)}` }] : []),
        ],
      },
      {
        "@type": "ItemList",
        name,
        numberOfItems: deals.length,
        itemListElement: deals.map((deal, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: `${origin}/en/deals/${encodeURIComponent(deal.slug || deal.id)}`,
          name: `${deal.title} at ${deal.restaurant}`,
        })),
      },
    ],
  });
}

/** The index's breadcrumb and its list of guides. */
export function guidesIndexJson(origin: string, cities: readonly GuideCity[]): string {
  return json({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Radar", item: `${origin}/en` },
          { "@type": "ListItem", position: 2, name: "City guides", item: `${origin}/en${GUIDES_PATH}` },
        ],
      },
      {
        "@type": "ItemList",
        name: "Radar city guides",
        numberOfItems: cities.length,
        itemListElement: cities.map((city, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: `${origin}/en${cityPath(city)}`,
          name: `${cityLabel(city)} happy hours and food deals`,
        })),
      },
    ],
  });
}
