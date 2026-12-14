import { NextlyError } from "@nextlyhq/plugin-sdk";

/** The shape of `fetch`, which every provider is handed in place of its own. */
export type FetchFunction = typeof globalThis.fetch;

/**
 * The address a request is for, as an origin (scheme, host and port), read
 * from whichever form `fetch` was called with.
 */
function originOf(input: Parameters<FetchFunction>[0]): string {
  const href =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  return new URL(href).origin;
}

/**
 * A `fetch` that sends only to the given origins: the addresses of the
 * providers the owner configured. Every provider the package builds is handed
 * this instead of the global `fetch`, so a request anywhere else is refused
 * before it leaves the process, whichever provider or SDK code made it.
 *
 * Redirects are refused too (`redirect: "error"`): a provider's API answering
 * with a redirect would otherwise carry the request, and the content in it, to
 * an address the owner never named. The response body is the transport's own,
 * so a streamed answer still streams.
 */
export function guardedFetch(
  allowedOrigins: ReadonlySet<string>,
  transport: FetchFunction
): FetchFunction {
  return (input, init) => {
    const origin = originOf(input);
    if (!allowedOrigins.has(origin)) {
      return Promise.reject(
        NextlyError.forbidden({
          logContext: {
            reason: "ai-address-not-configured",
            origin,
            configured: [...allowedOrigins],
          },
        })
      );
    }
    return transport(input, { ...init, redirect: "error" });
  };
}
