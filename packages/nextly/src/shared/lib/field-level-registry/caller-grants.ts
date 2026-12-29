/**
 * The caller's grants a field rule is handed: resolved once, lazily, from
 * a scoped key, a visitor's Public role or a user's roles and permissions.
 *
 * Part of {@link module:shared/lib/field-level-registry}, which re-exports it.
 *
 * @module shared/lib/field-level-registry/caller-grants
 */

import type { VisitorActor } from "../../../auth/access/actor";
import { actorForVisitor } from "../../../auth/access/resolve-actor";
import type { HeldPermission } from "../../../auth/access/rule-context";
import {
  type AuthenticatedScope,
  scopeGrants,
} from "../../../auth/authenticated-scope";
import {
  effectiveCallerScope,
  refusedBesideKey,
} from "../../../auth/caller-scope";
import { currentPrincipal } from "../../../auth/principal-scope";
import {
  isSuperAdminOrRefuse,
  listEffectiveGrants,
  listEveryGrant,
  listRoleSlugsForUser,
} from "../../../services/lib/permissions";

/**
 * The caller's grants, as the rows they were resolved from.
 *
 * A field rule and a collection rule are written by the same person, minutes
 * apart, and a permission that reads one way in one and another way in the
 * other is a rule that silently denies. So both are handed their list by the
 * one rule-context builder, from these rows.
 */
export interface CallerGrants {
  permissions: readonly HeldPermission[];
  roles: string[];
}

/**
 * Where a visitor's Public grants are read, handed the executor the caller's
 * own lookups read on (a transaction's, or none for the pool).
 *
 * Absent, they are read through the global container, the process's cached
 * copy. A service holding a database of its own with no access-control
 * service passes one reading that database, as its collection gate does, so
 * a field rule and the gate above it are handed one Public role: the
 * container may be missing in such a setup, or filled for another instance.
 */
export type VisitorGrantsLoader = (executor?: unknown) => Promise<VisitorActor>;

/** The process's Public role: the default {@link VisitorGrantsLoader}. */
const processVisitor: VisitorGrantsLoader = executor =>
  actorForVisitor({ executor });

/**
 * Resolve the caller's grants once, on the first rule that actually runs.
 *
 * Field access is evaluated on every authenticated write and read, and most
 * entities declare no rule at all — so resolving eagerly would put a role and
 * permission lookup on paths that never ask a question. Memoizing the PROMISE
 * rather than the value also collapses the concurrent case: the rules at one
 * level run in sequence but a nested container recurses first, and two levels
 * asking at once must not become two lookups.
 */
export function grantsResolver(
  userId: string | undefined,
  scope?: AuthenticatedScope,
  executor?: unknown,
  visitor: VisitorGrantsLoader = processVisitor
): () => Promise<CallerGrants> {
  let pending: Promise<CallerGrants> | undefined;
  // A lookup that rejects is forgotten once it settles, so the next rule asks
  // again rather than being handed the failure: a lookup that waited out the
  // bound for a database connection ends its request, and a retry is judged
  // afresh. Only the rules already awaiting it share the rejection.
  const remembered = (lookup: Promise<CallerGrants>) => {
    pending = lookup;
    lookup.catch(() => {
      if (pending === lookup) pending = undefined;
    });
    return lookup;
  };
  return () => {
    if (pending) return pending;
    // A scoped API key is judged on the grants stamped on the KEY. `userId`
    // names the key's OWNER, so resolving from it reads the owner's roles and
    // permissions — which let a viewer-scoped key minted by a super-admin read
    // a field gated on `roles.includes("super-admin")`. The collection gate
    // already prefers the scope; this is the same question one level down.
    //
    // The scope is taken from the request when the caller did not name one.
    // Eighteen call sites reach this function, each rebuilding its arguments by
    // hand, and an argument a call site has to remember is one a nineteenth
    // will not — the same shape that dropped the scope at the collection gate
    // and a hook context before it. Explicit still wins, so a caller may narrow.
    //
    // No database read at all in this branch: the key's grants were resolved at
    // authentication and travel with the request.
    const effective = effectiveCallerScope(scope, userId);
    if (effective?.actorType === "apiKey") {
      pending = Promise.resolve({
        permissions: scopeGrants(effective),
        roles: [...(effective.roles ?? [])],
      });
      return pending;
    }
    if (!userId) {
      // A plugin's person holds no role and no permission. A visitor (no
      // user, no person) holds what the Public role grants, read through the
      // same actor the collection and Single rules are handed, so a field
      // rule and the rule above it answer a visitor alike, from the database
      // `visitor` reads. A read of Public that fails rejects, and the rule is
      // denied as a user's would be.
      return remembered(
        currentPrincipal() !== null
          ? Promise.resolve({ permissions: [], roles: [] })
          : visitor(executor).then(actor => ({
              permissions: actor.permissions,
              roles: [],
            }))
      );
    }
    return remembered(
      Promise.all([
        listEffectiveGrants(userId, executor),
        listRoleSlugsForUser(userId, executor),
        isSuperAdminOrRefuse(userId, executor),
      ])
        // A super-admin holds every permission, whatever rows the role has: the
        // role made by code on an empty install holds none, so a rule written
        // as the docs show it (`permissions.includes("update-…")`) would hide
        // the field from the site's owner. The rule still runs, so a field it
        // withholds from everyone stays withheld. A key never reaches here: it
        // is judged by its own grants above, whoever made it.
        .then(async ([permissions, roles, superAdmin]) => ({
          permissions: superAdmin
            ? await listEveryGrant(executor)
            : permissions,
          roles,
        }))
      // A lookup that fails rejects, and every rule awaiting it is denied
      // by its own guard (`runFieldRule`). Not an empty grant set: that
      // denies a rule asking for a role or a permission, and allows one
      // asking for the absence of one.
    );
  };
}

/**
 * The caller's grants, RESOLVED, wrapped as the resolver a field-access pass
 * takes.
 *
 * `callerAccessGrants` builds a lazy resolver: nothing is looked up until the
 * first pass asks, and a pass that first asks from inside a write transaction
 * issues its queries on the pooled connection that transaction is holding. On
 * a one-connection pool the query waits for a connection it can never get, and
 * the write hangs rather than fails. A caller about to open a transaction
 * awaits this instead, so the lookups are already done and the resolver it
 * hands in only returns them.
 */
export async function resolvedCallerGrants(
  user: Record<string, unknown> | undefined,
  authenticatedScope?: AuthenticatedScope,
  /** Where a visitor's Public grants are read; see {@link VisitorGrantsLoader}. */
  visitor?: VisitorGrantsLoader
): Promise<() => Promise<CallerGrants>> {
  // Got ready for a trusted call too, which may name somebody else beside the
  // request's key and asks no rule: only a rule that asks is refused.
  const refused = refusedBesideKey(
    authenticatedScope,
    typeof user?.id === "string" ? user.id : undefined
  );
  if (refused) return () => Promise.reject(refused);
  const grants = await callerAccessGrants(
    user,
    authenticatedScope,
    undefined,
    visitor
  )();
  return () => Promise.resolve(grants);
}

/**
 * The caller's grants resolver, to hand to every field-access pass over one
 * document or record so roles and permissions are read once.
 *
 * One function for reads and writes, because they ask the same question of the
 * same authority. Two constructors of it drifted apart the moment either was
 * changed: a fix to how an anonymous caller or an API key resolves would land
 * on one side and leave the other judging by different rules, which is the
 * shape of an access bug nobody sees until it is exploited.
 */
export function callerAccessGrants(
  user: Record<string, unknown> | undefined,
  authenticatedScope?: AuthenticatedScope,
  /**
   * The transaction-bound executor, for a pass that runs while a write holds
   * its connection: the lookups then read on it, rather than waiting on the
   * pool for the connection the transaction itself is holding.
   */
  executor?: unknown,
  /**
   * Where a visitor's Public grants are read, handed `executor`; see
   * {@link VisitorGrantsLoader}.
   */
  visitor?: VisitorGrantsLoader
): () => Promise<CallerGrants> {
  return grantsResolver(
    typeof user?.id === "string" ? user.id : undefined,
    authenticatedScope,
    executor,
    visitor
  );
}
