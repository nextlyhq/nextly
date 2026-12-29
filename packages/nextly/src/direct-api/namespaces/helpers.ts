/**
 * Direct API Namespace Helpers
 *
 * Pure utility functions shared by every namespace module. Contains config
 * merging, error conversion, ID/slug heuristics, and record-to-public-type
 * mappers. None of these helpers close over instance state — callers pass in
 * whatever they need (default config, raw record, etc.).
 *
 * @packageDocumentation
 */

import { runWithAccessMemo } from "../../auth/access/request-memo";
import { readsAsVisitor } from "../../auth/access/resolve-actor";
import {
  scopeHoldsSuperAdmin,
  type AuthenticatedScope,
  keyOfScope,
} from "../../auth/authenticated-scope";
import { actorOfKey, requestsKeyOf } from "../../auth/caller-scope";
import {
  authorizeCaller,
  authorizeCallerForAny,
  isErrorResponse,
  type AuthContext,
} from "../../auth/middleware";
import { toNextlyAuthError } from "../../auth/middleware/to-nextly-error";
import { refusedInsideNamedQuery } from "../../auth/named-query-scope";
import { runAsPrincipal } from "../../auth/principal-scope";
import type { RequestActor } from "../../auth/request-actor";
import { visitorReadsSystemResource } from "../../auth/resource-readable";
import type { SecurityActor } from "../../domains/auth/services/api-key-service";
import {
  builtInMarkOf,
  isAssignableRole,
} from "../../domains/auth/services/public-role";
import {
  roleChangeCallerFor,
  runAsRoleChangeCaller,
} from "../../domains/auth/services/role-change-caller";
import {
  SYSTEM_READ_POLICY,
  type RouteGrant,
} from "../../domains/auth/system-write-policy";
import { withCurrentLanguages } from "../../domains/i18n/configured-locales";
import { errorFromServiceEnvelope } from "../../errors/from-service-envelope";
import { NextlyError } from "../../errors/nextly-error";
import { assertRunnableAsPrincipal } from "../../plugins/principals/run-as";
import { withCurrentSchema } from "../../route-handler/schema-version";
import type { TrustBound } from "../../services/collections/trust-grant";
import type { RequestContext } from "../../shared/types/index";
import { guidedOnRefusal } from "../checked-by-default-guidance";
import type {
  DirectAPIConfig,
  FieldGroupDefinition,
  ListResult,
  Permission,
  Role,
  RunAsPrincipal,
  SingleDefinition,
  UserContext,
} from "../types/index";

/**
 * Merge operation-specific config with the Direct API's default config.
 *
 * Operation-level options win; defaults fill in the rest (e.g. `overrideAccess`
 * is `false`, checked, unless the call asks for trust with `true`).
 */
export function mergeConfig<T extends DirectAPIConfig>(
  defaultConfig: DirectAPIConfig,
  args: T
): T & DirectAPIConfig {
  return {
    ...defaultConfig,
    ...args,
  };
}

/**
 * Run one collection or Single operation as the caller it names.
 *
 * A call naming a plugin-defined person runs inside that person's frame
 * (`auth/principal-scope`), so every access decision, field rule and hook
 * the operation reaches sees the person, however many hops it takes to get
 * there. It runs under access rules: `overrideAccess` is set to `false`
 * for it, whatever the instance's default says, and a call that asks to skip
 * the rules, or that also names a staff user or an API key, is refused before
 * anything runs.
 *
 * A call naming no person opens a frame with none, so it never inherits the
 * person of an operation that set it going, such as a hook's own call.
 *
 * Async, so a refusal reaches the caller as a rejected promise like every
 * other failure of the operation, never as a throw from the call itself.
 */
export async function runAsCaller<
  A extends DirectAPIConfig & RunAsPrincipal,
  R,
>(
  defaultConfig: DirectAPIConfig,
  args: A,
  operation: (args: A) => Promise<R>
): Promise<R> {
  // The definitions follow the stored schema version first, as a REST
  // request's do, so a process that serves no requests still reads a field
  // added elsewhere (`withCurrentSchema`).
  // One language list for the whole call, as a REST request has: the list is
  // brought up to date first, so a process that serves no requests still sees
  // a language added elsewhere, and a change made while the call runs reaches
  // the next call rather than half of this one. A call made inside a request
  // or another call keeps that one's list.
  // One memo of access lookups for the call, so a list whose field rules ask
  // about the caller on every row looks the caller up once. A call made inside
  // a request shares that request's memo.
  // Inside a page builder named query's run, no call is made: the query
  // reads only through the reader it is handed, whose reads leave the frame.
  const refused = refusedInsideNamedQuery("a collection or Single operation");
  if (refused !== undefined) throw refused;
  // A refusal of a call that relied on the old trusted default says so
  // (`guidedOnRefusal`).
  return guidedOnRefusal(defaultConfig, [args], () =>
    withCurrentSchema(() =>
      withCurrentLanguages(() =>
        runWithAccessMemo(() =>
          runAsCallerInMemo(defaultConfig, args, operation)
        )
      )
    )
  );
}

/**
 * `namespace` with each of its methods run under one language list (`withCurrentLanguages`), and
 * on definitions that follow the stored schema version (`withCurrentSchema`), as `runAsCaller`
 * runs a collection or Single call: for a namespace whose calls reach content
 * without passing through `runAsCaller`, such as a form submission or a field group's change.
 */
export function withLanguagesPinned<N extends object>(
  namespace: N,
  guidedBy?: DirectAPIConfig
): N {
  const members: [string, unknown][] = Object.entries(namespace);
  return Object.fromEntries(
    members.map(([name, member]) => [
      name,
      // A namespace inside a namespace (`media.folders`) is pinned the same way.
      isPlainNamespace(member)
        ? withLanguagesPinned(member, guidedBy)
        : typeof member === "function"
          ? (...args: unknown[]) => {
              // Every method of these namespaces returns a promise; wrapped, a value one returned
              // directly still reaches the caller as a resolved promise.
              const run = () =>
                withCurrentSchema(() =>
                  withCurrentLanguages(() =>
                    Promise.resolve(member.apply(namespace, args))
                  )
                );
              // A namespace the access default judges is handed its
              // instance's defaults, so a refusal of a call that relied on the
              // old trusted default says so (`guidedOnRefusal`).
              return guidedBy ? guidedOnRefusal(guidedBy, args, run) : run();
            }
          : member,
    ])
  ) as N;
}

/** Whether `value` is a plain object of methods, as a namespace inside a namespace is. */
function isPlainNamespace(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function runAsCallerInMemo<A extends DirectAPIConfig & RunAsPrincipal, R>(
  defaultConfig: DirectAPIConfig,
  args: A,
  operation: (args: A) => Promise<R>
): Promise<R> {
  const { principal } = args;
  if (principal === undefined) {
    return runAsPrincipal(null, () => operation(args));
  }
  return runAsPrincipal(principal, () => {
    // Checked inside the person's frame so the options read through
    // `mergeConfig` like any operation's. Nothing has run when it refuses.
    const config = mergeConfig(defaultConfig, args);
    assertRunnableAsPrincipal(principal, {
      user: config.user,
      fieldAccessUser: config.fieldAccessUser,
      actor: config.actor,
      // The call's own bound, not an instance default: a bound narrows an
      // override, and a person's call has none for it to narrow.
      trusted: args.trusted,
      // The call's own setting, never the instance's default, which a call
      // made as a person replaces rather than asks for.
      overrideAccess: args.overrideAccess,
      // Only `find` and `count` take it; read off the call itself, since no
      // config supplies it.
      frameworkFilter: (args as { frameworkFilter?: unknown }).frameworkFilter,
    });
    return operation({ ...args, overrideAccess: false });
  });
}

/**
 * The acting identity a Direct API call carries, if it carries one.
 *
 * `DirectAPIConfig.user` is how a caller says who this operation is for --
 * required by a checked call to a system resource, and available whenever the
 * caller knows. Forwarding it is what lets a write through this API be
 * attributed like a write through the admin, instead of the trail silently
 * covering one supported surface and not the other.
 *
 * Absent means absent: a call that names nobody records nothing, rather than
 * being attributed to a placeholder. Per-operation config wins over the
 * instance default, matching `mergeConfig`, so a single call can act as
 * someone without reconfiguring the instance.
 *
 * An API key is recorded AS a key, never as its owner. A key carries the
 * owner's `user` so the operation can be authorized, and reading that as the
 * acting identity would put a person's name against a write they did not make
 * -- which is worse than an absent entry, because it is a plausible one. The
 * key's own id goes with it where authentication made the scope. One built by
 * hand belongs to no key, so the entry carries the type alone:
 * `RequestActor.id` is optional precisely so an actor can be named less
 * precisely rather than wrongly.
 */
export function directApiActor(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): RequestActor | undefined {
  // Read as the access check reads the call (`suppliedByCall`): a call naming a
  // user without a key is that person, not the instance's key, so the record
  // names whoever the check judged.
  const access = callAccess(defaultConfig, args);
  if (access.authenticatedScope?.actorType === "apiKey") {
    return keyActor(access.authenticatedScope);
  }

  const id = access.user?.id;
  return id ? { type: "user", id } : undefined;
}

/** A key as the actor of a change: by its id, where its scope belongs to one. */
const keyActor = (scope: AuthenticatedScope): RequestActor =>
  actorOfKey(scope) ?? { type: "apiKey" };

/**
 * Every option of a Direct API call that says who is calling, under which
 * key, as which plugin person or account, with which roles, or with what
 * trust: the keys `accessOptions` and `suppliedByCall` read for a call's
 * access, and those a namespace reads for the account it acts for
 * (`principal`, `userId`, `userRoles`, `apiKeyId`, `authenticatedScope`),
 * which it reads only through `ownCallerOption`. The one list of them: a
 * handle that names its caller itself refuses a call carrying any of these.
 *
 * @experimental
 */
export const CALLER_OPTION_KEYS = Object.freeze([
  "user",
  "overrideAccess",
  "enforceFieldAccess",
  "fieldAccessUser",
  "trusted",
  "actor",
  "request",
  "principal",
  "userId",
  "userRoles",
  "apiKeyId",
  "authenticatedScope",
] as const);

/** One of the options that carry a caller (`CALLER_OPTION_KEYS`). */
export type CallerOptionKey = (typeof CALLER_OPTION_KEYS)[number];

/**
 * Whether a call gives `key`, one of the options that carry a caller, as its
 * OWN key, and its value. The one way a namespace reads such an option off a
 * call's arguments: a key the call inherits from a prototype is not the
 * call's, so it is never taken for the caller, and a key not in the list
 * can't be read this way at all.
 *
 * @experimental
 */
export function ownCallerOption<
  A extends object,
  K extends CallerOptionKey & keyof A,
>(
  args: A,
  key: K
): { readonly given: boolean; readonly value: A[K] | undefined } {
  return Object.hasOwn(args, key)
    ? { given: true, value: args[key] }
    : { given: false, value: undefined };
}

/**
 * Every field a service needs to decide whether this caller may see a row.
 */
export interface AccessOptions {
  user?: UserContext;
  overrideAccess?: boolean;
  enforceFieldAccess?: boolean;
  fieldAccessUser?: UserContext;
  trusted?: TrustBound;
  authenticatedScope?: AuthenticatedScope;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
}

/**
 * The access-bearing fields of a Direct API call, as one spreadable object.
 *
 * `user` says WHO is calling; `authenticatedScope` says what kind of caller and
 * which grants the API KEY itself carries, which is what stops an update-only
 * key from reading on the strength of its owner's permissions. The two travel
 * together because a service that receives one without the other judges a
 * scoped key by its owner — the exact leak this exists to close.
 *
 * `overrideAccess` grants the bypass, `trusted` bounds it per RELATED
 * collection as relationships are expanded, and `enforceFieldAccess` takes back
 * the half of it that governs field rules. They belong in one object for the
 * same reason as the pair above: a flag separated from the bounds that narrow
 * it is how an option ends up honoured by some operations and not others, and
 * an expansion that receives the grant without the bound reads every populated
 * target trusted — including drafts, into a page that may be pre-rendered.
 * `enforceFieldAccess` travels here for the sharper version of that: an
 * operation that forwarded the override and dropped it would hand back exactly
 * the field bypass the caller asked to keep enforced.
 *
 * Spread this rather than listing the fields inline: an operation that forwards
 * `user` but not `authenticatedScope` compiles, runs, and silently authorizes
 * the key as its owner. `access-options-seam.test.ts` fails the build if a
 * namespace hand-writes them instead.
 */
export function accessOptions(config: DirectAPIConfig): AccessOptions {
  return {
    user: config.user,
    overrideAccess: config.overrideAccess,
    enforceFieldAccess: config.enforceFieldAccess,
    fieldAccessUser: config.fieldAccessUser,
    trusted: config.trusted,
    // A scope of another kind names no key, and the call is the person's.
    authenticatedScope: isKeys(config.actor) ? config.actor : undefined,
    request: config.request,
  };
}

/**
 * What a call supplies over the instance's defaults, as one credential.
 *
 * A call that passes `overrideAccess: undefined` keeps the instance's setting:
 * `mergeConfig` is a spread and a present-but-undefined key wins it, which
 * would otherwise erase an instance's `false` and quietly restore trust.
 *
 * `user` and the key scope `actor` are one credential. A call that names a
 * user without naming a key is made as that person, not under the instance's
 * key: keeping the instance's scope while swapping the user would authorize
 * the call by grants that were never the new user's. A call that names
 * `user: undefined` names nobody, and is refused. A call that forwards an
 * `actor` it has none for names no key, as one that leaves it out.
 */
export function suppliedByCall(args: DirectAPIConfig): DirectAPIConfig {
  const supplied: DirectAPIConfig = { ...args };
  if (supplied.overrideAccess === undefined) delete supplied.overrideAccess;
  if (supplied.actor === undefined || supplied.actor === null) {
    delete supplied.actor;
  }
  if ("user" in args && !("actor" in supplied)) supplied.actor = undefined;
  return supplied;
}

/**
 * Who a call is made as, over the instance's defaults: the one place a
 * namespace reads its caller from.
 *
 * A call that names a key, its own or the instance's, is that key's. A checked
 * call that names a person and no key, inside a request an API key made, is the
 * request's key where the person is its owner, and is refused where it is
 * somebody else ({@link requestsKeyOf}). Any other call is the person's it
 * names, and a trusted one is left as it is.
 */
export function callAccess(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): AccessOptions {
  return contentAccess(mergeConfig(defaultConfig, suppliedByCall(args)));
}

/**
 * What a call on content is made as, over the config it was merged into: its
 * access with the request's key where that key decides, so everything the
 * service reads beside the entry (its relations, who may publish it) is asked
 * of that key and not of the person who owns it.
 */
export function contentAccess(config: DirectAPIConfig): AccessOptions {
  const access = accessOptions(config);
  if (access.overrideAccess === true || access.authenticatedScope) {
    return access;
  }
  const key = requestsKeyOf(access.user?.id);
  return key === undefined ? access : { ...access, authenticatedScope: key };
}

/** {@link contentAccess} of a write, and the key it is recorded under, if one makes it. */
export function writeAccess(
  config: DirectAPIConfig
): AccessOptions & { actor?: RequestActor } {
  const access = contentAccess(config);
  const actor =
    access.overrideAccess === true
      ? undefined
      : actorOfKey(access.authenticatedScope);
  return actor === undefined ? access : { ...access, actor };
}

/** Whether a scope is an API key's; one of another kind names no key. */
function isKeys(scope: AuthenticatedScope | null | undefined): boolean {
  return scope?.actorType === "apiKey";
}

/**
 * The id of the key a call is made with where the request's own key decides,
 * for an operation that names the key beside its scope. `undefined` where the
 * call or the instance names a key, whose id the call gives itself.
 */
export function requestsKeyIdFor(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): string | undefined {
  if (isKeys(mergeConfig(defaultConfig, suppliedByCall(args)).actor)) {
    return undefined;
  }
  return keyOfScope(callAccess(defaultConfig, args).authenticatedScope)?.keyId;
}

/**
 * The caller as the REST routes see one: a person signed in, or an API key
 * judged by its own grants rather than its owner's.
 *
 * A key carries its whole scope, as REST's authenticated caller does: its
 * permissions, the grant rows behind them and its OWN role slugs, never its
 * owner's, since a rule may decide on a role. The inverse of
 * `apiKeyScopeFrom`, so the scope a call names is the scope it is judged by.
 */
function asRouteCaller(userId: string, access: AccessOptions): AuthContext {
  const scope = access.authenticatedScope;
  if (scope?.actorType === "apiKey") {
    return {
      userId,
      authMethod: "api-key",
      permissions: [...scope.permissions],
      ...(scope.grants ? { grants: scope.grants } : {}),
      roles: [...(scope.roles ?? [])],
      // Only a scope authentication made for a super-admin's full-access key
      // carries that authority; one built by hand or narrowed carries none.
      keyHoldsSuperAdmin: scopeHoldsSuperAdmin(scope),
    };
  }
  return {
    userId,
    authMethod: "session",
    permissions: [],
    roles: access.user?.roles ?? [],
  };
}

/**
 * The caller a checked operation on a system resource is made as, or `null`
 * for a trusted one.
 *
 * Checked unless the call, over the instance's defaults, says
 * `overrideAccess: true`. Read through `accessOptions`, so the identity and
 * the key scope travel together as they do at every other namespace. A checked
 * call names who it is for, as a REST request must be signed in, so one that
 * names nobody is refused here.
 *
 * Takes the defaults rather than a namespace's context, so a plugin service
 * that resolves its own options asks the same question.
 */
export function checkedCaller(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): AuthContext | null {
  const access = callAccess(defaultConfig, args);
  if (access.overrideAccess === true) return null;

  const userId = access.user?.id;
  if (!userId) {
    throw NextlyError.authRequired({
      logContext: { reason: "checked-direct-api-call-names-no-user" },
    });
  }
  return asRouteCaller(userId, access);
}

// What a write asks, declared with the policy that says which write asks what.
export type { RouteGrant };

/**
 * The key scope a call is checked with, read as `checkedCaller` reads it
 * ({@link callAccess}). A write runs what it sets going under this, so a
 * handler it starts cannot use grants the call gave up.
 */
export function checkedScope(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): AuthenticatedScope | undefined {
  return callAccess(defaultConfig, args).authenticatedScope;
}

/**
 * The refusal of a call that names another key than the one its scope was made
 * for, as a key that no longer stands is refused: the caller is told nothing
 * of either key, and which two they were is for the record.
 */
export function anotherKeyNamed(call: {
  /** What the record says was refused. */
  readonly reason: string;
  readonly userId: string;
  /** The id the call gave. */
  readonly named: string;
  /** The key the scope was made for; `undefined` for a scope made for none. */
  readonly madeFor: string | undefined;
}): NextlyError {
  return NextlyError.authRequired({
    logContext: {
      reason: call.reason,
      cause: "key-mismatch",
      userId: call.userId,
      apiKeyId: call.named,
      ...(call.madeFor === undefined ? {} : { scopeKeyId: call.madeFor }),
    },
  });
}

/**
 * The key a call judged by `scope` is recorded as. A scope authentication made
 * for a key, whole or narrowed, says which key it is, and an id given beside it
 * has to name that one: recorded as another, a call would be judged by one key
 * and written down as the next. Beside a scope built by hand, which says
 * nothing of a key, the id given is the key.
 *
 * @throws NextlyError (`AUTH_REQUIRED`) for an id that names another key.
 */
export function keyRecordedFor(
  scope: AuthenticatedScope | undefined,
  named: string | undefined,
  call: { readonly reason: string; readonly userId: string }
): string | undefined {
  const madeFor = keyOfScope(scope)?.keyId;
  if (madeFor === undefined) return named;
  if (named !== undefined && named !== madeFor) {
    throw anotherKeyNamed({ ...call, named, madeFor });
  }
  return madeFor;
}

/**
 * Whether `caller` holds `grant`, asked of the decision the REST route asks,
 * so one caller gets one answer through either door: `authorizeCaller` (the
 * `requirePermission` decision) for one permission, `authorizeCallerForAny`
 * (`requireAnyPermission`'s) for any of several. A refusal is FORBIDDEN.
 */
export async function authorizeChecked(
  caller: AuthContext,
  grant: RouteGrant
): Promise<void> {
  const decision =
    "anyOf" in grant
      ? await authorizeCallerForAny(caller, [...grant.anyOf], grant.names)
      : await authorizeCaller(caller, grant.action, grant.resource);
  // Converting records the refusal: a Direct API call has no route boundary
  // to log the refusal it throws.
  if (isErrorResponse(decision)) throw toNextlyAuthError(decision);
}

/**
 * The check a write to a system resource runs first, before any work: nothing
 * for a trusted call, and for a checked one the caller's `grant`, refused as
 * REST refuses it. Returns the checked caller, or `null` for a trusted call.
 */
export async function checkWrite(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig,
  grant: RouteGrant
): Promise<AuthContext | null> {
  const caller = checkedCaller(defaultConfig, args);
  if (caller) await authorizeChecked(caller, grant);
  return caller;
}

/**
 * The check a read of a system resource runs first: a write's, asked with the
 * grant REST's read route asks, so a checked read is refused before anything
 * is read and a trusted one is untouched.
 */
export const checkRead = checkWrite;

/**
 * The check an account's own routes run, as REST's `/api/me` routes ask it: a
 * person acting on their own account needs only to be named, as a signed-in
 * caller of `/api/me` needs only a session; another account takes `grant`,
 * and so does every call made under an API key, its maker's own account
 * included, as REST asks of a key there. Nothing for a trusted call.
 */
export async function checkOwnAccountOr(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig,
  userId: string,
  grant: RouteGrant
): Promise<void> {
  const caller = checkedCaller(defaultConfig, args);
  if (!caller) return;
  const ownSession =
    caller.authMethod === "session" && caller.userId === userId;
  if (!ownSession) await authorizeChecked(caller, grant);
}

/**
 * The check a read of media runs first. A checked call naming no user and no
 * key is a visitor's: judged by the one decision with the Public role's grants
 * (`read-media`), as REST's media routes judge a request with no credential,
 * and refused as a call naming nobody is, since signing in could grant it.
 * Any other call is checked as {@link checkRead} checks it.
 */
export async function checkMediaRead(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): Promise<void> {
  const access = callAccess(defaultConfig, args);
  if (
    access.overrideAccess === false &&
    access.authenticatedScope === undefined &&
    readsAsVisitor({ overrideAccess: false, user: access.user?.id })
  ) {
    const { resource } = SYSTEM_READ_POLICY.media.read;
    if (await visitorReadsSystemResource(resource)) return;
    throw NextlyError.authRequired({
      logContext: { reason: "visitor-lacks-read-media" },
    });
  }
  await checkRead(defaultConfig, args, SYSTEM_READ_POLICY.media.read);
}

/**
 * A write that may change who holds which role, run as REST runs it: checked
 * first, when the call asks to be, and then as its caller for the rule on
 * granting super-admin, which only a super-admin person passes and an API key
 * never does. A trusted call runs as trusted server code, which that rule
 * allows.
 */
export async function checkedRoleChange<T>(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig,
  grant: RouteGrant,
  write: () => Promise<T>
): Promise<T> {
  const caller = await checkWrite(defaultConfig, args, grant);
  if (!caller) return write();
  return runAsRoleChangeCaller(roleChangeCallerFor(caller), write);
}

/**
 * The same three fields, for one namespace operation calling another.
 *
 * A nested Direct API call re-enters `mergeConfig`, so anything the caller
 * leaves out is filled from the instance defaults, which may be trusted (an
 * instance of one's own built with `overrideAccess: true`). An operation that
 * omits these does not inherit the caller's restrictions, it discards them: a
 * key scoped to update a row could update it under its own grants and then
 * read the result back with access checks off entirely, past field redaction
 * it was never allowed to see.
 *
 * Distinct from `accessOptions` because the boundary is different. A service
 * takes the caller's scope as `authenticatedScope`; a Direct API operation
 * takes it as `actor` and translates it itself.
 */
export function callerAccess(
  config: DirectAPIConfig & RunAsPrincipal
): Pick<
  DirectAPIConfig & RunAsPrincipal,
  | "user"
  | "overrideAccess"
  | "enforceFieldAccess"
  | "fieldAccessUser"
  | "trusted"
  | "actor"
  | "request"
  | "principal"
> {
  return {
    user: config.user,
    // A nested call opens its own frame from what it is handed, so the person
    // travels with it: dropped, the readback of a person's write would run as
    // nobody, and a rule-less collection admits nobody to its public default.
    principal: config.principal,
    overrideAccess: config.overrideAccess,
    // Carried for the same reason as `trusted` below: a nested call that omits
    // it re-enters `mergeConfig` and takes the instance default, which is
    // absent — so the caller's request to keep field rules enforced would be
    // silently traded back for the full bypass.
    enforceFieldAccess: config.enforceFieldAccess,
    fieldAccessUser: config.fieldAccessUser,
    // The bound travels with the grant here for the same reason it does in
    // `accessOptions`, and the stakes are higher: a nested call that omits it
    // re-enters `mergeConfig` and takes the INSTANCE default, so the caller's
    // bound is not merely lost — it is replaced by an unbounded override.
    trusted: config.trusted,
    actor: config.actor,
    // Same reason again, one field over: a nested read that omits it re-enters
    // `mergeConfig` and takes the INSTANCE default, so a readback would be
    // classified differently from the write it is reading back -- background
    // work beside a visitor's write, in one operation.
    request: config.request,
  };
}

/**
 * Build a RequestContext for downstream services from a Direct API call.
 *
 * Maps the narrow `DirectAPIConfig.user` shape to the richer `RequestContext`
 * expected by service-layer methods, supplying safe defaults for fields that
 * aren't available in a Direct API context.
 */
export function createRequestContext(args: DirectAPIConfig): RequestContext {
  if (!args.user) {
    return { locale: args.locale };
  }

  return {
    user: {
      id: args.user.id,
      // Preserve the caller's real email so email-based access rules match.
      email: typeof args.user.email === "string" ? args.user.email : "",
      role: args.user.role ?? "user",
      permissions: [],
    },
    locale: args.locale,
  };
}

/**
 * Shape of a generic service result used by the Direct API error converter.
 */
export interface ServiceResultLike {
  success: boolean;
  statusCode: number;
  /**
   * Canonical `NextlyError` code carried by envelopes that originate from a
   * NextlyError. Preferred over the status-derived fallback because one
   * status can cover several codes (409 is both DUPLICATE and CONFLICT).
   */
  code?: string;
  message: string;
  /** Translation key for the public message, when the thrower set one. */
  messageKey?: string;
  /** The error's own public data -- a rate limit's retry interval, and such. */
  publicData?: unknown;
  data: unknown;
  errors?: Array<{ path: string; code: string; message: string }>;
}

/**
 * Convert a failed service-layer result into a `NextlyError`.
 */
export function createErrorFromResult(result: ServiceResultLike): NextlyError {
  // The shared converter, so a Direct API caller and a REST caller are handed
  // the same error for the same failure. Its code-keyed rebuild carries the
  // message key and public data that this boundary used to drop.
  //
  // The rebuilt error is right for the caller and blind for whoever debugs it:
  // the driver error underneath and the identifiers the thrower attached were
  // dropped on the way through the public envelope. The converter chains the
  // original back on as `cause` by reading it off the envelope, and the spread
  // below is what carries it there — it is an enumerable own property, so it
  // survives into the object handed over. The converter also copies the
  // original's `logContext` under the keys given here, since a cause reaches
  // the log as its name, message and stack only.
  return errorFromServiceEnvelope(result, {
    // The service's own text, kept for the operator. A code-less failure now
    // answers with a generic sentence, because its message may be a raw
    // exception's; withholding it from the caller is the point, and discarding
    // it as well would make exactly those failures undiagnosable.
    legacyMessage: result.message,
    ...(result.data !== undefined && result.data !== null
      ? { resultData: result.data }
      : {}),
  });
}

/**
 * Shape of a failed single-entry service result.
 */
export interface SingleResultLike {
  success: boolean;
  statusCode: number;
  /** Canonical `NextlyError` code, when the envelope came from one. */
  code?: string;
  message?: string;
  /** Translation key for the public message. */
  messageKey?: string;
  /** The error's own public data -- a rate limit's retry interval, and such. */
  publicData?: unknown;
  errors?: Array<{ field?: string; code?: string; message: string }>;
}

/**
 * Convert a failed single-entry service result into a `NextlyError`.
 */
export function createErrorFromSingleResult(
  result: SingleResultLike
): NextlyError {
  const message =
    result.message ||
    result.errors?.map(e => e.message).join(", ") ||
    "Operation failed";

  // The shared converter, so a Single failure reaches a Direct API caller as
  // the same error a REST caller gets. Rebuilding from status alone dropped the
  // message key and the public data -- a rate limit's retry interval among it.
  return errorFromServiceEnvelope(
    {
      ...result,
      message,
      // Normalised to the canonical shape; SingleResult still emits `{field}`.
      errors: result.errors?.map(e => ({
        path: e.field,
        // The per-field reason travels with the issue; dropping it here would
        // have the converter substitute a generic one.
        code: e.code,
        message: e.message,
      })),
    },
    // The NORMALISED message, not `result.message`. A Single failure may omit
    // the top-level one and carry per-field `errors` instead, in which case the
    // text above is synthesised from them -- and that synthesised text is what
    // the converter replaces with a generic sentence for a non-validation
    // status. Logging the raw field would record `undefined` in exactly the
    // case where the caller's text was withheld.
    { legacyMessage: message }
  );
}

/**
 * Returns `true` when the thrown value represents a "not found" outcome.
 *
 * Used to honor the `disableErrors` flag on find operations so callers get
 * `null` instead of an exception. Uses the canonical type guard so the check
 * survives package-boundary identity issues (when one consumer's NextlyError
 * is a different module instance from ours, instanceof returns false).
 */
export function isNotFoundError(error: unknown): boolean {
  return NextlyError.isNotFound(error);
}

/**
 * Heuristic test: does this string look like an ID (UUID, numeric, or CUID)
 * rather than a slug? Used by forms to decide whether to resolve by slug first.
 */
export function looksLikeId(value: string): boolean {
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value
    )
  ) {
    return true;
  }

  if (/^\d+$/.test(value)) {
    return true;
  }

  if (/^c[a-z0-9]{24,}$/i.test(value)) {
    return true;
  }

  return false;
}

/**
 * Shape of a raw role record as returned by the service layer.
 *
 * SQLite stores booleans as `0`/`1`, so `isSystem` can be either `boolean` or
 * `number`; the mapper normalizes it to `boolean`.
 */
export interface RawRoleRecord {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  level: number;
  isSystem: boolean | number;
}

/**
 * Normalize a raw role record from the service layer into the public `Role` type.
 */
export function mapRole(role: RawRoleRecord): Role {
  return {
    id: role.id,
    name: role.name,
    slug: role.slug,
    description: role.description ?? null,
    level: role.level,
    isSystem: Boolean(role.isSystem),
    // Derived here rather than carried from the read, so a role a create or
    // update returns says it as a listed one does.
    assignable: isAssignableRole(role),
    ...builtInMarkOf(role),
  };
}

/**
 * Shape of a raw permission record as returned by the service layer.
 */
export interface RawPermissionRecord {
  id: string;
  name: string;
  slug: string;
  action: string;
  resource: string;
  description?: string | null;
}

/**
 * Normalize a raw permission record from the service layer into the public
 * `Permission` type.
 */
export function mapPermission(perm: RawPermissionRecord): Permission {
  return {
    id: perm.id,
    name: perm.name,
    slug: perm.slug,
    action: perm.action,
    resource: perm.resource,
    description: perm.description ?? null,
  };
}

/**
 * Shape of a raw field group record as returned by the registry service.
 */
export interface RawFieldGroupRecord {
  id: string;
  slug: string;
  label: string;
  tableName: string;
  description?: string | null;
  fields: unknown;
  admin?: unknown;
  source: string;
  locked: boolean;
  configPath?: string | null;
  schemaHash: string;
  schemaVersion: number;
  migrationStatus: string;
  lastMigrationId?: string | null;
  createdBy?: string | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Optional here and REQUIRED on the mapped definition, deliberately.
   *
   * The registry's own record type declares it non-optional, but this shape also describes rows
   * read back from databases created before the column existed, where the driver returns nothing
   * for it. The mapper collapses both to a boolean, so the public type can promise one.
   */
  localized?: boolean | null;
}

/**
 * Normalize a raw field group record into the public `FieldGroupDefinition` type.
 */
export function mapFieldGroupRecord(
  record: RawFieldGroupRecord
): FieldGroupDefinition {
  return {
    id: record.id,
    slug: record.slug,
    label: record.label,
    tableName: record.tableName,
    description: record.description ?? undefined,
    fields: (Array.isArray(record.fields) ? record.fields : []) as Record<
      string,
      unknown
    >[],
    admin: record.admin as FieldGroupDefinition["admin"],
    // The dialect's storage is already decided elsewhere: the registry's row mapper normalises the
    // integer MySQL and SQLite hold to a boolean, so nothing here re-derives that. This only
    // collapses the optional declaration above, and absent reads false — the shape a row predating
    // the column actually describes.
    localized: record.localized === true,
    source: record.source as FieldGroupDefinition["source"],
    locked: record.locked,
    configPath: record.configPath ?? undefined,
    schemaHash: record.schemaHash,
    schemaVersion: record.schemaVersion,
    migrationStatus:
      record.migrationStatus as FieldGroupDefinition["migrationStatus"],
    lastMigrationId: record.lastMigrationId ?? undefined,
    createdBy: record.createdBy ?? undefined,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * Shape of a raw single (global) record as returned by the single registry.
 */
export interface RawSingleRecord {
  id: string;
  slug: string;
  label: string;
  tableName: string;
  fields: unknown;
  source: string;
  locked: boolean;
  configPath?: string | null;
  schemaHash: string;
  schemaVersion: number;
  migrationStatus: string;
  lastMigrationId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Normalize a raw single (global) record into the public `SingleDefinition` type.
 */
export function mapSingleRecord(record: RawSingleRecord): SingleDefinition {
  return {
    id: record.id,
    slug: record.slug,
    label: record.label,
    tableName: record.tableName,
    fields: (Array.isArray(record.fields) ? record.fields : []) as Record<
      string,
      unknown
    >[],
    source: record.source as SingleDefinition["source"],
    locked: record.locked,
    configPath: record.configPath ?? undefined,
    schemaHash: record.schemaHash,
    schemaVersion: record.schemaVersion,
    migrationStatus:
      record.migrationStatus as SingleDefinition["migrationStatus"],
    lastMigrationId: record.lastMigrationId ?? undefined,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * Shape of a service-layer paginated result used by several namespaces.
 */
export interface PaginatedServiceResult<T> {
  data: T[];
  pagination: { total: number };
}

/**
 * Map a service-layer `{ data, pagination }` tuple into the canonical
 * Direct API `ListResult<T>` shape (`{ items, meta }`).
 *
 * that returned Payload's `{ docs, totalDocs, ... }` shape. The service
 * layer's `pagination.total` maps to `meta.total`; `meta.limit` is the
 * caller-supplied page size, and `meta.totalPages` is recomputed here so
 * we never hand back `0` (clamps to 1 minimum, matching the wire-side
 * `respondList` calculation).
 */
export function toListResult<T>(
  result: PaginatedServiceResult<T>,
  limit: number,
  page: number
): ListResult<T> {
  const total = result.pagination.total;
  // Clamp totalPages to 1 minimum so an empty page-1 result still has a
  // sensible page count (matches wire-side `respondList` behavior).
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return {
    items: result.data,
    meta: {
      total,
      page,
      limit,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}

/**
 * Map an in-memory array into a canonical `ListResult<T>` envelope,
 * slicing the array according to the requested `limit` / `page`.
 *
 * Used by namespaces whose service layer does not natively paginate
 * (emailProviders, emailTemplates, userFields).
 */
export function sliceListResult<T>(
  items: T[],
  limit: number | undefined,
  page: number | undefined
): ListResult<T> {
  const effectiveLimit = limit ?? items.length;
  const effectivePage = page ?? 1;
  const start = (effectivePage - 1) * effectiveLimit;
  const paged = items.slice(start, start + effectiveLimit);
  const total = items.length;
  const totalPages =
    effectiveLimit > 0 ? Math.max(1, Math.ceil(total / effectiveLimit)) : 1;

  return {
    items: paged,
    meta: {
      total,
      page: effectivePage,
      limit: effectiveLimit,
      totalPages,
      hasNext: effectivePage < totalPages,
      hasPrev: effectivePage > 1,
    },
  };
}

/**
 * Build a per-collection mutation message string (e.g. `"Posts created."`).
 * Centralized so every namespace that returns `MutationResult` produces a
 * consistent, capitalized, full-sentence value.
 */
export function buildMutationMessage(
  collection: string,
  verb: "created" | "updated" | "deleted" | "duplicated"
): string {
  const noun = collection.charAt(0).toUpperCase() + collection.slice(1);
  return `${noun} ${verb}.`;
}

/**
 * Who a Direct API change is recorded as made by, for its security row: the
 * call's user over the instance's default, read as {@link checkedCaller}
 * reads them, so the row names who the call is authorized as. As a key, by
 * that user as its maker, when the effective scope is a key's; a call naming
 * a user without a key drops the instance's key scope, as it does for its
 * authorization. The key's id goes with it where the scope belongs to one. No
 * user, from the call or the instance, or one cleared by the call: null,
 * recorded as trusted server code's.
 */
export function directApiSecurityActor(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): SecurityActor | null {
  const access = callAccess(defaultConfig, args);
  const id = access.user?.id;
  if (id === undefined || id === null || String(id) === "") return null;
  const userId = String(id);
  return {
    userId,
    actor:
      access.authenticatedScope?.actorType === "apiKey"
        ? keyActor(access.authenticatedScope)
        : { type: "user", id: userId },
  };
}
