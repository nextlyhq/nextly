/**
 * The approximate place a sign-in request came from, as the sign-in pages
 * show it: a city and country, or a country, or nothing.
 *
 * Read only from the location headers a hosting platform adds (Vercel's
 * `x-vercel-ip-city` and `x-vercel-ip-country`, Cloudflare's `cf-ipcity` and
 * `cf-ipcountry`), and only when the site trusts its proxy: without one in
 * front, those headers are whatever the client sent, and a request could
 * dress itself in the person's own city. Never the client's address, which
 * is not approximate, and which the page would show to whoever opens it.
 *
 * @module auth/cli-sign-in/place
 */

/** Country codes that name no place: unknown, and Tor. */
const NO_PLACE_COUNTRIES = new Set(["XX", "T1"]);

/** The longest city name kept; anything longer is not a city. */
const LONGEST_CITY = 80;

/** The platforms' header pairs, in the order they are read. */
const PLATFORM_HEADERS = [
  { city: "x-vercel-ip-city", country: "x-vercel-ip-country" },
  { city: "cf-ipcity", country: "cf-ipcountry" },
] as const;

/** A two-letter country code naming a place, or null. */
function countryOf(value: string | null): string | null {
  if (value === null || !/^[A-Z]{2}$/.test(value)) return null;
  return NO_PLACE_COUNTRIES.has(value) ? null : value;
}

/**
 * A city as the platform sent it, percent-decoded, or null when it is not
 * plain text of a city's length.
 */
function cityOf(value: string | null): string | null {
  if (value === null) return null;
  let city: string;
  try {
    city = decodeURIComponent(value).trim();
  } catch {
    return null;
  }
  if (city === "" || city.length > LONGEST_CITY) return null;
  // No control characters: the page shows the city in a sentence, where a
  // line break could pass for words of the page's own.
  for (const character of city) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return null;
  }
  return city;
}

/** Where the request came from, roughly, or null when that is unknown. */
export function approximatePlace(
  request: Request,
  options: { trustProxy: boolean }
): string | null {
  if (!options.trustProxy) return null;
  for (const names of PLATFORM_HEADERS) {
    const country = countryOf(request.headers.get(names.country));
    if (country === null) continue;
    const city = cityOf(request.headers.get(names.city));
    return city === null ? country : `${city}, ${country}`;
  }
  return null;
}
