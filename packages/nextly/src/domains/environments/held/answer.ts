/**
 * What the admin shows of a held site: why it is held, in terms a reader can
 * say in words, how many of each kind wait, and whether the signed-in person
 * may adopt it or whom to ask.
 *
 * Read by every signed-in person: the banner shows to all of them. Nothing
 * here carries a project's identity, a database's fingerprint or an address,
 * only what the words need: the stamp's environment and the deploy's, where
 * the deploy's came from, and whether the held site runs on the stamped
 * database itself.
 *
 * Who may adopt, until adopting has permissions of its own: a super admin as
 * any environment, and an admin as staging or local. Production is the super
 * admins' alone.
 *
 * @module domains/environments/held/answer
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { isProductionStart } from "../../../init/production-start";
import {
  isSuperAdmin,
  resolveUserRoles,
} from "../../../services/lib/permissions";
import type { Logger } from "../../../shared/types";
import { superAdmins } from "../../auth/api-key-expiry-alerts";
import { RoleService } from "../../auth/services/role-service";
import type { EnvironmentSource, SiteEnvironment } from "../environments";
import type { HeldReason, SiteEnvironmentState } from "../service";

import type { HeldMode } from "./gate";
import type { HeldReasonView } from "./reason";
import { countHeldWaiting, type HeldWaiting } from "./waiting";

/** The built-in role whose holders may adopt as staging or local. */
const ADMIN_ROLE_SLUG = "admin";

/** How many people the banner names for someone who may not adopt. */
const NAMED_ADOPTERS = 3;

/** A held site, as the banner reads it. @experimental */
export interface HeldSiteView {
  held: true;
  environment: SiteEnvironment;
  source: EnvironmentSource;
  /**
   * How the site was started, where the environment came from where the
   * database is: `next dev` or `next start`. Null otherwise.
   */
  runMode: "next dev" | "next start" | null;
  reason: HeldReasonView;
  /** Whether the site runs on the very database its stamp was written in. */
  sameDatabase: boolean;
  waiting: HeldWaiting[];
  adopt: {
    /** Whether the signed-in person may adopt the database as this deploy's environment. */
    may: boolean;
    /** Up to three people who may, super admins first, each by name. */
    ask: string[];
  };
}

/** What the admin is told about the running site. @experimental */
export type HeldAnswer = { held: false } | HeldSiteView;

/** Why a site is held, narrowed to what the words need. */
function reasonView(reason: HeldReason, sameDatabase: boolean): HeldReasonView {
  switch (reason.kind) {
    case "unknown-environment-value":
      return {
        kind: reason.kind,
        value: reason.value,
        allowed: reason.allowed,
      };
    case "differs-from-stamp":
      return {
        kind: reason.kind,
        stamped: reason.stamped,
        environment: reason.environment,
      };
    case "another-host-project":
      return { kind: reason.kind, host: reason.current.host, sameDatabase };
    case "stamp-unreadable":
      return { kind: reason.kind };
  }
}

/**
 * Why the site is held, as the admin words it, or null where it is not held:
 * the one reading the banner and System health both take.
 *
 * @experimental
 */
export function heldReasonOf(
  state: Pick<SiteEnvironmentState, "heldReason">,
  mode: HeldMode
): HeldReasonView | null {
  if (!mode.held || state.heldReason === null) return null;
  // On the stamped database itself the held site holds nothing waiting, so
  // `holdsWaiting` is false exactly there (`gate`).
  return reasonView(state.heldReason, !mode.holdsWaiting);
}

/** What adopting reads: the adapter its roles are read through, and a log. */
export interface AdopterDeps {
  adapter: DrizzleAdapter;
  logger: Logger;
}

/** The id of the built-in admin role, or null where the site has none. */
async function adminRoleId(deps: AdopterDeps): Promise<string | null> {
  const role = await new RoleService(
    deps.adapter,
    deps.logger
  ).findRoleIdBySlug(ADMIN_ROLE_SLUG);
  return role === null ? null : String(role.id);
}

/**
 * Whether the person `userId` may adopt a copy as `environment`: a super
 * admin always, an admin as staging or local. The one answer the banner asks
 * of the signed-in person and of each person it may name.
 */
async function mayAdoptAs(
  deps: AdopterDeps,
  userId: string,
  environment: SiteEnvironment,
  adminRole?: string | null
): Promise<boolean> {
  if (await isSuperAdmin(userId)) return true;
  if (environment === "production") return false;
  const admin = adminRole === undefined ? await adminRoleId(deps) : adminRole;
  return admin !== null && (await resolveUserRoles(userId)).roleIds.has(admin);
}

/** The ids of the people holding the admin role directly. */
async function directAdmins(
  deps: AdopterDeps,
  adminRole: string | null
): Promise<string[]> {
  if (adminRole === null) return [];
  const rows = await deps.adapter.select<{ userId: unknown }>("user_roles", {
    columns: ["userId"],
    where: { and: [{ column: "roleId", op: "=", value: adminRole }] },
  });
  return rows.map(row => String(row.userId));
}

/**
 * Up to `NAMED_ADOPTERS` active people who may adopt as `environment`, by
 * name: the super admins first, then the admins, each in name order, so the
 * line reads the same at every load. A person with no name is left out.
 */
async function namedAdopters(
  deps: AdopterDeps,
  environment: SiteEnvironment
): Promise<string[]> {
  const supers = new Set(await superAdmins(deps.adapter));
  const adminRole = await adminRoleId(deps);
  const admins =
    environment === "production" ? [] : await directAdmins(deps, adminRole);
  const candidates = [...new Set([...supers, ...admins])];
  if (candidates.length === 0) return [];
  const rows = await deps.adapter.select<{
    id: unknown;
    name: unknown;
    isActive: unknown;
  }>("users", {
    columns: ["id", "name", "isActive"],
    where: { and: [{ column: "id", op: "IN", value: candidates }] },
  });
  const people: Array<{ name: string; superAdmin: boolean }> = [];
  for (const row of rows) {
    const id = String(row.id);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    // SQLite stores a boolean as 0 or 1.
    if (name === "" || !row.isActive) continue;
    if (!(await mayAdoptAs(deps, id, environment, adminRole))) continue;
    people.push({ name, superAdmin: supers.has(id) });
  }
  people.sort(
    (a, b) =>
      Number(b.superAdmin) - Number(a.superAdmin) ||
      a.name.localeCompare(b.name)
  );
  return people.slice(0, NAMED_ADOPTERS).map(person => person.name);
}

/**
 * What the admin is told about the running site, for the signed-in person
 * `userId` (null for an API key, which adopts nothing here).
 *
 * @experimental
 */
export async function readHeldAnswer(
  deps: AdopterDeps & {
    state: SiteEnvironmentState;
    mode: HeldMode;
    userId: string | null;
  }
): Promise<HeldAnswer> {
  const { state, mode } = deps;
  const reason = heldReasonOf(state, mode);
  if (reason === null) return { held: false };
  // A bad `NEXTLY_ENV` is fixed by the deploy, never by adopting.
  const adoptable = reason.kind !== "unknown-environment-value";
  const may =
    adoptable && deps.userId !== null
      ? await mayAdoptAs(deps, deps.userId, state.environment)
      : false;
  const ask =
    adoptable && !may ? await namedAdopters(deps, state.environment) : [];
  return {
    held: true,
    environment: state.environment,
    source: state.source,
    runMode:
      state.source === "database-location"
        ? isProductionStart()
          ? "next start"
          : "next dev"
        : null,
    reason,
    sameDatabase: !mode.holdsWaiting,
    waiting: await countHeldWaiting(deps.adapter),
    adopt: { may, ask },
  };
}
