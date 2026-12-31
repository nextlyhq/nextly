/**
 * The `local` door: the command line on the person's machine, against a
 * database on that machine.
 *
 * Who it acts as is what the command line's gate answered: the local owner
 * it resolved (the person `nextly whoami` names), or no one while the
 * database has no administrator yet; any other answer is refused. Their permissions are asked through the gate the command
 * line already holds them to (`cli/local-owner/permitted.ts`), with the same
 * code-defined rules the admin applies, so the run path and the command line
 * can't answer one permission two ways. Its handle to the site's data, the
 * Direct API, is `LOCAL_SITE` in `local-site.ts`.
 *
 * @module operations/run/local-door
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { CommandNeed } from "../../cli/local-owner/command-needs";
import { mayOnSomeEntries, unmetNeeds } from "../../cli/local-owner/permitted";
import type { ResolvedPerson } from "../../cli/local-owner/person";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import type { RuleContextConfig } from "../../init/code-rule-context";
import type { AccessOperation } from "../../services/access/types";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";
import type { EntityPermissionAction } from "../definition";
import { isStoredPermission } from "../start-up-checks";

import type { EntityAnswer, EntityKind, RunCaller } from "./request";

/** The actions a collection's or a Single's gate judges, its code rules included. */
const ENTITY_ACTIONS: ReadonlySet<string> = new Set<AccessOperation>([
  "create",
  "read",
  "update",
  "delete",
  "publish",
  "unpublish",
]);

/**
 * What `config` declares under `slug`: a collection first, as the access rules are registered, or
 * null for neither.
 */
function declaredKindOf(
  slug: string,
  config: RuleContextConfig
): EntityKind | null {
  if ((config.collections ?? []).some(c => c.slug === slug)) {
    return "collection";
  }
  return (config.singles ?? []).some(s => s.slug === slug) ? "single" : null;
}

/**
 * What the site has under `slug`: what the configuration declares, which the database may not hold
 * yet, else what the database holds, such as a collection made in the Schema Builder.
 */
async function entityKindOf(
  adapter: DrizzleAdapter,
  slug: string,
  config: RuleContextConfig
): Promise<EntityKind | null> {
  const declared = declaredKindOf(slug, config);
  if (declared !== null) return declared;
  // Loaded only for the one kind of operation that asks, never as the command line starts.
  const { findSlugOwner } = await import(
    "../../services/lib/resource-slug-guard"
  );
  return (await findSlugOwner(adapter, slug))?.resourceType ?? null;
}

/**
 * What holding `permission`, spelled as stored (`update-posts`), asks of the
 * gate, or undefined for one not spelled that way, which is refused as it is
 * rather than cut into a guessed action and resource. An action on a
 * collection or a Single the configuration declares is judged by that
 * entity's own gate, as the admin judges it, its code-defined rules
 * included; any other permission is a system grant, held as stored, with the
 * super-admin bypass. Resources may hold hyphens (`update-site-settings`);
 * actions don't.
 */
function needOf(
  permission: string,
  config: RuleContextConfig
): CommandNeed | undefined {
  // The list's own rule for a stored permission's spelling, so the two can't
  // disagree about what is one.
  if (!isStoredPermission(permission)) return undefined;
  const split = permission.indexOf("-");
  const action = permission.slice(0, split);
  const resource = permission.slice(split + 1);
  if (isGateAction(action)) {
    const kind = declaredKindOf(resource, config);
    if (kind !== null) {
      return {
        kind: "entity",
        action,
        entity: { kind, slug: resource },
      };
    }
  }
  return { kind: "system", anyOf: [{ action, resource }] };
}

/** Whether `action` is one a collection's or a Single's own gate judges. */
function isGateAction(action: string): action is AccessOperation {
  return ENTITY_ACTIONS.has(action);
}

/**
 * What taking `action` on `slug`, which the site has as `found`, asks of the gate. An action on a
 * collection or a Single is that entity's own gate's; one on a name the site doesn't have, and one
 * no gate judges (`restore`, `empty`), is the stored permission alone.
 *
 * A read of a collection is met by a rule that answers with a filter too, since everything an
 * operation judged this way shows comes from the handle it is given, as the person, which applies
 * the filter to every read: the entries, their total, the cursor and one entry by its ID. The
 * lookup that found the name says no more than that the site has it.
 */
function entityNeed(
  action: EntityPermissionAction,
  slug: string,
  found: EntityKind | null
): CommandNeed {
  if (found === null || !isGateAction(action)) {
    return { kind: "system", anyOf: [{ action, resource: slug }] };
  }
  return found === "collection" && action === "read"
    ? {
        kind: "entity",
        action,
        entity: { kind: found, slug },
        someEntries: true,
      }
    : { kind: "entity", action, entity: { kind: found, slug } };
}

/**
 * Whether `person` may take `action` on the collection or Single `entity` names, asked of its own
 * gate wherever it is defined: one made in the Schema Builder is judged as one in the
 * configuration is, a collection closed to super-admins included.
 *
 * The name is looked up first, which tells the person nothing: the database is on their own
 * machine.
 */
async function mayOnEntity(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: EntityPermissionAction,
  entity: { readonly kind: EntityKind; readonly slug: string },
  config: RuleContextConfig
): Promise<EntityAnswer> {
  const { slug } = entity;
  const found = await entityKindOf(adapter, slug, config);
  const need = entityNeed(action, slug, found);
  if ((await unmetNeeds(adapter, person, [need], config)).length > 0) {
    return found === "collection" &&
      isGateAction(action) &&
      (await mayOnSomeEntries(adapter, person, action, slug, config))
      ? { kind: "some-entries" }
      : { kind: "lacks-permission" };
  }
  return found === entity.kind ? { kind: "may" } : { kind: "not-found", found };
}

/**
 * Who a run through the local door acts as, from the command line gate's
 * answer (`runGateAnswer`): the person it settled, held to their permissions
 * on `adapter`'s database under `config`'s rules; no one on its
 * no-administrator answer, where setup work runs as no one; and, for a
 * database the gate does not hold or a run it has not yet passed, a caller
 * the run path refuses whatever the operation, since who asks is unknown.
 */
export function localCaller(
  adapter: DrizzleAdapter,
  gate: GateAnswer,
  config: RuleContextConfig
): RunCaller {
  switch (gate.kind) {
    case "no-administrator":
      return { kind: "none" };
    case "not-held":
    case "not-yet":
      return { kind: "unresolved" };
    case "person": {
      const { person } = gate;
      return {
        kind: "person",
        person: { id: person.userId, name: person.name },
        holds: async permission => {
          const need = needOf(permission, config);
          if (need === undefined) return false;
          return (
            (await unmetNeeds(adapter, person, [need], config)).length === 0
          );
        },
        isSuperAdmin: () =>
          isSuperAdminOrRefuse(person.userId, adapter.getDrizzle()),
        mayOnEntity: (action, entity) =>
          mayOnEntity(adapter, person, action, entity, config),
      };
    }
  }
}
