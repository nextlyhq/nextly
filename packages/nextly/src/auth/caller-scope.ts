/**
 * Pinning the caller's own authorization scope for the length of one request.
 *
 * `ctx.authenticatedScope` makes the key's grants AVAILABLE to a handler, and
 * availability is not enough: every first-party route already written composes
 * `{ as: "user", user: ctx.user }` by hand, so an opt-in field leaves each of
 * them authorizing an API key as its owner exactly as before, and every route
 * written next has to remember. That is a check that looks for crossings where
 * a boundary belongs.
 *
 * So the dispatcher pins the scope for the length of the request instead, and
 * `resolveServiceOpts` reads it when the caller did not pass one. A handler
 * that names the scope explicitly still wins — the ambient value is a floor,
 * not an override — which keeps a route free to narrow it and keeps the
 * existing explicit call sites meaning what they say.
 *
 * `AsyncLocalStorage` rather than a mutable module variable: plugin routes are
 * served concurrently, and a shared variable would hand one request's scope to
 * another. The same reason `field-type-scope.ts` uses it to pin a registry.
 *
 * @module auth/caller-scope
 */

import { AsyncLocalStorage } from "node:async_hooks";

import { NextlyError } from "../errors/nextly-error";
import { sharedAcrossCopies } from "../shared/lib/shared-across-copies";

import {
  type AuthenticatedScope,
  keyOfScope,
  personOfScope,
} from "./authenticated-scope";
import { readAccessTokenCookie } from "./cookies/access-token-cookie";
import { currentPrincipal } from "./principal-scope";
import type { RequestActor } from "./request-actor";

/**
 * The store every copy of this module pins and reads ({@link sharedAcrossCopies}): with one of
 * each copy's own, a reader the boot built would see no caller, no scope and no actor of a
 * request the route handler's copy pinned. What it holds stays per async context, so one request
 * still never sees another's.
 */
function sharedStore<T>(key: string): AsyncLocalStorage<T> {
  return sharedAcrossCopies(key, () => new AsyncLocalStorage<T>());
}

/**
 * A scope in force and whom it is in force for: the account a call that is
 * judged by it names. A key's owner, unless whoever pinned the scope says
 * otherwise: a call may pass a key and name somebody else beside it, and what
 * that call sets going names them too.
 */
interface CallerPin {
  readonly scope: AuthenticatedScope;
  readonly userId?: string;
}

const callerPin = sharedStore<CallerPin>("nextly.callerPin");

/**
 * What authentication said of the request being served. Opened empty by the
 * door the request came in through and filled as the request authenticates,
 * so whatever the route goes on to run finds the key without the route
 * pinning it: `null` for a caller who is no key, absent until it is known.
 * One held for each request, in its own async context, so it ends with it.
 */
interface RequestsKey {
  readonly request: Request;
  /** What was in force where this request was made, if another made it. */
  readonly before: CallerPin | undefined;
  pin?: CallerPin | null;
  /** Whether `pin` is what this request itself authenticated as. */
  own?: boolean;
}

const requestsKey = sharedStore<RequestsKey>("nextly.requestsKey");

// See `RouteActor` below: attribution for a plugin route's request, and
// nothing a gate reads.
const routeActor = sharedStore<RouteActor>("nextly.routeActor");

/**
 * Who an authenticated REST request is, as the route handler resolved it.
 *
 * Carried in request context rather than in the route's params. Params are
 * strings a request also fills from its query, so identity written there had
 * to be stripped of client copies first and was rebuilt, lossily, by every
 * reader. One frozen record, set by the one place that authenticated the
 * request, cannot be forged by a query and reads the same everywhere.
 */
export interface RequestCaller {
  readonly userId: string;
  readonly name?: string;
  readonly email?: string;
  /** Verified non-canonical token claims, for rules that decide on them. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** Who a write is attributed to: the API key itself when one was used. */
  readonly actor: RequestActor;
  /**
   * The caller's role slugs, inherited roles included. Resolved only for the
   * routes whose handlers hand roles to access rules, so the others pay for
   * no role lookup; absent elsewhere.
   */
  readonly roles?: readonly string[];
  /**
   * The action the route admitted the caller on, where a write route accepts
   * more than one: `update`, or `publish` or `unpublish` for a caller who may
   * change only an entry's status. Absent where the route asked one action.
   */
  readonly routeAction?: string;
}

const requestCaller = sharedStore<RequestCaller | undefined>(
  "nextly.requestCaller"
);

/**
 * Run `operation` with `scope` as the caller scope every service call inside it
 * inherits.
 *
 * A session caller passes `undefined` and nothing is pinned, so the store stays
 * empty and `currentCallerScope()` answers `undefined` — which is what a
 * session must resolve as, since a scope it does not have would narrow it.
 */
export function runWithCallerScope<T>(
  scope: AuthenticatedScope | undefined,
  operation: () => T,
  /** The account the call that passes `scope` names beside it, if any. */
  userId?: string | null
): T {
  if (!scope) return operation();
  return callerPin.run(
    names(userId) ? { scope, userId: String(userId) } : { scope },
    operation
  );
}

/** Whether a call that carries `userId` names an account. */
function names(userId: string | null | undefined): userId is string {
  return userId !== undefined && userId !== null && userId !== "";
}

/**
 * Run `operation` as the handling of `request`, so the key it authenticates
 * with is the caller scope of everything the operation runs, as
 * {@link runWithCallerScope} makes one its own.
 *
 * Every door a request comes in through opens this: the router, a route
 * handler this package exports, a plugin's route and the command door. Doors
 * nest, so a request already being handled keeps what is known of it.
 */
export function runForRequest<T>(request: Request, operation: () => T): T {
  if (requestsKey.getStore()?.request === request) return operation();
  // A request made from another is its own caller, once it says who that is:
  // nothing pinned around the other one reaches into it.
  const held = { request, before: currentPin() };
  return callerPin.exit(() => requestsKey.run(held, operation));
}

/**
 * What authenticating `request` said: the scope of its key, or `null` for a
 * caller who is no key. Nothing where no door opened a request. Said by
 * authentication alone.
 *
 * The key the request being served presented stays until that request ends:
 * only a door replaces it. Code it runs may authenticate another request, and
 * what that one is says nothing of this one. Its key is taken only where
 * nothing is known of the caller yet, until this request's own answer: a route
 * open to visitors may hand a key it was given to authentication that way.
 */
export function requestAuthenticatedAs(
  request: Request,
  scope: AuthenticatedScope | null
): void {
  const held = requestsKey.getStore();
  if (held === undefined || (held.own === true && held.pin)) return;
  const own = presentsTheSame(request, held.request);
  const known = held.pin !== undefined || held.before !== undefined;
  if (!own && (scope === null || known)) return;
  held.pin = scope === null ? null : { scope };
  held.own = own;
}

/**
 * Whether two requests present the same caller: one request, a copy of it, or
 * one that carries the same credentials, which authenticate alike.
 */
function presentsTheSame(one: Request, other: Request): boolean {
  return (
    one === other ||
    (one.headers.get("authorization") === other.headers.get("authorization") &&
      readAccessTokenCookie(one) === readAccessTokenCookie(other))
  );
}

/**
 * The scope in force and whom it is for: the one pinned nearest, else the key
 * the request authenticated with. A request made from another that has not
 * authenticated yet is still held to the outer one's key.
 */
function currentPin(): CallerPin | undefined {
  const pinned = callerPin.getStore();
  if (pinned) return pinned;
  const held = requestsKey.getStore();
  if (held === undefined) return undefined;
  return held.pin === undefined ? held.before : (held.pin ?? undefined);
}

/**
 * Run `operation` with no caller scope pinned, as if no request were being
 * served. Internal: not part of any published entry point.
 *
 * DANGEROUS outside its four uses. Inside it, a call made for an API-key
 * request no longer inherits the key's narrowing: an access check that names
 * no scope reads none, so the call is judged by the user it names alone, and
 * a key that may do less than its owner is no longer held to less. The only
 * allowed uses are:
 *
 *   (a) running work exactly as its scheduled job runs it — a job that never
 *       has a request scope, such as the releases drain run by Publish now,
 *       or a data run's step, which has its starter's own scope put in force
 *       inside it;
 *   (b) evaluating a NAMED identity's grants, read-only — such as whether a
 *       release member's author may publish it — where the identity being
 *       judged is not the request's caller.
 *   (c) a read made as NO ONE, read-only — the public reader a published
 *       page's lists read through — which is the same for every visitor and
 *       must never be judged by the key of a request it happens to run in.
 *   (d) one read of an AI run's reader, read-only, made as the caller the
 *       run captured: a key's scope is passed with each read explicitly, so
 *       a session caller is never judged by the key of a request the run
 *       happens to be made inside. Each read alone, never the run around it.
 *
 * Never wrap a write made on the caller's behalf, or a check of the caller's
 * own authority, in it.
 */
export function runDetachedFromRequest<T>(operation: () => T): T {
  return callerPin.exit(() =>
    requestsKey.exit(() => requestCaller.exit(() => routeActor.exit(operation)))
  );
}

/**
 * Who an authenticated plugin route's request is, for attribution only: the
 * account it authenticated as, and the actor its writes are recorded under
 * (the API key itself when one was used).
 *
 * Separate from {@link RequestCaller} on purpose. That record also VOUCHES:
 * a service that finds one pinned skips its own access re-check, because the
 * REST route already ran the gate for the operation. A plugin route's
 * dispatcher ran no gate for the writes its handler goes on to make, so it
 * pins this instead, which says who is acting and decides nothing.
 */
export interface RouteActor {
  /** The account the request authenticated as: for an API key, its owner. */
  readonly userId: string;
  /** Who a write made as that account is recorded under. */
  readonly actor: RequestActor;
}

/**
 * Run `operation` with `actor` as the plugin route request's actor, or with
 * none. Always a new context, so a request reached while another is being
 * served never inherits the outer one's actor.
 */
export function runWithRouteActor<T>(
  actor: RouteActor | undefined,
  operation: () => T
): T {
  if (actor === undefined) return routeActor.exit(operation);
  return routeActor.run(actor, operation);
}

/**
 * The actor of the plugin route request being served, or of the data run step
 * being taken as its starter, if any. Nothing else sets it, so any other job,
 * a script and the Direct API answer `undefined`.
 */
export function currentRouteActor(): RouteActor | undefined {
  return routeActor.getStore();
}

/**
 * Run `operation` as the request `caller` authenticated, or as no one.
 *
 * Always runs a new context, `undefined` included: a request reached while
 * another is being handled is its own caller, never the outer request's.
 */
export function runWithRequestCaller<T>(
  caller: RequestCaller | undefined,
  operation: () => T
): T {
  return requestCaller.run(caller, operation);
}

/**
 * The authenticated caller of the REST request being dispatched, if any.
 *
 * Nothing outside a REST dispatch sets it, so a job, a script, the Direct API
 * and work detached from the request all answer `undefined`.
 */
export function currentRequestCaller(): RequestCaller | undefined {
  return requestCaller.getStore();
}

/**
 * The scope pinned for the request currently running, if any.
 *
 * Returns `undefined` where nothing pinned one — a job, the CLI, a direct
 * service call, or a transport that does not yet pin — so nothing acquires a
 * scope it was not given, and a caller that reads this falls back to resolving
 * grants from the account as it always did.
 */
export function currentCallerScope(): AuthenticatedScope | undefined {
  return currentPin()?.scope;
}

/**
 * The scope a call operates under: the one it was handed, or the one the
 * request pinned.
 *
 * Published as one function because two callers answering it separately is how
 * a gate and the check backing it up came to disagree: one resolved the
 * ambient scope and the other read only its argument, so a request whose scope
 * arrives through the store alone looked like an API key to the first and like
 * a session to the second — which is exactly when it matters.
 *
 * An explicit argument still wins, so a caller may narrow.
 *
 * `userId` is the account the call names. A key in force answers for the
 * account it is in force for. A call that names another account and passes no
 * scope is refused: the key and the person named may each do what the other
 * may not, and the call does not say which of them it is made as. That holds
 * beneath a trusted call too, whoever it names: what it sets going may be
 * steered by the key's request. Nobody is a visitor, whatever request the
 * call is made in.
 */
export function effectiveCallerScope(
  explicit: AuthenticatedScope | undefined,
  userId: string | null | undefined
): AuthenticatedScope | undefined {
  const answer = scopeInForce(explicit, userId);
  if (answer instanceof NextlyError) throw answer;
  return answer;
}

/**
 * The refusal {@link effectiveCallerScope} answers a call that names somebody
 * the key in force is not for, or `undefined` where it answers a scope. For
 * what is got ready before it is known whether a call is judged at all: a
 * trusted one may name anybody.
 */
export function refusedBesideKey(
  explicit: AuthenticatedScope | undefined,
  userId: string | null | undefined
): NextlyError | undefined {
  const answer = scopeInForce(explicit, userId);
  return answer instanceof NextlyError ? answer : undefined;
}

/** Why a call that names somebody the key in force is not for is refused. */
export const NAMES_ANOTHER_BESIDE_KEY =
  "call-names-another-person-inside-a-keys-request";

/** The one comparison: the scope a call is judged by, none, or its refusal. */
function scopeInForce(
  explicit: AuthenticatedScope | undefined,
  userId: string | null | undefined
): AuthenticatedScope | NextlyError | undefined {
  if (explicit !== undefined) return explicit;
  // A call made as a plugin-defined person is that person, not the API key
  // that authenticated the request around it: judged by the key's scope, a
  // person would act with the key's grants.
  if (currentPrincipal() !== null || !names(userId)) return undefined;
  const pin = currentPin();
  if (pin?.scope.actorType !== "apiKey") return pin?.scope;
  const madeFor = pin.userId ?? keyOfScope(pin.scope)?.ownerId;
  if (madeFor === String(userId)) return pin.scope;
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage:
      "In a request made with an API key, a call for somebody other than the key's owner passes the scope it is made with (authenticatedScope, or actor on the Direct API), or is trusted (overrideAccess: true, or as: \"system\" on a plugin's services).",
    logContext: { reason: NAMES_ANOTHER_BESIDE_KEY },
  });
}

/**
 * Who a change made with the key `scope` belongs to is recorded under: the
 * key by its id, as the request it authenticated names it where it did, with
 * the agent behind it. A scope that holds a person to less than they may do
 * (`personScope`) records that person. `undefined` for a scope that belongs to
 * neither.
 */
export function actorOfKey(
  scope: AuthenticatedScope | undefined
): RequestActor | undefined {
  const person = personOfScope(scope);
  if (person !== undefined) return person.actor;
  const id = keyOfScope(scope)?.keyId;
  if (id === undefined) return undefined;
  const requests = currentRouteActor()?.actor ?? currentRequestCaller()?.actor;
  return requests?.type === "apiKey" && requests.id === id
    ? requests
    : { type: "apiKey", id };
}

/**
 * The key a call naming `userId` and no key of its own is made with, by the
 * comparison {@link effectiveCallerScope} makes: `undefined` where the call
 * names nobody, where no key made the request, and for a plugin-defined
 * person; refused for somebody the key is not in force for.
 */
export function requestsKeyOf(
  userId: string | null | undefined
): AuthenticatedScope | undefined {
  if (!names(userId)) return undefined;
  const scope = effectiveCallerScope(undefined, userId);
  return scope?.actorType === "apiKey" ? scope : undefined;
}
