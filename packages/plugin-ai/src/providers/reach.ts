import { NextlyError } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { ResolvedProvider } from "../options";

import { providerOrigin } from "./catalog";

/**
 * Host names for a network of the owner's own, which no public resolver
 * answers: `.local` (multicast DNS), `.home.arpa` (home networks), `.internal`
 * (private use) and `.lan` (the usual router default).
 */
const OWN_NETWORK_SUFFIXES = [".local", ".home.arpa", ".internal", ".lan"];

/**
 * Whether this process may reach `localhost`: only when `NODE_ENV` says
 * development or test outright. Core's transport reads the same value the
 * same way, so a provider this lets through is one the transport will send to.
 */
function mayReachLocalhost(): boolean {
  const mode = process.env.NODE_ENV;
  return mode === "development" || mode === "test";
}

/** Why a provider's address can't be reached from here, or undefined when it can. */
function unreachableBecause(hostname: string): string | undefined {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) {
    return mayReachLocalhost()
      ? undefined
      : "this machine is reached only while the site runs in development or a test (NODE_ENV)";
  }
  if (OWN_NETWORK_SUFFIXES.some(suffix => host.endsWith(suffix))) {
    return "a name on your own network leads to an address inside it, which provider requests never reach";
  }
  return undefined;
}

/**
 * Refuses the start when a configured provider's address is one core's plugin
 * transport won't send to: `localhost` outside development and tests, or a
 * name on the owner's own network. Better at the start, naming the provider,
 * than as a refused request at the first run.
 *
 * Only these checks: a public name that leads to an address inside the network
 * is refused by the transport at each request, since it looks every name up
 * itself.
 */
export function assertProvidersReachable(
  providers: readonly ResolvedProvider[]
): void {
  for (const provider of providers) {
    const address = providerOrigin(provider);
    const reason = unreachableBecause(new URL(address).hostname);
    if (reason === undefined) continue;
    throw NextlyError.invalidInput({
      message: `${AI_PLUGIN_NAME}: the provider "${provider.id}" can't be reached at ${address}: ${reason}.`,
      logContext: {
        reason: "ai-provider-unreachable",
        provider: provider.id,
        address,
      },
    });
  }
}
