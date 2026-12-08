/**
 * The `local` door: the command line on the person's machine, against a
 * database on that machine.
 *
 * Who it acts as is the local owner the command line's gate resolved (the
 * person `nextly whoami` names), or no one while the database has no
 * administrator yet. Their permissions are asked through the gate the command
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
import type { ResolvedPerson } from "../../cli/local-owner/person";
import { Nextly } from "../../direct-api/nextly";
import type { RuleContextConfig } from "../../init/code-rule-context";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";

import type { RunCaller, SiteHandles } from "./request";

/**
 * What holding `permission`, spelled as stored (`update-posts`), asks of the
 * gate: an action on a collection or a Single the configuration declares,
 * where the gate judges that action with the entity's own rules; any other
 * permission as a system grant, held as stored, with the super-admin bypass.
 * The action is the part before the first hyphen: resources may hold hyphens
 * (`update-site-settings`), actions don't.
 */
export function needOf(
  permission: string,
  config: RuleContextConfig
): CommandNeed {
  const split = permission.indexOf("-");
  const action = permission.slice(0, split);
  const resource = permission.slice(split + 1);
  if (action === "read" || action === "update") {
    const kind = (config.collections ?? []).some(c => c.slug === resource)
      ? "collection"
      : (config.singles ?? []).some(s => s.slug === resource)
        ? "single"
        : undefined;
    if (kind !== undefined) {
      return { kind: "entity", action, entity: { kind, slug: resource } };
    }
  }
  return { kind: "system", anyOf: [{ action, resource }] };
}

/**
 * Who a run through the local door acts as: `person`, held to their
 * permissions on `adapter`'s database under `config`'s rules, or no one when
 * the gate found no administrator to act as (`person` undefined).
 */
export function localCaller(
  adapter: DrizzleAdapter,
  person: ResolvedPerson | undefined,
  config: RuleContextConfig
): RunCaller {
  if (person === undefined) return { kind: "none" };
  return {
    kind: "person",
    person: { id: person.userId, name: person.name },
    holds: async permission =>
      (await unmetNeeds(adapter, person, [needOf(permission, config)], config))
        .length === 0,
    isSuperAdmin: () =>
      isSuperAdminOrRefuse(person.userId, adapter.getDrizzle()),
  };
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
