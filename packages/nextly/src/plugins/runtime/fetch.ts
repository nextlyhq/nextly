/**
 * `ctx.fetch` — outbound HTTP a plugin may only point at hosts it declared.
 *
 * Given to a plugin only when its manifest lists `capabilities.net.outbound`,
 * so reaching the network is something a plugin has to have ASKED for in a
 * place a reviewer reads before installing it.
 *
 * ## Why this is not `fetch` with a host check in front
 *
 * Checking the URL's hostname and then calling `fetch` leaves the lookup to
 * the transport, which does its own — so the name can resolve to a public
 * address for the check and an internal one for the request. That is DNS
 * rebinding, and it is the whole reason this file resolves the name itself,
 * vets every answer, and then connects to the address it vetted.
 *
 * Both halves matter. Vetting one answer while the transport picks another is
 * no better than not vetting; refusing the request when ANY answer is internal
 * is what makes a mixed answer safe.
 *
 * @module plugins/runtime/fetch
 * @since 1.0.0
 */
import { NextlyError } from "../../errors/nextly-error";

import {
  destinationAllowed,
  judgeAddress,
  judgeNamedAddress,
  namesPrivateHost,
  type AddressVerdict,
  type PrivateHostEntry,
} from "./address-rules";
import type { SendArgs } from "./transport";

/**
 * The statuses that are actually a redirect.
 *
 * The whole 3xx range is not: `304 Not Modified` and `305 Use Proxy` live
 * there too, and a `304` carrying a stale `Location` was being FOLLOWED —
 * the plugin got the redirected resource instead of the not-modified answer
 * it asked for, and a POST was rewritten to GET on the way. This is the set
 * `fetch` itself recognises.
 */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** How many redirects a request may follow before it is treated as a loop. */
const MAX_REDIRECTS = 3;
/** A response body larger than this is refused rather than buffered. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/**
 * How long one request may take, redirects included, when the manifest
 * declares no `capabilities.net.timeoutSeconds`.
 */
export const DEFAULT_TIMEOUT_SECONDS = 30;
/**
 * The longest limit a manifest may declare. A request held this long holds a
 * worker for as long, so a reviewer reading the manifest can count on a bound
 * rather than on whatever the plugin chose.
 */
export const MAX_TIMEOUT_SECONDS = 300;

/**
 * Whether `value` is a limit a manifest may declare: a whole number of seconds
 * from 1 to {@link MAX_TIMEOUT_SECONDS}. The one reading of the rule, which
 * the start's manifest check and the provider building `ctx.fetch` both ask.
 */
export function isOutboundTimeout(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_TIMEOUT_SECONDS
  );
}
/**
 * Request headers that do not survive a hop to another origin.
 *
 * Lower-case because that is how `Headers` reports names, and matching by a
 * name the caller chose to spell differently is exactly the miss that would
 * let a credential through.
 */
// An allowlist, not a denylist: APIs authenticate with headers of their own
// design (X-API-Key, X-Auth-Token, and every spelling a provider invents
// next), and a denylist enumerating today's names leaks tomorrow's to any
// host a redirect lands on. A cross-origin hop keeps only headers that are
// about the BODY or the transport — everything else is the caller's
// business with the first origin alone.
const CROSS_ORIGIN_SAFE_HEADERS = new Set([
  "accept",
  "accept-charset",
  "accept-language",
  "cache-control",
  "content-encoding",
  "content-type",
  "content-length",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "if-unmodified-since",
  "range",
  "user-agent",
]);
/**
 * Headers that describe the body rather than the request.
 *
 * Lower-case for the same reason as the set above: `Headers` reports names
 * that way, and matching a spelling the caller happened to choose is the miss
 * that would leave a stale `Content-Length` on a request carrying no body.
 */
const ENTITY_HEADERS = new Set([
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-type",
]);

/** One resolved address, as a DNS answer gives it. */
export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface PluginFetchDeps {
  /** Hosts this plugin declared. */
  allowlist: readonly string[];
  /** Every A/AAAA answer for a name. Injected so the rules are testable. */
  resolve: (hostname: string) => Promise<ResolvedAddress[]>;
  /**
   * Sends one request to a VETTED address.
   *
   * Typed as the transport's own argument object rather than restating its
   * fields: the two had already drifted once, and a second spelling of the
   * same shape is how a caller keeps passing an option the transport stopped
   * reading.
   */
  send: (request: SendArgs) => Promise<Response>;
  /** Development installs may reach localhost, for a fake provider in tests. */
  allowLoopback: boolean;
  /**
   * Hosts the SITE OWNER named for this plugin in
   * `security.pluginPrivateHosts`: each may answer with a loopback or private
   * address, and may be reached over plain http when it does. Never from the
   * plugin's manifest, which names public hosts only.
   */
  privateHosts?: readonly PrivateHostEntry[];
  /**
   * The `User-Agent` sent when the caller names none. Some APIs refuse a
   * request without one — GitHub's REST API among them — and a name that says
   * which plugin is calling is what an operator on the other end needs.
   */
  userAgent?: string;
  /**
   * How long one request may take, redirects included, in seconds: the
   * manifest's `capabilities.net.timeoutSeconds`, or
   * {@link DEFAULT_TIMEOUT_SECONDS} when it declares none.
   */
  timeoutSeconds?: number;
}

/**
 * The request the NEXT hop should carry.
 *
 * What a redirect does to the method and body is not a detail: 301, 302 and
 * 303 turn the follow-up into a bodyless GET, which is what keeps a credential
 * posted to one host from being posted again to another. 307 and 308 preserve
 * both by definition, which is what they are for — within one origin. A hop
 * that would carry a body to a different origin is refused.
 */
function nextHop(
  current: RequestInit,
  status: number,
  from: URL,
  to: URL
): RequestInit {
  // Same rule the platform applies: credentials are scoped to the origin they
  // were issued for, so a hop that leaves it drops them. Without this, a
  // compromised — or merely misconfigured — allowed host could redirect a
  // plugin's bearer token or session cookie to any OTHER allowed host, which
  // the allowlist does nothing to prevent because both ends are declared.
  const headers =
    from.origin === to.origin
      ? current.headers
      : stripCredentialHeaders(current.headers);

  if (!redirectRewritesToGet(status, current.method)) {
    assertBodyReplayable(current.body, status, from, to);
    return { ...current, headers };
  }

  const { body: _dropped, ...rest } = current;
  // Entity headers describe a body that is no longer being sent. Carrying a
  // `Content-Length` or `Content-Type` onto a bodyless GET leaves the framing
  // disagreeing with the request.
  return { ...rest, headers: stripEntityHeaders(headers), method: "GET" };
}

/**
 * Whether a redirect turns the next hop into a bodyless GET.
 *
 * Per STATUS, and there are three cases rather than two. 307 and 308 exist
 * precisely to preserve the request, so they rewrite nothing. 303 means "fetch
 * the result by GET", so it rewrites whatever the request was. 301 and 302
 * rewrite only POST, for historical compatibility — rewriting PUT, PATCH or
 * DELETE as well turns the caller's operation into a different one and drops
 * its body.
 */
function redirectRewritesToGet(
  status: number,
  method: string | undefined
): boolean {
  const verb = (method ?? "GET").toUpperCase();
  if (status === 307 || status === 308) return false;
  if (status === 303) return verb !== "HEAD";
  return verb === "POST";
}

/**
 * Refuse a hop that would send `body` again where it must not go.
 *
 * A body can carry credentials as surely as a header — an OAuth token exchange
 * posts `client_secret` in its form. The credential headers are already
 * dropped at an origin change, so the body never crosses one either: the
 * redirect is refused, and a caller that meant to follow it re-sends
 * deliberately to the address it now knows. Judged by presence rather than
 * length — an empty body refused costs a caller a re-send, while measuring
 * every `BodyInit` shape here would duplicate what the transport reads.
 *
 * Within one origin the body is sent again, so it has to be replayable: a
 * stream is consumed by the first hop and would arrive empty at the second,
 * so it is refused rather than silently truncated to nothing.
 */
function assertBodyReplayable(
  body: RequestInit["body"],
  status: number,
  from: URL,
  to: URL
): void {
  if (body === undefined || body === null) return;
  if (from.origin !== to.origin) {
    refuse("cross-origin-redirect-body", {
      from: from.origin,
      to: to.origin,
      status,
    });
  }
  if (body instanceof ReadableStream) {
    refuse("unreplayable-redirect-body", { host: to.hostname, status });
  }
}

/** The headers that describe a body, dropped when the body is. */
function stripEntityHeaders(
  headers: RequestInit["headers"]
): Record<string, string> {
  const kept: Record<string, string> = {};
  const source = new Headers(headers ?? {});
  source.forEach((value, name) => {
    if (ENTITY_HEADERS.has(name.toLowerCase())) return;
    kept[name] = value;
  });
  return kept;
}

/** The request headers a cross-origin hop may keep. */
function stripCredentialHeaders(
  headers: RequestInit["headers"]
): Record<string, string> {
  // Normalized through `Headers` so every accepted spelling — a record, an
  // array of pairs, another `Headers` — is read the same way, and matching is
  // case-insensitive without doing that by hand.
  const kept: Record<string, string> = {};
  const source = new Headers(headers ?? {});
  source.forEach((value, name) => {
    if (!CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())) return;
    kept[name] = value;
  });
  return kept;
}

function refuse(reason: string, context: Record<string, unknown>): never {
  throw NextlyError.forbidden({
    logContext: { reason: `outbound-${reason}`, ...context },
  });
}

/**
 * Hold `work` to what is left of the wall-clock budget.
 *
 * The transport bounds the socket, which leaves everything BEFORE the socket
 * unbounded — name resolution most of all. A resolver that never answers held
 * `ctx.fetch` open indefinitely without the request ever reaching the timer
 * that was supposed to cap it, so the documented bound was one the caller
 * could not rely on.
 */
async function withDeadline<T>(
  work: Promise<T>,
  deadlineAt: number,
  url: URL
): Promise<T> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    refuse("deadline-exceeded", { host: url.hostname });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            NextlyError.forbidden({
              logContext: {
                reason: "outbound-deadline-exceeded",
                host: url.hostname,
              },
            })
          );
        }, remaining);
      }),
    ]);
  } finally {
    // Cleared on every exit, so a request that finished early does not hold
    // the event loop open for the remainder of its budget.
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * `https:` only, with two exceptions that may use plain `http:`: a local
 * development server, and a host the site owner named as private.
 *
 * A fake identity provider in a test suite has no certificate, and requiring
 * one would mean the only way to test a plugin is to turn this off entirely.
 * A model server on the owner's LAN usually has none either. For the named
 * host, whether its answers are actually private is checked once they are
 * known (`assertPlainHttpPrivate`).
 */
function assertUsableScheme(url: URL, plainHttpAllowed: boolean): void {
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && plainHttpAllowed) return;
  refuse("scheme", { scheme: url.protocol, host: url.hostname });
}

/**
 * Refuse plain `http:` to a named host that answers on the public internet.
 *
 * The owner's entry opens plain http for a PRIVATE service; a name that
 * resolves publicly would carry the request unencrypted across the internet,
 * so it keeps the `https:` rule every other host has.
 */
function assertPlainHttpPrivate(
  answers: readonly ResolvedAddress[],
  url: URL
): void {
  if (url.protocol !== "http:") return;
  const exposed = answers.find(answer => judgeAddress(answer.address).allowed);
  if (exposed === undefined) return;
  refuse("scheme", {
    scheme: url.protocol,
    host: url.hostname,
    address: exposed.address,
  });
}

/**
 * The name to resolve for a URL: its hostname without the brackets an IPv6
 * literal is written in, which the resolver does not accept.
 */
function resolvableName(url: URL): string {
  const host = url.hostname;
  return host.startsWith("[") ? host.slice(1, -1) : host;
}

/**
 * Judge EVERY answer, not the one that will be used.
 *
 * A name answering with one public address and one internal address is a
 * rebinding attempt whichever the transport happens to pick, so a single bad
 * answer refuses the request.
 */
function assertAnswersUsable(
  answers: readonly ResolvedAddress[],
  url: URL,
  access: HopAccess
): void {
  // A host the owner named is judged by the rules for named hosts, which
  // open loopback and private space and nothing else; every other host by
  // the ordinary rules.
  const judge: (address: string) => AddressVerdict = access.named
    ? judgeNamedAddress
    : judgeAddress;
  for (const answer of answers) {
    const verdict = judge(answer.address);
    if (verdict.allowed) continue;

    const loopbackInDev = verdict.reason === "loopback" && access.devLoopback;
    if (loopbackInDev) continue;

    refuse("address-refused", {
      host: url.hostname,
      address: answer.address,
      rule: verdict.reason,
    });
  }
}

/** What a hop may reach beyond the ordinary rules, decided from its URL. */
interface HopAccess {
  /** A development install reaching its own localhost. */
  devLoopback: boolean;
  /** A host and port the site owner named as private. */
  named: boolean;
}

/**
 * The exceptions one URL qualifies for.
 *
 * Decided per hop: a redirect reaches this again with its own URL, so a
 * named host cannot hand a request on to an address nobody named.
 */
function hopAccess(url: URL, deps: PluginFetchDeps): HopAccess {
  const isLocalhost =
    url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return {
    devLoopback: isLocalhost && deps.allowLoopback,
    named: namesPrivateHost(url, deps.privateHosts ?? []),
  };
}

/**
 * Refuse a host and port neither the manifest nor the owner names.
 *
 * The port as well as the host: an entry naming only the host allows its
 * scheme's default port, and `host:port` names another. A development
 * loopback target may use any port, since a fake provider's is not known
 * until it listens.
 */
function assertDestinationDeclared(
  url: URL,
  allowlist: readonly string[],
  access: HopAccess
): void {
  if (access.named) return;
  if (destinationAllowed(url, allowlist, access.devLoopback)) return;
  refuse("host-not-declared", {
    host: url.hostname,
    port: url.port === "" ? null : url.port,
  });
}

/** Every answer the resolver gives for a URL's host, or a refusal for none. */
async function resolvedAnswers(
  url: URL,
  deps: PluginFetchDeps
): Promise<ResolvedAddress[]> {
  const answers = await deps.resolve(resolvableName(url));
  if (answers.length === 0) {
    refuse("unresolved", { host: url.hostname });
  }
  return answers;
}

/**
 * Check one URL, and return the address to send it to.
 *
 * Exported for the tests, because this is where every refusal is decided and
 * a redirect has to pass through exactly the same check as the first request.
 * Each step is its own function, so the order they run in reads here.
 */
export async function vetUrl(
  url: URL,
  deps: PluginFetchDeps
): Promise<ResolvedAddress[]> {
  const access = hopAccess(url, deps);
  assertUsableScheme(url, access.devLoopback || access.named);
  assertDestinationDeclared(url, deps.allowlist, access);

  const answers = await resolvedAnswers(url, deps);
  assertAnswersUsable(answers, url, access);
  if (access.named && !access.devLoopback) assertPlainHttpPrivate(answers, url);

  // Every answer, not just the first: a provider publishing several records
  // for failover expects a client to fall back when one is temporarily
  // unreachable, and pinning the first answer turned an ordinary outage of
  // a single host into an outage of the provider.
  return answers;
}

/**
 * Build the fetch a plugin is given.
 *
 * Redirects are followed here rather than by the transport, because each hop
 * is a new URL that has to pass the same checks — a destination that redirects
 * to `169.254.169.254` is the ordinary way this is attacked.
 */
export function createPluginFetch(
  deps: PluginFetchDeps
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async function pluginFetch(input, init = {}) {
    const merged = mergedInit(input, init);
    let url = parsedInputUrl(input);

    const redirectMode = merged.redirect ?? "follow";
    let remaining = MAX_REDIRECTS;
    // Fixed BEFORE the loop, so every hop spends the same budget. Set inside,
    // each redirect would start a fresh budget and a chain of them could hold
    // a worker far past the limit the manifest states.
    const timeoutSeconds = deps.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const deadlineAt = Date.now() + timeoutSeconds * 1000;
    // The request as it stands for THIS hop. A redirect may change it: the
    // original was replayed unchanged to every target, so an OAuth form or a
    // binary credential posted to one allowed host was re-sent verbatim to
    // whatever other allowed host it redirected to.
    let hop: RequestInit = withDefaultUserAgent(merged, deps.userAgent);
    let redirected = false;
    // The rules this hop is judged by. A redirect keeps the owner's named
    // hosts only while it comes FROM one (`depsAfterRedirect`).
    let hopDeps = deps;
    for (;;) {
      // Inside the deadline AND against the caller's cancellation, because
      // the DNS lookup it performs is outside every timer this function
      // sets: a plugin that aborted because its own incoming request
      // disconnected would otherwise keep waiting on a stalled resolver
      // until the fixed budget answered for it. The lookup itself cannot
      // be interrupted, but the caller is released the moment it cancels.
      const { response, addresses } = await sendOneHop(url, hop, hopDeps, {
        deadlineAt,
        callerSignal: merged.signal ?? undefined,
      });

      const location = redirectToFollow(response, url, redirectMode);
      if (location === null) return withFinalUrl(response, url, redirected);

      if (remaining === 0) {
        refuse("too-many-redirects", { host: url.hostname });
      }
      remaining -= 1;
      // Captured before `url` moves: whether this hop crosses an origin is
      // what decides if the request's credentials may travel with it.
      const from = url;
      url = resolvedLocation(location, url);
      hop = nextHop(hop, response.status, from, url);
      hopDeps = depsAfterRedirect(deps, hopDeps, from, addresses);
      redirected = true;
    }
  };
}

/**
 * The rules the hop after a redirect from `from` is judged by.
 *
 * A named private host is reachable by a redirect only from a named host that
 * actually answered privately, as a browser's Private Network Access lets only
 * a private origin reach a private address. Naming a host is not what makes it
 * private: a named name that resolved to a public address is a public origin,
 * and a public origin answering with a redirect into the LAN is the pivot that
 * would otherwise turn the owner's entry into a way in from outside. From such
 * a hop on, the request is judged as if nothing were named.
 */
function depsAfterRedirect(
  deps: PluginFetchDeps,
  current: PluginFetchDeps,
  from: URL,
  fromAddresses: readonly ResolvedAddress[]
): PluginFetchDeps {
  const namedSource = namesPrivateHost(from, current.privateHosts ?? []);
  if (namedSource && answeredPrivately(fromAddresses)) return deps;
  return { ...deps, privateHosts: [] };
}

/**
 * Whether every address a hop was vetted against is private or loopback: none
 * is one the ordinary rules would let a plugin reach as a public host.
 */
function answeredPrivately(addresses: readonly ResolvedAddress[]): boolean {
  return addresses.every(answer => !judgeAddress(answer.address).allowed);
}

/**
 * The init a call stands for.
 *
 * A `Request` is read into the init it carries, as `fetch` does: refusing
 * one as a malformed URL made `ctx.fetch` the one fetch a library handing
 * over a prepared request could not call. The explicit init wins over the
 * request's own fields, as it does for `fetch`.
 */
function mergedInit(
  input: string | URL | Request,
  init: RequestInit
): RequestInit {
  if (!(input instanceof Request)) return init;
  return {
    method: input.method,
    headers: input.headers,
    body: input.body ?? undefined,
    redirect: input.redirect,
    signal: input.signal,
    ...init,
  };
}

/** The URL a call is for, or a refusal naming what could not be read. */
function parsedInputUrl(input: string | URL | Request): URL {
  const text =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  try {
    return new URL(text);
  } catch {
    refuse("malformed-url", { input: text });
  }
}

/**
 * The `Location` to follow, or null when the response is the answer.
 *
 * `manual` hands the redirect itself back, as `fetch` does, so a caller that
 * needs its `Location` — an OAuth flow reading a code from it — can read it.
 * Following regardless left no way to. `error` refuses a redirect outright.
 */
function redirectToFollow(
  response: Response,
  url: URL,
  mode: RequestRedirect
): string | null {
  const location = response.headers.get("location");
  if (!REDIRECT_STATUSES.has(response.status) || !location) return null;
  if (mode === "manual") return null;
  if (mode === "error") {
    refuse("redirect-refused", { host: url.hostname, status: response.status });
  }
  return location;
}

/** A redirect's `Location`, resolved against the URL that answered it. */
function resolvedLocation(location: string, from: URL): URL {
  try {
    return new URL(location, from);
  } catch {
    refuse("malformed-redirect", { location });
  }
}

/**
 * The init with the default `User-Agent` added, when the caller named none.
 *
 * Added before the first hop, so a redirect carries it like any header it is
 * safe to carry across origins.
 */
function withDefaultUserAgent(
  init: RequestInit,
  userAgent: string | undefined
): RequestInit {
  if (!userAgent) return init;
  const headers = new Headers(init.headers ?? {});
  if (headers.has("user-agent")) return init;
  headers.set("user-agent", userAgent);
  return { ...init, headers };
}

/**
 * What a cancelled call rejects with: the signal's own `reason` when it is an
 * Error, as `fetch` rejects, so a caller that aborted with a `TimeoutError`
 * gets it back.
 *
 * `reason` is set by every abort, to an `AbortError` when the caller gave
 * none; the fallback covers a signal aborted by something that set no reason,
 * and a non-Error reason becomes the message of an `AbortError`.
 */
export function abortReason(signal: AbortSignal): Error {
  // An Error reason is handed back as it is, as `fetch` does. Anything else —
  // a string, say — is carried as the message of an AbortError, so a caller
  // catching this always receives an Error.
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    signal.reason === undefined
      ? "This operation was aborted"
      : String(signal.reason),
    "AbortError"
  );
}

/**
 * The response with `url` and `redirected` describing where it came from.
 *
 * A constructed `Response` reports an empty `url` and `redirected: false`
 * whatever happened, and a caller resolving a relative link in the body, or
 * checking whether it was sent elsewhere, reads those. Both are getters on the
 * prototype, so own properties on the instance take their place.
 */
function withFinalUrl(
  response: Response,
  url: URL,
  redirected: boolean
): Response {
  Object.defineProperty(response, "url", { value: url.href });
  Object.defineProperty(response, "redirected", { value: redirected });
  return response;
}

/**
 * Release the caller the moment it cancels, whatever the underlying work
 * does.
 *
 * Rejects with the signal's own `reason`, as `fetch` does, so a caller that
 * aborted with a `TimeoutError` gets its `TimeoutError` back rather than a
 * generic `AbortError`. The work is not interrupted — a DNS query cannot be —
 * but nothing awaits it either.
 */
function raceCallerAbort<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: Error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Resolve and send ONE hop: vet the name (inside the deadline, against the
 * caller's cancellation), then try each vetted address in turn.
 *
 * The failover rule lives in `firstConnectedAddress`; this wrapper only
 * owns the two waits that precede the send, so the redirect loop reads as
 * the sequence it performs rather than as the detail of each step.
 */
async function sendOneHop(
  url: URL,
  hop: RequestInit,
  deps: PluginFetchDeps,
  bounds: { deadlineAt: number; callerSignal?: AbortSignal }
): Promise<{ response: Response; addresses: ResolvedAddress[] }> {
  const addresses = await raceCallerAbort(
    withDeadline(vetUrl(url, deps), bounds.deadlineAt, url),
    bounds.callerSignal
  );
  // The vetted addresses go back with the response, because whether a
  // redirect from this hop may keep the owner's named hosts depends on
  // whether this hop answered privately (`depsAfterRedirect`).
  const response = await firstConnectedAddress(
    (hop.method ?? "GET").toUpperCase(),
    addresses,
    () => bounds.callerSignal?.aborted === true,
    address =>
      deps.send({
        url,
        address,
        // `manual`, so a redirect comes back here to be checked rather
        // than being followed by the transport without one.
        init: { ...hop, redirect: "manual" },
        deadlineAt: bounds.deadlineAt,
        maxBodyBytes: MAX_BODY_BYTES,
      })
  );
  return { response, addresses };
}

/**
 * Send to each vetted address until one CONNECTS.
 *
 * A rejection from the send is a transport-level failure — connection
 * refused, reset, unreachable — which is exactly the case DNS failover
 * exists for; a completed exchange resolves with whatever status it
 * produced, and a policy refusal (NextlyError) has nothing to do with which
 * address was tried, so it propagates untouched. The last address's
 * rejection rethrows, so the caller sees the failure it would have seen
 * without the fallback.
 */
async function firstConnectedAddress(
  method: string,
  addresses: readonly ResolvedAddress[],
  cancelled: () => boolean,
  send: (address: ResolvedAddress) => Promise<Response>
): Promise<Response> {
  // Only IDEMPOTENT methods may fail over. A POST that was transmitted and
  // then reset reads to this loop exactly like one that never connected,
  // and replaying it against the next address duplicates whatever it did;
  // a GET re-sent is only ever another read. The method decides, because
  // the rejection cannot tell us which of the two happened.
  const idempotent = method === "GET" || method === "HEAD";
  let lastError: unknown;
  for (const address of addresses) {
    try {
      return await send(address);
    } catch (error) {
      // A caller cancellation stops the operation — trying another address
      // would be work the caller has explicitly abandoned. Asked of the
      // signal rather than read off the error: a cancellation rejects with
      // the signal's own reason, which may be any value the caller chose. A
      // policy refusal likewise has nothing to do with which address was
      // tried.
      if (NextlyError.is(error) || cancelled() || !idempotent) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError;
}
