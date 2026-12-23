/**
 * The site's production addresses: the origins its real visitors use, one or
 * several where a language is served on its own domain, as the deploy names
 * them in `NEXTLY_PRODUCTION_ADDRESSES` (comma-separated, such as
 * `https://example.com,https://example.de`).
 *
 * They answer the same question as the environment, "is this the real
 * site?", so core reads them beside it and hands both to plugins through the
 * context's `site` view: a plugin never reads the variable itself. Read from
 * the process alone, like the environment the deploy gives
 * (`environments/deploy`), so asking needs no database and no start, and is
 * safe from anywhere, a save's transaction included.
 *
 * @module domains/environments/production-addresses
 * @experimental
 */

import type { EnvironmentVariables } from "./host-signals";

/** The variable naming the site's production addresses. @experimental */
export const PRODUCTION_ADDRESSES_VARIABLE = "NEXTLY_PRODUCTION_ADDRESSES";

/** An http(s) origin, such as `https://example.com`; nothing otherwise. */
function originOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The origins a comma-separated list names, in its order, each once. An
 * entry that is not an http(s) address is left out; one with a path keeps
 * only its origin.
 *
 * @experimental
 */
export function productionAddressesIn(
  list: string | undefined
): readonly string[] {
  if (list === undefined) return Object.freeze([]);
  const origins = list
    .split(",")
    .flatMap(entry => originOf(entry.trim()) ?? []);
  return Object.freeze([...new Set(origins)]);
}

/**
 * The production addresses this deploy names, frozen; none where it names
 * none.
 *
 * @experimental
 */
export function deployProductionAddresses(
  env: EnvironmentVariables = process.env
): readonly string[] {
  return productionAddressesIn(env[PRODUCTION_ADDRESSES_VARIABLE]);
}
