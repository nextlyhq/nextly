import { NextlyError } from "@nextlyhq/plugin-sdk";

import { AI_PLUGIN_NAME } from "../name";
import type { ResolvedProvider } from "../options";

import { providerOrigin, type FetchFunction } from "./catalog";

/**
 * The prefix of every reason core's plugin transport gives when it refuses a
 * request: a host the plugin didn't declare, an address inside the network,
 * a name that doesn't resolve, a scheme it won't use.
 */
const TRANSPORT_REFUSAL = "outbound-";

/** The transport's reason for refusing a request, or undefined when `error` is no refusal. */
function refusedBecause(error: unknown): string | undefined {
  if (!NextlyError.is(error)) return undefined;
  const reason = error.logContext?.reason;
  return typeof reason === "string" && reason.startsWith(TRANSPORT_REFUSAL)
    ? reason
    : undefined;
}

/**
 * `fetch` for one provider: the plugin's transport, with a refusal turned into
 * an error naming the provider and its address.
 *
 * Which addresses a provider may reach is core's transport's to decide, at
 * each request: it reads the hosts the plugin declares and the site owner's
 * own rules for private hosts, and looks every name up itself. So the plugin
 * refuses no address of its own here; it only says which provider the
 * refused request was for, keeping the transport's reason for the log. Any
 * other failure is left as it is.
 */
export function providerFetch(
  provider: ResolvedProvider,
  transport: FetchFunction
): FetchFunction {
  return (input, init) =>
    transport(input, init).catch((error: unknown) => {
      const reason = refusedBecause(error);
      if (reason === undefined) throw error;
      const address = providerOrigin(provider);
      throw NextlyError.serviceUnavailable({
        publicMessage: "This AI provider can't be reached from this site.",
        logMessage: `${AI_PLUGIN_NAME}: the provider "${provider.id}" at ${address} was refused by the plugin transport (${reason}).`,
        logContext: {
          reason: "ai-provider-unreachable",
          provider: provider.id,
          address,
          refusedBecause: reason,
        },
      });
    });
}
