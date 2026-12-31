/**
 * The address a Proxy `rewrite` named, carried to the route that serves it.
 *
 * Next.js serves a rewritten request from the route the rewrite names, but
 * hands that route the visitor's own request: its `url` is the address the
 * visitor asked for, query and all, and the rewrite's query is nowhere in it.
 * A route reached by `rewrite: "/admin/api/files?name=a"` would read no
 * `name`. So the Proxy puts the address it rewrote to on the request, in
 * {@link REWRITE_HEADER}, and the route handler serves the request as that
 * address ({@link rewrittenRequest}).
 */

/** The request header the Proxy names a rewrite's address in: its path and query. */
export const REWRITE_HEADER = "x-nextly-rewrite";

/**
 * `request` as the Proxy's rewrite named it: the same request at the address
 * in {@link REWRITE_HEADER}, where that address's path is the one this
 * route answers (`params`, the route's own path segments as Next.js matched
 * them); else `request` as it came.
 *
 * Only the query can differ from what the route was reached at, since the
 * path must be the route's own and the origin the request's. A caller who
 * sends the header themselves gains nothing they could not ask for by
 * putting that query on the route's own address.
 */
export function rewrittenRequest(
  request: Request,
  params: readonly string[]
): Request {
  const named = request.headers.get(REWRITE_HEADER);
  if (named === null || !named.startsWith("/") || params.length === 0) {
    return request;
  }
  const reached = new URL(request.url);
  let address: URL;
  let path: string;
  try {
    address = new URL(named, reached.origin);
    path = decodeURIComponent(address.pathname);
  } catch {
    return request;
  }
  if (
    address.origin !== reached.origin ||
    !path.endsWith(`/${params.join("/")}`)
  ) {
    return request;
  }
  // The header has done its work, so the route sees the request without it.
  const headers = new Headers(request.headers);
  headers.delete(REWRITE_HEADER);
  // `duplex` is the fetch standard's name for a streamed body, which Node's
  // Request requires wherever a body is passed on as a stream.
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    signal: request.signal,
    redirect: request.redirect,
  };
  if (request.body !== null) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(address, init);
}
