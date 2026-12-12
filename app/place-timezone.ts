// The time zone a restaurant keeps, from where it is.
//
// Every "is this deal on now" answer is read against the clock at the restaurant (availability in
// app/search.ts takes restaurant_locations.timezone), so that column has to be right, and it has to
// be right even when the geocoder was unreachable the day the row was written. The admin used to
// store America/Toronto for a branch it could not geocode, whatever its ZIP said: a Phoenix happy
// hour then opened two or three hours early for everyone. A postal or ZIP code names its state or
// province on its own (app/zip-regions.ts), and for the handful of states and provinces a zone line
// runs through, its first three characters say which side it is on.
//
// Pure, with no Worker bindings: the admin route, the tests and drizzle/0184's check share it.

import { regionCode, regionTimezone, regionTimezones } from "./geocode";
import { provinceForPostal, regionForZip } from "./zip-regions";

/**
 * A code as the tables below are keyed: no spaces or dashes, upper case. Its first three characters
 * alone - all a branch row is sure to hold (restaurant_locations.postal_prefix) - are filled out to
 * a whole code, since the three are what the answer turns on.
 */
function normalized(postal: string | null | undefined): string {
  const code = String(postal ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{3}$/.test(code)) return `${code}00`;
  if (/^[A-Z]\d[A-Z]$/.test(code)) return `${code}0A0`;
  return code;
}

// The three-digit ZIP prefixes on the far side of a state's zone line from most of the state. USPS
// prefixes follow sorting centres, not counties, so a prefix that straddles the line goes with
// where most of its people are. Keep in step with drizzle/0184 (tests/place-timezone.test.mjs).
const ZIP_PREFIX_ZONES: Record<string, string> = {
  // Florida's panhandle west of the Apalachicola: Panama City and Pensacola.
  "324": "America/Chicago", "325": "America/Chicago",
  // East Tennessee: Chattanooga, Johnson City, Knoxville.
  "373": "America/New_York", "374": "America/New_York", "376": "America/New_York", "377": "America/New_York", "378": "America/New_York", "379": "America/New_York",
  // Western Kentucky: Paducah, Bowling Green, Owensboro, Henderson.
  "420": "America/Chicago", "421": "America/Chicago", "422": "America/Chicago", "423": "America/Chicago", "424": "America/Chicago",
  // Indiana's Chicago corner and Evansville's.
  "463": "America/Chicago", "464": "America/Chicago", "476": "America/Chicago", "477": "America/Chicago",
  // The western Dakotas and the Nebraska panhandle.
  "577": "America/Denver", "586": "America/Denver", "693": "America/Denver",
  // El Paso.
  "798": "America/Denver", "799": "America/Denver", "885": "America/Denver",
  // The Idaho panhandle keeps Pacific time; Oregon's Malheur County keeps Boise's.
  "835": "America/Los_Angeles", "838": "America/Los_Angeles", "979": "America/Boise",
};

// The same for Canada's forward sortation areas.
const FSA_ZONES: Record<string, string> = {
  // North-western Ontario keeps Manitoba's time.
  P0V: "America/Winnipeg", P0X: "America/Winnipeg", P8N: "America/Winnipeg", P8T: "America/Winnipeg", P9A: "America/Winnipeg", P9N: "America/Winnipeg",
  // The East Kootenays keep Alberta's; the Peace River country standard time all year.
  V0B: "America/Edmonton", V1A: "America/Edmonton", V1C: "America/Edmonton",
  V0C: "America/Dawson_Creek", V1G: "America/Dawson_Creek", V1J: "America/Dawson_Creek",
  // Lloydminster keeps Alberta's time on both sides of the line.
  S9V: "America/Edmonton",
  // The Magdalen Islands, and Labrador.
  G4T: "America/Halifax", A0P: "America/Goose_Bay", A0R: "America/Goose_Bay", A2V: "America/Goose_Bay",
};

/** The state or province a postal or ZIP code is in, or null when the code is neither. */
export function regionForPostal(postal: string | null | undefined): string | null {
  const code = normalized(postal);
  return regionForZip(code) || provinceForPostal(code);
}

/** The zone a postal or ZIP code is in, from the code alone, or null when it names no place. */
export function timezoneForPostal(postal: string | null | undefined): string | null {
  const code = normalized(postal);
  const region = regionForPostal(code);
  if (!region) return null;
  return (/^\d/.test(code) ? ZIP_PREFIX_ZONES[code.slice(0, 3)] : FSA_ZONES[code.slice(0, 3)]) || regionTimezones[region] || null;
}

export interface PlaceForTimezone {
  postal?: string | null;
  region?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

/**
 * The zone at a restaurant, or null when nothing about it says where it is.
 *
 * Its coordinates decide when its state or province is known too, since the zone line is drawn on
 * the map (regionTimezone). Without them its postal or ZIP code decides, and failing that the one
 * zone its state or province mostly keeps. A caller with nothing at all gets null and says what it
 * assumed, instead of this quietly answering Toronto.
 */
export function timezoneForPlace(place: PlaceForTimezone): string | null {
  const region = regionCode(place.region) || regionForPostal(place.postal) || "";
  const known = Object.hasOwn(regionTimezones, region);
  if (known && place.latitude != null && place.longitude != null && Number.isFinite(Number(place.latitude)) && Number.isFinite(Number(place.longitude))) {
    return regionTimezone(region, Number(place.latitude), Number(place.longitude)) || null;
  }
  return timezoneForPostal(place.postal) || (known ? regionTimezones[region] : null);
}
