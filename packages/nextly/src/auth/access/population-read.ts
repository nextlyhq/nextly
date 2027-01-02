/**
 * Whether a read that populates relationships may show its caller a row of a
 * configured collection, asked of the one decision.
 *
 * Population withholds a related row the caller could not read by name. Who
 * the caller is, and whether a trusted read reaches the target at all, is
 * settled before this is asked. The caller becomes an actor, and the decision
 * answers. Where population answers differently today, today's answer is
 * kept through a named deviation, so no answer moves, and removing one is a
 * change of its own that the access table shows.
 *
 * Population applies a read rule's filter: where the target's read rule
 * answers one, the answer is the filter, and the expansion shows the related
 * rows it matches.
 *
 * @module auth/access/population-read
 */
import type { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import type { Principal } from "../../plugins/principals/types";
import type { AuthenticatedScope } from "../authenticated-scope";

import {
  holdsPermission,
  isSuperAdmin,
  visitorActor,
  type Actor,
  type VisitorActor,
} from "./actor";
import { superAdminRefusedOn } from "./closed-to-super-admin-refusal";
import {
  declaresRule,
  targetRefusal,
  type AccessTarget,
  type JudgedTarget,
} from "./decide";
import { targetAsDeclared } from "./declared-rules";
import { deviate } from "./deviations";
import { decidedRead as decided, filteredRead } from "./read-decision";
import {
  withDepartedPlugin,
  withDepartedPluginOfSlug,
} from "./removed-with-plugin";
import {
  actorForPrincipal,
  actorForScope,
  actorForUserFailingClosed,
  actorForVisitorFailingClosed,
  userHoldsPermission,
} from "./resolve-actor";
import { readOf, type FilteredRead } from "./rule-answer";

/** The caller a related row is judged for, as the expansion holds it. */
export interface RelatedRowCaller {
  /** The user the row is judged for, as the read names it, with any role it names. */
  readonly user?: { id: string; role?: string; roles?: string[] };
  /** The key's scope, when the read is made with an API key. */
  readonly scope?: AuthenticatedScope;
  /** A plugin's signed-in person, when the read is made as one. */
  readonly principal: Principal | null;
  /**
   * Without the access-control service, the visitor as the reading service's
   * own database records the Public role, as its direct gate reads it;
   * absent, the process's.
   */
  readonly visitorWithoutService?: () => Promise<VisitorActor>;
}

/** Population's answer for a visitor. */
async function visitorReads(
  target: JudgedTarget,
  own: RelatedRowCaller["visitorWithoutService"]
): Promise<FilteredRead> {
  // A failed read of Public's grants withholds the row rather than failing
  // the read, as a user's failed lookup does here.
  const visitor = own
    ? await own().catch(() => visitorActor())
    : await actorForVisitorFailingClosed();
  // The decision, with or without the service: the Public role's read, then
  // the read rule. Without the service no rule is registered, so Public's
  // read decides, as it does for the visitor's direct read. A rule answering
  // a filter hands it back, and population reads only the rows it matches,
  // as for a user or a key.
  return filteredRead(visitor, target);
}

/** Population's answer for an API key. */
async function keyReads(
  target: JudgedTarget,
  scope: AuthenticatedScope,
  user: { id: string; roles?: string[] },
  rbac: RBACAccessControlService | undefined
): Promise<FilteredRead> {
  const actor = actorForScope(scope, user);
  // A key carrying its maker's super-admin authority reads every related row
  // a super-admin's session does.
  if (isSuperAdmin(actor)) return readOf(true);
  if (!rbac) {
    // Without the service no rule is read: the grant is the whole answer.
    return readOf(
      await deviate(
        "no-service",
        holdsPermission(actor, "read", target.slug),
        () => decided(actor, target)
      )
    );
  }
  return filteredRead(actor, target);
}

/** Population's answer for a signed-in user. */
async function userReads(
  target: JudgedTarget,
  userId: string,
  rbac: RBACAccessControlService | undefined
): Promise<FilteredRead> {
  // A lookup that fails counts as holding nothing of its kind, so the row is
  // withheld rather than the read failed.
  const actor = () => actorForUserFailingClosed(userId);
  if (!rbac) {
    // Without the service the rule is never read: the user's grants decide.
    const today = await userHoldsPermission(userId, "read", target.slug);
    return readOf(
      await deviate("no-service", today, async () =>
        decided(await actor(), target)
      )
    );
  }
  if (declaresRule(target, "read")) {
    // The access-control service's answer: it admits a super-admin, and
    // otherwise needs the read permission first and then a rule that answers
    // `true`, or a filter, as the decision does.
    return rbac.checkAccessApplyingFilter({
      userId,
      operation: "read",
      resource: target.slug,
      codeAccess: target.access,
    });
  }
  return filteredRead(await actor(), target);
}

/**
 * The caller population judges, looked up only where `target`'s plugin left
 * the configuration: whether the decision refuses them that target
 * (`targetRefusal`). A visitor, and a read naming no user, are refused it.
 */
async function departedRefuses(
  caller: RelatedRowCaller,
  scope: AuthenticatedScope | undefined,
  target: JudgedTarget
): Promise<boolean> {
  if (target.departedPlugin === null) return false;
  let actor: Actor;
  if (caller.principal) actor = actorForPrincipal(caller.principal);
  else if (!caller.user) return true;
  else if (scope) actor = actorForScope(scope, caller.user);
  else actor = await actorForUserFailingClosed(caller.user.id);
  return targetRefusal(actor, target) !== null;
}

/**
 * Which rows of `slug` population shows `caller`: every row, none, or those a
 * read rule's filter matches, with `rbac` the access-control service, or
 * `undefined` when none is registered.
 */
export async function relatedRowReads(
  slug: string,
  caller: RelatedRowCaller,
  rbac: RBACAccessControlService | undefined
): Promise<FilteredRead> {
  // What the service registers now; without one, the rules the app declared
  // stand in, which no answer kept without the service reads.
  const bare: AccessTarget = { kind: "collection", slug };
  // `undeclared` is the target without the rules the process declared, which
  // a visitor is judged by without the service; with it, the target the
  // service registers is judged by everyone.
  let undeclared: JudgedTarget;
  let target: JudgedTarget;
  try {
    if (rbac) {
      // A relationship's target is a collection: its departure is read even
      // where a live Single of its slug is what the service registers.
      target = await withDepartedPluginOfSlug(
        slug,
        rbac.getRegisteredTarget(slug),
        { kind: "collection", fallback: false }
      );
      undeclared = target;
    } else {
      undeclared = await withDepartedPlugin(bare);
      target = targetAsDeclared(undeclared);
    }
  } catch {
    // A registry that cannot be read withholds the row rather than failing
    // the read, as a user's failed lookup does here.
    return readOf(false);
  }
  const scope = caller.scope?.actorType === "apiKey" ? caller.scope : undefined;
  // A departed plugin's collection is withheld from everyone but a
  // super-admin, before every answer below, several of which pass a caller
  // without asking the decision.
  if (await departedRefuses(caller, scope, target)) return readOf(false);
  // A plugin's person is judged first, as the person, whatever user the read
  // also names; a user is judged by the roles their lookup finds, never by
  // role names handed in with them.
  if (caller.principal) {
    const person = actorForPrincipal(caller.principal);
    // A plugin's person is judged by the target's rule alone; without the
    // service there is no rule to read, and the person is refused.
    if (!rbac) {
      return readOf(
        await deviate("no-service", false, () => decided(person, target))
      );
    }
    return filteredRead(person, target);
  }
  // A read with no user is a visitor's, a key scope included, as it was
  // before: no door populates for a key without naming the user it acts for.
  // Without the service a visitor is judged as its direct read is, by the
  // Public role's read alone: that gate has no rule registered, so a rule the
  // process declared for the slug, perhaps for another instance, is neither
  // asked nor run here.
  if (!caller.user) {
    return rbac
      ? visitorReads(target, undefined)
      : visitorReads(undeclared, caller.visitorWithoutService);
  }
  // A collection closed to super-admin is withheld from a super-admin, or a
  // key with super-admin authority, before the shortcuts that pass them.
  if (await superAdminRefusedOn(slug, { userId: caller.user.id, scope })) {
    return readOf(false);
  }
  if (scope) return keyReads(target, scope, caller.user, rbac);
  return userReads(target, caller.user.id, rbac);
}
