/**
 * The suite's API writes sent as the admin's own pages send them: naming the
 * origin they come from.
 *
 * A browser names the page a write comes from in its `Origin` header, and the
 * server refuses a write the session cookie authenticates when that origin is
 * neither the site's own nor one it allows. Playwright's request client sends
 * no `Origin`, so a write the suite makes through it, standing in for one of
 * the admin's pages, names the origin of the address it is sent to, as such a
 * page would. A call that sets its own `Origin` keeps it, and a read is sent
 * as it was. Pages are untouched: what a browser sends is the browser's.
 *
 * Applied by `./visible`, the base of both suites' `test`, to every request
 * client a spec can reach: a context's (`page.request`), the `request`
 * fixture, and each one `request.newContext` makes. The run's global setup,
 * a process that loads no fixture, applies it to its own `request`
 * (`../../global-setup`).
 *
 * @module tests/support/page-origin
 */
import {
  test,
  type APIRequest,
  type APIRequestContext,
} from "@playwright/test";

/** The methods a browser sends an `Origin` with on every request. */
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type FetchOptions = NonNullable<Parameters<APIRequestContext["fetch"]>[1]>;

/**
 * The base URL the running test's project configures, which a context made
 * without one of its own resolves a relative address against; `undefined`
 * outside a test.
 */
function configuredBaseURL(): string | undefined {
  try {
    return test.info().project.use.baseURL;
  } catch {
    return undefined;
  }
}

/** The clients already sending an origin, so none is wrapped twice. */
const sendingOrigin = new WeakSet<APIRequestContext>();

/**
 * Make `api`'s writes name the origin of the address they are sent to,
 * resolved against `baseURL` for a relative one, or the project's base URL
 * where the client was made without one. Every verb of the client
 * (`post`, `put`, `patch`, `delete`) sends through its `fetch`.
 */
export function sendPageOrigin(
  api: APIRequestContext,
  baseURL: string | undefined
): APIRequestContext {
  if (sendingOrigin.has(api)) return api;
  sendingOrigin.add(api);
  const fetch = api.fetch.bind(api);
  api.fetch = (
    urlOrRequest: Parameters<APIRequestContext["fetch"]>[0],
    options: FetchOptions = {}
  ) => {
    const method = (options.method ?? "GET").toUpperCase();
    const headers = options.headers ?? {};
    const namesOrigin = Object.keys(headers).some(
      name => name.toLowerCase() === "origin"
    );
    if (typeof urlOrRequest !== "string" || !WRITES.has(method) || namesOrigin)
      return fetch(urlOrRequest, options);
    let origin: string;
    try {
      origin = new URL(urlOrRequest, baseURL ?? configuredBaseURL()).origin;
    } catch {
      return fetch(urlOrRequest, options);
    }
    return fetch(urlOrRequest, { ...options, headers: { ...headers, origin } });
  };
  return api;
}

/** The request factories already wrapped. */
const wrappedFactories = new WeakSet<APIRequest>();

/** Make every client `factory.newContext` makes send its page origin. */
export function newContextsSendPageOrigin(factory: APIRequest): void {
  if (wrappedFactories.has(factory)) return;
  wrappedFactories.add(factory);
  const newContext = factory.newContext.bind(factory);
  factory.newContext = async (...args: Parameters<APIRequest["newContext"]>) =>
    sendPageOrigin(await newContext(...args), args[0]?.baseURL);
}
