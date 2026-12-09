/**
 * The `local` door: the command line on the person's machine, against a
 * database on that machine.
 *
 * Who it acts as is what the command line's gate answered: the local owner
 * it resolved (the person `nextly whoami` names), or no one while the
 * database has no administrator yet; any other answer is refused. Their permissions are asked through the gate the command
 * line already holds them to (`cli/local-owner/permitted.ts`), with the same
 * code-defined rules the admin applies, so the run path and the command line
 * can't answer one permission two ways. Its handle to the site's data is the
 * Direct API: checked as the person, and trusted only for maintenance.
 *
 * @module operations/run/local-door
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { CommandNeed } from "../../cli/local-owner/command-needs";
import { unmetNeeds } from "../../cli/local-owner/permitted";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import { Nextly } from "../../direct-api/nextly";
import type { RuleContextConfig } from "../../init/code-rule-context";
import type { AccessOperation } from "../../services/access/types";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";
import { isStoredPermission } from "../start-up-checks";

import type { RunCaller, SiteHandles } from "./request";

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
  if (ENTITY_ACTIONS.has(action)) {
    const kind = (config.collections ?? []).some(c => c.slug === resource)
      ? "collection"
      : (config.singles ?? []).some(s => s.slug === resource)
        ? "single"
        : undefined;
    if (kind !== undefined) {
      return {
        kind: "entity",
        action: action as AccessOperation,
        entity: { kind, slug: resource },
      };
    }
  }
  return { kind: "system", anyOf: [{ action, resource }] };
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
      };
    }
  }
}

/**
 * The local door's handle to the site's data: the Direct API checked as the
 * person for `person` access, and trusted for `maintenance`, the one kind
 * that runs without access checks. The service layer must be booted.
 */
export const LOCAL_SITE: SiteHandles = Object.freeze<SiteHandles>({
  forAccess(access) {
    return access.kind === "person"
      ? { nextly: new Nextly({ user: { id: access.person.id } }) }
      : { nextly: new Nextly({ overrideAccess: true }) };
  },
});
