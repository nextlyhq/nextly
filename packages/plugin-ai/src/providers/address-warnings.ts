/**
 * The warnings a provider's address brings, read from the address alone. Its
 * own module, importing nothing, so the AI settings' Add provider guide asks
 * the same rule of an address as typed, before it is in the config, without
 * bringing the provider catalog into the admin's bundle.
 *
 * @module providers/address-warnings
 */

/** The warnings an address can bring; a subset of `AIProviderWarning`. */
export type AddressWarning = "local-model-best-effort" | "unencrypted-address";

/**
 * Whether a host is a model the owner runs themselves: this machine, named
 * `localhost`. A name on their own network is refused at the plugin's start
 * (`./reach`), since provider requests never reach inside it.
 */
function isOwnModel(host: string): boolean {
  return host === "localhost";
}

/**
 * The warnings `address` brings a provider of `kind`: best effort for an
 * OpenAI-compatible service on this machine, unencrypted for a plain http
 * address that isn't. Nothing for an address that doesn't parse.
 */
export function addressWarnings(
  kind: string,
  address: string
): AddressWarning[] {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return [];
  }
  const own = isOwnModel(url.hostname);
  const warnings: AddressWarning[] = [];
  if (kind === "openai-compatible" && own) {
    warnings.push("local-model-best-effort");
  }
  if (url.protocol === "http:" && !own) warnings.push("unencrypted-address");
  return warnings;
}
