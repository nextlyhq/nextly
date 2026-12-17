/**
 * The approximate place a sign-in request came from, as the sign-in pages
 * show it: a city and country, or a country, or nothing.
 *
 * Read only from the location headers of the host the site really runs
 * behind, which that host sets on every request whatever the client sent:
 *
 * - Vercel's `x-vercel-ip-city` and `x-vercel-ip-country`, only while the
 *   process runs on Vercel (its own `VERCEL=1`);
 * - Cloudflare's `cf-ipcity` and `cf-ipcountry`, only where the site
 *   declares that it is behind Cloudflare (`security.behindCloudflare`).
 *
 * Anywhere else those headers are whatever the client sent, and a request
 * could dress itself in the person's own city, so the place is unknown.
 * Never the client's address, which is not approximate, and which the page
 * would show to whoever opens it.
 *
 * @module auth/cli-sign-in/place
 */
import { plainText } from "./plain-text";

/** Which hosts' location headers are the host's own, not the client's. */
export interface PlaceSources {
  /** The process runs on Vercel, whose edge sets its location headers. */
  vercel: boolean;
  /** The site declares Cloudflare in front of it, which sets its own. */
  cloudflare: boolean;
}

/** Country codes that name no place: unknown, and Tor. */
const NO_PLACE_COUNTRIES = new Set(["XX", "T1"]);

/** The longest city name kept; anything longer is not a city. */
const LONGEST_CITY = 80;

/** Each host's header pair, in the order they are read. */
const PLATFORM_HEADERS = [
  {
    source: "vercel",
    city: "x-vercel-ip-city",
    country: "x-vercel-ip-country",
  },
  { source: "cloudflare", city: "cf-ipcity", country: "cf-ipcountry" },
] as const;

/**
 * The hosts whose location headers a site may read: Vercel from the
 * process's own environment, Cloudflare from `security.behindCloudflare`.
 * Anything unreadable reads as neither.
 */
export function placeSources(
  config: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env
): PlaceSources {
  const security =
    config !== null && typeof config === "object"
      ? (config as { security?: unknown }).security
      : undefined;
  const cloudflare =
    security !== null &&
    typeof security === "object" &&
    (security as { behindCloudflare?: unknown }).behindCloudflare === true;
  return { vercel: env.VERCEL === "1", cloudflare };
}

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
  try {
    return plainText(decodeURIComponent(value), LONGEST_CITY);
  } catch {
    return null;
  }
}

/** Where the request came from, roughly, or null when that is unknown. */
export function approximatePlace(
  request: Request,
  sources: PlaceSources
): string | null {
  for (const names of PLATFORM_HEADERS) {
    if (!sources[names.source]) continue;
    const country = countryOf(request.headers.get(names.country));
    if (country === null) continue;
    const city = cityOf(request.headers.get(names.city));
    return city === null ? country : `${city}, ${country}`;
  }
  return null;
}
