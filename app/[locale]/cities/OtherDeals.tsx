import ChromeLink from "../../ChromeLink";
import { groupUnguided } from "../../city-groups";
import type { UnguidedDeal } from "../../city-pages";

// The deals no city guide lists (unguidedDeals in app/city-pages.ts), on the guides index: the
// smaller places, by country and then province or state, and the chains' nationwide offers. Plain
// links in the server HTML, each region a <details> so a page of over a hundred guides does not
// become a page of several hundred deals for the reader scanning it; a crawler follows them either way.

function DealLinks({ deals, withCity }: { deals: readonly UnguidedDeal[]; withCity: boolean }) {
  return (
    <ul className="other-deals-list">
      {deals.map((deal) => (
        <li key={deal.id}>
          <ChromeLink href={`/en/deals/${encodeURIComponent(deal.slug || deal.id)}`}>
            <b>{deal.restaurant}</b> {deal.title}
          </ChromeLink>
          {withCity && deal.city ? <span className="other-deals-city"> · {deal.city}</span> : null}
        </li>
      ))}
    </ul>
  );
}

export default function OtherDeals({ deals }: { deals: readonly UnguidedDeal[] }) {
  if (!deals.length) return null;
  const { countries, nationwide } = groupUnguided(deals);
  return (
    <section className="other-deals" aria-labelledby="other-deals-heading">
      <h2 id="other-deals-heading">More deals outside the city guides</h2>
      <p>
        A city gets its own guide once enough of its restaurants are on Radar. Until then its deals are listed
        here, with the chains&rsquo; offers that run across the country.
      </p>
      {countries.map((country) => (
        <div key={country.key} className="other-deals-country">
          <h3>{country.name}</h3>
          {country.regions.map((region) => (
            <details key={region.key}>
              <summary>{region.name} ({region.deals.length})</summary>
              <DealLinks deals={region.deals} withCity />
            </details>
          ))}
        </div>
      ))}
      {nationwide.length ? (
        <div className="other-deals-country">
          <h3>Chains and nationwide offers</h3>
          <details>
            <summary>All nationwide offers ({nationwide.length})</summary>
            <DealLinks deals={nationwide} withCity={false} />
          </details>
        </div>
      ) : null}
    </section>
  );
}
