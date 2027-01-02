/**
 * Whether a caller may read a collection or a Single as the entity readers
 * answer it (`canReadEntity`, and through it versions, translations, document
 * locks, widgets, the dashboard, content events and plugins' readable
 * content), asked of the one decision.
 *
 * The caller becomes an actor, and the decision answers. Where today's reader
 * answers differently, today's answer is kept through a named deviation, so
 * no answer moves, and removing a deviation is a change of its own that the
 * access table shows.
 *
 * The answer is every entry, none, or the entries a read rule's filter
 * matches: "may the caller read the entity" means yes, some entries, and the
 * readers behind it apply the filter.
 *
 * @module auth/access/entity-read
 */
import type { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import {
  registeredContentSnapshot,
  type ContentRegistrySnapshot,
} from "../../services/lib/registered-content-slugs";
import { scopeGrants } from "../authenticated-scope";
import type { ReadAccessCaller } from "../code-access";

import { holdsPermission, isSuperAdmin, type Actor } from "./actor";
import { superAdminRefusedOn } from "./closed-to-super-admin-refusal";
import {
  declaresRule,
  targetRefusal,
  type AccessTarget,
  type JudgedTarget,
} from "./decide";
import { targetAsDeclared } from "./declared-rules";
import { deviate } from "./deviations";
import { failedChecksAreHeard } from "./lookup-failures";
import { decidedRead as decided, filteredRead } from "./read-decision";
import {
  withDepartedPluginOfEitherKind,
  withDepartedPluginOfSlug,
  type EntityKindRead,
} from "./removed-with-plugin";
import { actorForKey, actorForUserFailingClosed } from "./resolve-actor";
import { readOf, type FilteredRead } from "./rule-answer";

/** The target as the access-control service registers it, or one with no rule. */
function targetOf(
  slug: string,
  rbac: RBACAccessControlService | undefined
): AccessTarget {
  return rbac?.getRegisteredTarget(slug) ?? { kind: "collection", slug };
}

/** The key's actor, holding the permission rows its caller carries. */
function keyActorOf(caller: ReadAccessCaller): Actor {
  return actorForKey({
    keyId: "",
    userId: caller.userId,
    grants: scopeGrants(caller),
    roles: caller.roles,
    superAdmin: caller.keyHoldsSuperAdmin === true,
  });
}

/** The entity reader's answer for an API key, about `target`. */
async function keyReads(
  slug: string,
  caller: ReadAccessCaller,
  rbac: RBACAccessControlService | undefined,
  target: JudgedTarget
): Promise<FilteredRead> {
  const actor = keyActorOf(caller);
  // A key carrying its maker's super-admin authority reads every entity a
  // super-admin's session does.
  if (isSuperAdmin(actor)) return readOf(true);
  if (!rbac) {
    // Without the service no rule is read: the grant is the whole answer.
    return readOf(
      await deviate("no-service", holdsPermission(actor, "read", slug), () =>
        decided(actor, targetAsDeclared(target))
      )
    );
  }
  return filteredRead(actor, target);
}

/** The entity reader's answer for a signed-in user, about `target`. */
async function userReads(
  slug: string,
  caller: ReadAccessCaller,
  rbac: RBACAccessControlService | undefined,
  target: JudgedTarget
): Promise<FilteredRead> {
  // A lookup that fails counts as holding nothing of its kind, so the read
  // is refused rather than failed.
  const actor = () => actorForUserFailingClosed(caller.userId);
  if (!rbac) {
    // Without the service a signed-in user's grant is never asked.
    return readOf(
      await deviate("no-service", false, async () =>
        decided(await actor(), targetAsDeclared(target))
      )
    );
  }
  if (declaresRule(target, "read")) {
    // The access-control service's answer: it admits a super-admin, and
    // otherwise needs the read permission first and then a rule that answers
    // `true`, or a filter, as the decision does.
    return rbac.checkAccessApplyingFilter({
      userId: caller.userId,
      operation: "read",
      resource: slug,
    });
  }
  return filteredRead(await actor(), target);
}

/**
 * Whether `slug` names a Single now, by the content registry, which reads a
 * slug a collection and a Single both hold as the collection's. A collection
 * the access service knows answers at once. A registry that could not answer
 * names no Single, so a mark it would have lifted stands.
 */
async function namesASingle(
  slug: string,
  rbac: RBACAccessControlService | undefined,
  snapshot?: ContentRegistrySnapshot
): Promise<boolean> {
  if (rbac?.getRegisteredTarget(slug)?.kind === "collection") return false;
  const content = snapshot ?? (await registeredContentSnapshot());
  return content.kinds.get(slug) === "single";
}

/**
 * The target a read of `slug` by `caller` is judged against, and whether a
 * collection's closure mark, or its plugin having left the configuration,
 * refuses it to them: the one answer every way in that asks the mark takes.
 *
 * A mark on `slug` refuses a super-admin, or a key with super-admin
 * authority, before the shortcuts that pass them, and only on a collection:
 * closing is a collection's, as the access gate asks it. So a Single is never
 * refused by a mark a removed collection of its slug left stored, and is
 * judged as the Single it is. The registry is asked only where a mark would
 * refuse, so a read no mark touches pays nothing for it.
 *
 * `snapshot` is the content registry as the caller already read it, so one
 * decision never reads it twice across a change.
 *
 * `reading` is the kind of content the read is of, where the caller knows it
 * (a deleted document states the kind it belonged to). A read of a
 * collection's content keeps the mark whatever the slug names now; only a
 * read of a Single's, or of whatever the slug is now, can lift it.
 *
 * `kind` is the kind of entity the read is of, where the caller knows it but
 * asks the mark as for whatever the slug is now: it decides only which kind's
 * departure is read, so a live entity of the other kind holding the slug
 * never stands in for a departed one. `reading`, where given, decides both.
 * `"both"`, for an answer keyed by slug alone, reads either kind's departure
 * (`withDepartedPluginOfEitherKind`).
 */
export async function closureVerdict(
  slug: string,
  caller: ReadAccessCaller,
  rbac: RBACAccessControlService | undefined,
  reading?: "collection" | "single",
  snapshot?: ContentRegistrySnapshot,
  kind?: EntityKindRead
): Promise<{ target: JudgedTarget; refused: false } | { refused: true }> {
  const marked = await closureMark(slug, caller, rbac, reading, snapshot);
  if (marked.refused) return { refused: true };
  let target: JudgedTarget;
  try {
    // The slug is read as the kind the read is of, where the caller knows
    // it, even where a live entity of the other kind holds the slug; where it
    // does not, the Single the registry names, or either kind: a departed
    // plugin registers nothing.
    const registered =
      marked.target.kind === "single"
        ? marked.target
        : rbac?.getRegisteredTarget(slug);
    const asked = reading ?? kind;
    target =
      asked === "both"
        ? await withDepartedPluginOfEitherKind(slug, registered)
        : await withDepartedPluginOfSlug(slug, registered, {
            kind: asked ?? "collection",
            fallback: asked === undefined,
          });
  } catch (error) {
    // A registry that cannot be read leaves unknown whether the entity left
    // with its plugin, which is a check that could not be answered, as a
    // caller's lookup that cannot be read is. A reader that says when its
    // answer is incomplete (`withLookupsThatFail`) hears of it, so the entity
    // is left unanswered; every other reader refuses the read. Either way the
    // entity is not read.
    if (failedChecksAreHeard()) throw error;
    return { refused: true };
  }
  if (await departedRefuses(caller, target)) return { refused: true };
  return { target, refused: false };
}

/**
 * Whether `target`'s plugin left the configuration and `caller` is not a
 * super-admin (`targetRefusal`), so the read is refused before the shortcuts
 * that answer without the decision. The caller is looked up only for a
 * departed plugin's target.
 */
async function departedRefuses(
  caller: ReadAccessCaller,
  target: JudgedTarget
): Promise<boolean> {
  if (target.departedPlugin === null) return false;
  const actor =
    caller.authMethod === "api-key"
      ? keyActorOf(caller)
      : await actorForUserFailingClosed(caller.userId);
  return targetRefusal(actor, target) !== null;
}

/** The registered target, and whether a collection's closure mark refuses it to `caller`. */
async function closureMark(
  slug: string,
  caller: ReadAccessCaller,
  rbac: RBACAccessControlService | undefined,
  reading: "collection" | "single" | undefined,
  snapshot: ContentRegistrySnapshot | undefined
): Promise<{ target: AccessTarget; refused: boolean }> {
  const target = targetOf(slug, rbac);
  const marked = await superAdminRefusedOn(slug, {
    userId: caller.userId ?? undefined,
    ...(caller.authMethod === "api-key"
      ? { keyHoldsSuperAdmin: caller.keyHoldsSuperAdmin === true }
      : {}),
  });
  if (!marked) return { target, refused: false };
  if (reading === "collection") return { target, refused: true };
  return (await namesASingle(slug, rbac, snapshot))
    ? { target: { ...target, kind: "single" }, refused: false }
    : { target, refused: true };
}

/**
 * What the entity reader lets `caller` read of `slug`: every entry, none, or
 * those a read rule's filter matches, with `rbac` the access-control service,
 * or `undefined` when none is registered.
 */
export async function readsEntity(
  slug: string,
  caller: ReadAccessCaller,
  rbac: RBACAccessControlService | undefined,
  /** The kind the read is of, where the caller knows it (`closureVerdict`). */
  kind?: EntityKindRead
): Promise<FilteredRead> {
  const closure = await closureVerdict(
    slug,
    caller,
    rbac,
    undefined,
    undefined,
    kind
  );
  if (closure.refused) return readOf(false);
  const { target } = closure;
  return caller.authMethod === "api-key"
    ? keyReads(slug, caller, rbac, target)
    : userReads(slug, caller, rbac, target);
}
