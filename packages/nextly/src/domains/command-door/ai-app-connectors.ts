/**
 * Who may connect AI apps: the site's setting, and the one rule that judges a
 * person by it.
 *
 * One `nextly_meta` record beside the AI access level's, under the same prefix,
 * so it belongs to this site alone and no content copy carries it. A person
 * let in by it is let in by a role of their own, assigned to them and in
 * force: a role another one inherits does not count, so what an owner ticks is
 * what they get. Super admins always may. A record this release cannot read
 * lets nobody in: an unreadable setting never opens anything.
 *
 * @module domains/command-door/ai-app-connectors
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { isSuperAdminOrThrow } from "../../services/lib/permissions";
import {
  AI_APP_CONNECTORS_DEFAULT,
  AI_APP_CONNECTORS_LABELS,
} from "../ai/ai-contract";
import { isAssignableRole } from "../auth/services/public-role";
import type { MetaService } from "../meta/services/meta-service";

import {
  AI_ACCESS_META_PREFIX,
  STORED_SETTING_CHANGE,
} from "./ai-access-level";

/** The one key the setting is stored under. */
export const AI_APP_CONNECTORS_META_KEY = `${AI_ACCESS_META_PREFIX}who-may-connect`;

/** The most roles one choice names. */
const ROLES_MAX = 100;

/** A role as the setting judges it, with its name for a person to read. */
export interface SiteRole {
  id: string;
  name: string;
  slug: string;
  isSystem: boolean;
}

/** One choice: who, and for `chosen` the ids of the roles, in order. */
export const AIAppConnectorsChoiceSchema = z.discriminatedUnion("who", [
  z.strictObject({ who: z.literal("default") }),
  z.strictObject({
    who: z.literal("chosen"),
    roleIds: z
      .array(z.string().min(1).max(191))
      .min(1)
      .max(ROLES_MAX)
      .transform(ids => [...new Set(ids)].sort()),
  }),
  z.strictObject({ who: z.literal("super-admins") }),
]);

/** @experimental One choice of who may connect AI apps. */
export type AIAppConnectorsChoice = z.infer<typeof AIAppConnectorsChoiceSchema>;

/** The stored record, parsed at the database boundary. */
const StoredConnectorsSchema = z.object({
  ...STORED_SETTING_CHANGE,
  choice: AIAppConnectorsChoiceSchema,
});

/**
 * The choice a meta entry holds: `default` for no entry, and null for a record
 * that cannot be read, which lets nobody in.
 */
export function connectorsChoiceOf(
  entry: { present: true; value: unknown } | { present: false }
): AIAppConnectorsChoice | null {
  if (!entry.present) return { who: "default" };
  return StoredConnectorsSchema.safeParse(entry.value).data?.choice ?? null;
}

/** How the setting reads now, for a person who may change it. */
export interface AIAppConnectorsState {
  /** The choice in force; null for a record that cannot be read. */
  choice: AIAppConnectorsChoice | null;
  /** The change that made it, or null when there is none: what a change names as seen. */
  version: string | null;
  changedAt: string | null;
}

/** The setting a meta entry holds, with the change that stored it. */
export function connectorsStateOf(
  entry: { present: true; value: unknown } | { present: false }
): AIAppConnectorsState {
  const { data } = StoredConnectorsSchema.safeParse(
    entry.present ? entry.value : null
  );
  return {
    choice: connectorsChoiceOf(entry),
    version: data?.changeId ?? null,
    changedAt: data?.changedAt ?? null,
  };
}

/**
 * A choice as a person reads it, its roles by name: those of `roles`, the ones
 * the site still has.
 */
export function connectorsLabel(
  choice: AIAppConnectorsChoice | null,
  roles: readonly SiteRole[]
): string {
  if (choice === null) return "a choice that could not be read";
  const label = AI_APP_CONNECTORS_LABELS[choice.who];
  if (choice.who !== "chosen") return label;
  const names = roles.filter(role => letsIn(choice, role)).map(r => r.name);
  return `${label} (${names.join(", ") || "none left"})`;
}

/**
 * The roles that can be somebody's, by name: all of the site's, or those with
 * these ids.
 */
export async function assignableRoles(
  adapter: DrizzleAdapter,
  ids?: readonly string[]
): Promise<SiteRole[]> {
  if (ids?.length === 0) return [];
  const rows = await adapter.select<Record<keyof SiteRole, unknown>>("roles", {
    columns: ["id", "name", "slug", "isSystem"],
    ...(ids && {
      where: { and: [{ column: "id", op: "IN" as const, value: [...ids] }] },
    }),
  });
  return rows
    .map(row => ({
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      isSystem: Boolean(row.isSystem),
    }))
    .filter(isAssignableRole)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether `choice` lets a holder of `role` in. */
export function letsIn(choice: AIAppConnectorsChoice, role: SiteRole): boolean {
  if (choice.who === "default") return AI_APP_CONNECTORS_DEFAULT.letsIn(role);
  return choice.who === "chosen" && choice.roleIds.includes(role.id);
}

/**
 * Whether the person may connect AI apps, and use one they connected: read
 * from the database on every call, so a change of the setting or of their
 * roles applies to the next request. Throws when any of it cannot be read;
 * the caller lets nobody in then.
 */
export async function mayConnectAIApps(
  site: { adapter: DrizzleAdapter; meta: Pick<MetaService, "getEntry"> },
  userId: string
): Promise<boolean> {
  const { adapter, meta } = site;
  const choice = connectorsChoiceOf(
    await meta.getEntry(AI_APP_CONNECTORS_META_KEY)
  );
  if (choice === null) return false;
  // The roles in force now, as an AI-app pass's own are read.
  const held = await cliCredentialStore(adapter).rolesInForce(userId);
  const roles = await assignableRoles(adapter, held);
  if (roles.some(role => letsIn(choice, role))) return true;
  return isSuperAdminOrThrow(userId, adapter.getDrizzle());
}
