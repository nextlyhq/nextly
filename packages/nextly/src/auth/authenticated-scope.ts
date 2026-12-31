/**
 * A scoped API key is authorized on ITS OWN stamped grants, not its owner's.
 *
 * The route middleware authenticates an API-key request and stamps the key's
 * scoped permission list on the dispatcher params. A service-side access re-check
 * (for example the publish/unpublish transition gate, which the route never
 * authorized because it only saw the write as `update`) must judge the key on
 * that stamped scope. Resolving the permission from the key OWNER's `userId`
 * instead — as the ordinary RBAC path does — would let an update-only key issued
 * by a publisher publish, and deny a publish-scoped key issued by a non-publisher.
 * This mirrors `auth/entity-read-access.ts` (`canReadEntity`) for the write side.
 *
 * @module auth/authenticated-scope
 */

import { sharedAcrossCopies } from "../shared/lib/shared-across-copies";
import { consoleLogger } from "../shared/types";

import { onceForRequest, onceForRequestAbout } from "./access/request-memo";
import type { RequestActor, RequestActorType } from "./request-actor";
import {
  SESSION_CUTOFF_SECONDS,
  SESSION_STANDING_TTL_MS,
} from "./session/session-standing";

/**
 * One permission the caller holds, as the row it was resolved from.
 *
 * A permission is spelled one way wherever a developer reads or writes it:
 * the STORED slug (`read-posts`), which the database, the admin's permission
 * matrix, a route's `requiredPermission` and every access rule use.
 *
 * The row carries the slug with the action and resource it grants, so every
 * view of a grant is DERIVED from it rather than stored beside it. Storing them side by side is what let a
 * handler narrow one and leave the other holding the grant it had just given
 * up — the field gate reads the rule's list and has no coarse check standing
 * in front of it, so the narrowing was silently undone.
 *
 * The slug cannot be recomputed from the other two: `RolePermissionService`
 * supports a deliberately custom one (`manage-api-keys`, on action `update`),
 * so it is carried rather than derived.
 */
export interface GrantedPermission {
  /** As stored: what an access rule is handed. */
  readonly slug: string;
  readonly action: string;
  readonly resource: string;
}

/**
 * The authenticated caller's scope, as a service access check needs it.
 *
 * Only meaningful when `actorType` is `apiKey`; a session or system caller
 * carries none here and resolves its grants the normal way.
 *
 * Build one with {@link apiKeyScope} and narrow it with {@link narrowScope}.
 * Both freeze what they return, so a scope cannot be edited in place — the two
 * spellings would then disagree, and only one of them guards any given gate.
 */
export interface AuthenticatedScope {
  actorType: RequestActorType;
  /**
   * The caller's grants in the STORED spelling (`read-posts`).
   *
   * DERIVED from {@link grants}. Kept as its own field because it is what a
   * plugin reads and what an access rule is handed. A check asks the rows.
   */
  readonly permissions: readonly string[];
  /**
   * The permission rows the key holds, which every check asks by action and
   * resource. A scope without them holds nothing; see {@link scopeGrants}.
   */
  readonly grants?: readonly GrantedPermission[];
  /**
   * The key's OWN resolved role slugs, when authentication resolved them.
   *
   * A code-defined rule may decide on a role rather than a permission —
   * `create: ({ roles }) => roles.includes("editor")` — and the user object
   * reaching that rule names the key's OWNER. Judging a role-based key on the
   * owner's roles is the same defect as judging it on the owner's permissions,
   * in the direction that DENIES.
   */
  readonly roles?: readonly string[];
}

/**
 * The scopes made from a key authentication judged on its maker's
 * super-admin authority, each with the key and the moment that authority
 * lapses where it holds it. Only a full-access key whose maker is an active
 * super-admin holds it; the others are kept so a request asks about the key
 * once, whichever scope it asks through.
 *
 * Kept here rather than as a field of the scope, because a scope is public
 * and can be built by hand: a field would be forged as easily as written. A
 * scope built by hand, a narrowed copy and a spread copy are each a different
 * object, so none of them carries the authority, as a narrower scope must not.
 *
 * The authority is the maker's standing when the key was authenticated, so a
 * scope kept past its request (a plugin storing it, a Direct API `actor`
 * reused later) holds it no longer than a session would go on holding a
 * standing that changed: within {@link SESSION_CUTOFF_SECONDS} of the change,
 * and never past the soonest expiry among the maker's roles, where a
 * session's access token ends too. The standing that admitted the key may be
 * up to {@link SESSION_STANDING_TTL_MS} old when the scope is made, so the
 * scope holds the authority for what is left of the cutoff after that. After that it is judged on its grants alone, and the key's next
 * authentication asks again. Timed on a monotonic clock, so setting the wall
 * clock back cannot stretch it once it is made.
 */
const SUPER_ADMIN_SCOPES = sharedAcrossCopies(
  "nextly.scopeAuthority",
  () => new WeakMap<AuthenticatedScope, KeyAuthority>()
);

/**
 * What authentication said of a key's super-admin authority, for a scope made
 * from it: when the authority lapses, or nothing where the key holds none or
 * its bound had already passed. The key it is asked about is the scope's own,
 * from {@link scopeKeyId}.
 */
interface KeyAuthority {
  readonly lapsesAt?: number;
}

/**
 * The id of the key each scope was made from, for every scope authentication
 * made from a key it named.
 *
 * Kept here rather than as a field of the scope, for the reason the authority
 * above is: a scope is public and can be built by hand, and a field would be
 * forged as easily as written. A scope built by hand, a narrowed copy and a
 * spread copy are each a different object, so none of them names a key.
 */
const SCOPE_KEY_IDS = sharedAcrossCopies(
  "nextly.scopeKeyIds",
  () => new WeakMap<AuthenticatedScope, string>()
);

/**
 * @experimental The id of the API key `scope` was made from by
 * authentication, or `undefined` for a scope core did not make from a key:
 * one built by hand, narrowed or copied.
 *
 * Read where a call names a key beside a key scope (a Direct API AI run's
 * `apiKeyId`), so the key asked about again during the call is the key the
 * scope came from. Comparing the grants alone cannot tell two keys of one
 * person with one role apart, and the key named would then outlive the
 * revocation of the key that was authenticated.
 */
export function scopeKeyId(
  scope: AuthenticatedScope | undefined
): string | undefined {
  return scope === undefined ? undefined : SCOPE_KEY_IDS.get(scope);
}

/** The key a scope belongs to: its owner's id, and its own. */
export interface ScopesKey {
  readonly ownerId: string;
  readonly keyId?: string;
}

/**
 * The key each scope belongs to, for every scope authentication made for a
 * person's key. Kept here for the reason the key's id above is. A narrowed
 * copy keeps it, since it is still that key's: what is done with it is made
 * by that key, and recorded as such. A scope built or copied by hand belongs
 * to none.
 */
const SCOPE_KEYS = sharedAcrossCopies(
  "nextly.scopeKeys",
  () => new WeakMap<AuthenticatedScope, ScopesKey>()
);

/**
 * The key `scope` belongs to, whole or narrowed, or `undefined` for a scope
 * core did not make from a key. It says whose the scope is and what to record,
 * not that the scope still holds what the key does: {@link scopeKeyId} names
 * the key of a whole scope alone.
 */
export function keyOfScope(
  scope: AuthenticatedScope | undefined
): ScopesKey | undefined {
  return scope === undefined ? undefined : SCOPE_KEYS.get(scope);
}

/** The person a scope holds to less than they may do, for a credential of theirs. */
export interface PersonBehind {
  /** Who acts, with the app and the pass behind them: what a change records. */
  readonly actor: RequestActor;
  /**
   * Whether the credential may still make a change, asked by a write just
   * before its transaction opens: it returns, or throws the refusal.
   */
  readonly mayStillChange: () => Promise<void>;
}

/**
 * The person each scope stands for, for every scope made to hold a person to
 * less than they may do ({@link personScope}). Kept here for the reason the
 * key's id above is.
 */
const SCOPE_PERSONS = sharedAcrossCopies(
  "nextly.scopePersons",
  () => new WeakMap<AuthenticatedScope, PersonBehind>()
);

/**
 * The person `scope` holds to less than they may do, or `undefined` for any
 * other scope. A narrowed copy still stands for them.
 */
export function personOfScope(
  scope: AuthenticatedScope | undefined
): PersonBehind | undefined {
  return scope === undefined ? undefined : SCOPE_PERSONS.get(scope);
}

/**
 * A scope that holds a person to `grants`, some of their own, for a credential
 * they let act for them: an AI app's pass.
 *
 * Judged as a key's scope is, so every gate that asks a key's grants asks
 * these, and nothing reaches past them: not the person's other permissions,
 * nor a super-admin's authority, which this never carries. What is done under
 * it is recorded as `person`'s, never as a key's.
 */
export function personScope(
  person: PersonBehind,
  grants: readonly GrantedPermission[],
  roles: readonly string[]
): AuthenticatedScope {
  const scope = apiKeyScope(grants, roles);
  SCOPE_PERSONS.set(scope, person);
  return scope;
}

const SUPER_ADMIN_SCOPE_LIFETIME_MS =
  SESSION_CUTOFF_SECONDS * 1000 - SESSION_STANDING_TTL_MS;

/**
 * Whether `scope` carries super-admin authority: authentication made it for a
 * full-access key whose maker was an active super-admin, and the bound that
 * authority holds for has not passed.
 */
export function scopeHoldsSuperAdmin(
  scope: AuthenticatedScope | undefined
): boolean {
  if (scope === undefined) return false;
  const authority = SUPER_ADMIN_SCOPES.get(scope);
  if (authority === undefined) return false;
  const { lapsesAt } = authority;
  const keyId = scopeKeyId(scope);
  const ask = () => lapsesAt !== undefined && performance.now() < lapsesAt;
  // Asked once per request, so every door one operation passes gives the
  // same answer, even one asked after the bound passed mid-operation. Asked
  // of the key rather than of this scope: one request builds a scope for the
  // key at each door that needs one, and each must answer as the first did.
  // A scope kept for a later request is asked again there, and has lapsed by
  // then.
  return keyId === undefined
    ? onceForRequest(scope, ask)
    : onceForRequestAbout(`super-admin-key:${keyId}`, ask);
}

/** Freeze a scope and the arrays inside it, so no gate can be desynced. */
function freezeScope(scope: AuthenticatedScope): AuthenticatedScope {
  Object.freeze(scope.permissions);
  if (scope.grants) Object.freeze(scope.grants);
  if (scope.roles) Object.freeze(scope.roles);
  return Object.freeze(scope);
}

/**
 * The scope for a request that arrived on an API key.
 *
 * The one place a key's scope is built, so `permissions` is always the
 * projection of `grants` rather than a second list that agreed with it once.
 */
export function apiKeyScope(
  grants: readonly GrantedPermission[],
  roles?: readonly string[]
): AuthenticatedScope {
  return freezeScope({
    actorType: "apiKey",
    permissions: grants.map(grant => grant.slug),
    grants: [...grants],
    // OMITTED when the caller has none, never `[]`. `actorForScope` reads
    // `scope.roles ?? user.roles`, and an empty array is not nullish — so
    // fabricating one here would shadow the caller's own roles and deny every
    // rule that asks for one.
    ...(roles ? { roles: [...roles] } : {}),
  });
}

/**
 * The scope for an authenticated caller, from whatever that caller carries.
 *
 * The one place the choice between the two constructions is made, so no call
 * site has to remember which it holds. A caller resolved through
 * `requireAuthentication` carries the rows. One that carries only slugs gets a
 * scope that says so, and holds nothing.
 */
export function apiKeyScopeFrom(caller: {
  grants?: readonly GrantedPermission[];
  permissions?: readonly string[];
  // Optional even though `AuthContext` declares it required: a context built
  // by hand — a mock, a replayed request, an endpoint assembling one from
  // parts — omits it, and this runs on the authorization path where throwing
  // turns a missing field into a 500 on every request that shape reaches.
  // An absent role list is the same as an empty one to every reader.
  roles?: readonly string[];
  /**
   * Whether authentication found the key to carry super-admin authority. Only
   * the internal caller shapes carry it, so a scope built from anything else
   * carries none.
   */
  keyHoldsSuperAdmin?: boolean;
  /**
   * The soonest expiry among the maker's roles (epoch ms), read with the
   * authority, or absent where none expires. The authority ends there.
   */
  keyHoldsSuperAdminUntil?: number;
  /**
   * When authentication asked the maker's standing (`performance.now()`).
   * The authority's bound counts from here; absent, from when the scope is
   * made.
   */
  keyStandingAskedAt?: number;
  /**
   * The key's id, so every scope one request builds for the key gives the
   * request's first answer about its authority, and {@link scopeKeyId} names
   * the key the scope was made from.
   */
  apiKeyId?: string;
  /** The key's owner, so {@link keyOfScope} says whose key the scope is. */
  userId?: string;
}): AuthenticatedScope {
  const scope = caller.grants
    ? apiKeyScope(caller.grants, caller.roles)
    : // No rows, so `grants` is left ABSENT rather than empty: the scope
      // holds nothing either way, and `scopeGrants` names one that never had
      // them in the log, where an empty list is a key that holds none.
      freezeScope({
        actorType: "apiKey",
        permissions: [...(caller.permissions ?? [])],
        ...(caller.roles ? { roles: [...caller.roles] } : {}),
      });
  // Recorded for every caller that names its key, whatever its authority:
  // authentication names the key on every caller it makes from one, so each
  // scope it makes can be held to that key.
  const keyId = caller.apiKeyId === "" ? undefined : caller.apiKeyId;
  if (typeof keyId === "string") SCOPE_KEY_IDS.set(scope, keyId);
  if (typeof caller.userId === "string" && caller.userId !== "") {
    SCOPE_KEYS.set(scope, {
      ownerId: caller.userId,
      ...(typeof keyId === "string" ? { keyId } : {}),
    });
  }
  // Only a caller authentication answered about super-admin authority, yes
  // or no, is judged on it; any other shape carries none.
  if (typeof caller.keyHoldsSuperAdmin !== "boolean") return scope;
  const lapsesAt =
    caller.keyHoldsSuperAdmin === true ? superAdminLapsesAt(caller) : undefined;
  // Recorded even where the key holds none or its bound has already passed,
  // so a scope built late in a request still answers as the request's first
  // ask about the key did.
  SUPER_ADMIN_SCOPES.set(scope, lapsesAt === undefined ? {} : { lapsesAt });
  return scope;
}

/**
 * When a key's super-admin authority lapses, on the monotonic clock, or
 * `undefined` where its bound has already passed. Counted from when the
 * standing that admitted the key was asked, not from now: resolving the
 * grants and roles in between can take a while. The role's expiry is
 * wall-clock time, turned into how long is left of it now, so the deadline
 * itself stays on the monotonic clock.
 */
function superAdminLapsesAt(caller: {
  keyHoldsSuperAdminUntil?: number;
  keyStandingAskedAt?: number;
}): number | undefined {
  const now = performance.now();
  const fromStanding =
    (caller.keyStandingAskedAt ?? now) + SUPER_ADMIN_SCOPE_LIFETIME_MS;
  const lapsesAt =
    caller.keyHoldsSuperAdminUntil === undefined
      ? fromStanding
      : Math.min(
          fromStanding,
          now + (caller.keyHoldsSuperAdminUntil - Date.now())
        );
  // A bound already passed leaves nothing to carry.
  return lapsesAt > now ? lapsesAt : undefined;
}

/**
 * When a key caller's super-admin authority lapses, as a wall-clock time
 * (epoch ms): the bound a scope made from it now would hold the authority
 * to, counted by {@link superAdminLapsesAt}, for a caller kept past this
 * process. A standing's stamp is this process's monotonic clock, which means
 * nothing in another, so a caller kept for later carries this instead: a
 * scope made from a caller whose `keyHoldsSuperAdminUntil` is this time can
 * never hold the authority past it.
 *
 * `undefined` where the caller holds none, where its bound has passed, where
 * it carries no stamp of when its standing was asked (a role expiry alone
 * would give a fresh lifetime at every ask: no stamp is no authority), and
 * where that stamp is later than this process's clock reads, as one taken by
 * another process may be.
 */
export function keyAuthorityLapsesAtWallClock(
  caller: Parameters<typeof superAdminLapsesAt>[0] & {
    keyHoldsSuperAdmin?: boolean;
  }
): number | undefined {
  if (caller.keyHoldsSuperAdmin !== true) return undefined;
  const asked = caller.keyStandingAskedAt;
  if (asked === undefined) return undefined;
  const now = performance.now();
  if (asked > now) return undefined;
  const lapsesAt = superAdminLapsesAt(caller);
  return lapsesAt === undefined ? undefined : Date.now() + (lapsesAt - now);
}

/**
 * Whether an authenticated key caller carries its maker's super-admin
 * authority now: the answer a scope made from it would give, bounds
 * included. A door that has the caller rather than a scope asks this, so it
 * cannot admit a key after the scope's bound has passed.
 */
export function keyCallerHoldsSuperAdmin(
  caller: Parameters<typeof apiKeyScopeFrom>[0]
): boolean {
  // Asked through a scope, so it gives the request's first answer about the
  // key, as every other door does.
  return scopeHoldsSuperAdmin(apiKeyScopeFrom(caller));
}

/**
 * A copy of `scope` holding only the grants `keep` accepts.
 *
 * `undefined` in, `undefined` out: a session caller has no scope to narrow.
 *
 * How a route restricts itself further before a sensitive call. Both spellings
 * are re-derived from the surviving rows, so a grant dropped here is dropped at
 * every gate — the collection check, the field rules, and anything added later.
 * Editing `scope.permissions` in place cannot do that and is refused: the array
 * is frozen.
 */
export function narrowScope(
  scope: AuthenticatedScope,
  keep: (grant: GrantedPermission) => boolean
): AuthenticatedScope;
export function narrowScope(
  scope: AuthenticatedScope | undefined,
  keep: (grant: GrantedPermission) => boolean
): AuthenticatedScope | undefined;
// Overloaded rather than widened: a caller that HAS a scope gets one back, and
// only a caller that might not have one has to handle not getting one. Widening
// the single signature made every existing call site — which had already proved
// it held a scope — start compiling against `| undefined`, so accommodating
// session callers would have broken the callers that were never the problem.
export function narrowScope(
  scope: AuthenticatedScope | undefined,
  keep: (grant: GrantedPermission) => boolean
): AuthenticatedScope | undefined {
  // A SESSION caller carries no scope, and reaches the same routes an API key
  // does. Requiring each call site to guard that is how a `!` gets written —
  // and a `!` here is a crash for every signed-in person using the route.
  // There is nothing to narrow and nothing is the honest answer: the caller
  // then passes no scope, and resolves by their own RBAC exactly as before.
  if (!scope) return undefined;
  const narrowed = scope.grants
    ? apiKeyScope(scope.grants.filter(keep), scope.roles)
    : // No rows, so it holds nothing: its slugs are narrowed, and give nothing.
      freezeScope({
        ...scope,
        permissions: scope.permissions.filter(slug =>
          keep({ slug, action: "", resource: "" })
        ),
      });
  const key = keyOfScope(scope);
  if (key !== undefined) SCOPE_KEYS.set(narrowed, key);
  const person = personOfScope(scope);
  if (person !== undefined) SCOPE_PERSONS.set(narrowed, person);
  return narrowed;
}

/** Whether a scope without its rows has been named in the log. */
let namedScopeWithoutRows = false;

/**
 * The permissions a key's scope holds: the rows it carries whose slug it still
 * names. Every check of a key asks these, by action and resource, and a rule
 * is handed them.
 *
 * Every constructor here builds both halves from one list, so for theirs this
 * is every row. A scope assembled by SPREADING one, `{ ...scope, permissions:
 * fewer }`, keeps the rows it still names, so giving up a slug gives up the
 * permission; a slug added that way has no row, and gives nothing.
 *
 * A scope that carries no rows holds nothing.
 */
export function scopeGrants(scope: {
  readonly grants?: readonly GrantedPermission[];
  readonly permissions: readonly string[];
}): readonly GrantedPermission[] {
  if (!scope.grants) {
    if (scope.permissions.length > 0 && !namedScopeWithoutRows) {
      namedScopeWithoutRows = true;
      consoleLogger.warn(
        "[rbac] An API key's scope names permissions but carries no `grants`, so it holds none of them. " +
          "Pass the `actor` that `nextly.access.checkApiKey` returns, or a plugin route's `ctx.authenticatedScope`."
      );
    }
    return [];
  }
  const named = new Set(scope.permissions);
  return scope.grants.filter(grant => named.has(grant.slug));
}
