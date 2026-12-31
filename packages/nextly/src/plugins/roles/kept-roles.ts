/**
 * Roles a plugin or the app declares `basedOn` a built-in preset: made as
 * built-in roles and brought back, at every development start and every
 * `nextly migrate`, to what the preset holds on the site less what they leave
 * out (`derive-role`).
 *
 * Kept in step rather than made once for the reason the presets are: a role
 * that reaches "every collection the Editor reaches" goes stale the first time
 * a collection is added, and one a release ships is corrected only if the
 * next start may write it. Being built in, an administrator changes one by
 * copying it, so no administrator's edit is ever written over.
 *
 * Which roles this keeps is recorded, one `nextly_meta` row per role slug
 * written before the role is made. Only a built-in role so recorded is ever
 * written: a role of the site's own under the slug, or a built-in role this
 * never made, is left exactly as it is, and each start says so. A recorded role
 * no longer declared, its plugin removed, is released: it becomes an ordinary
 * role holding what it held, and its record goes.
 *
 * @module plugins/roles/kept-roles
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";

import { createSeededRole } from "../../database/seeders/create-seeded-role";
import { toDialectBool } from "../../domains/auth/services/role/utils";
import { MetaService } from "../../domains/meta/services/meta-service";
import { BaseService } from "../../services/base-service";
import type { ServiceContainer } from "../../services/index";
import type { Logger } from "../../services/shared";

import type { CollectedRole } from "./collect-roles";
import { derivedPermissionIds } from "./derive-role";

/**
 * The `nextly_meta` key prefix a kept role's record is stored under, one row
 * per role slug, its value the role's declaring owner. One row each, written
 * with an insert that does nothing where it exists, so two starts at once
 * never lose a record to each other's write.
 */
const KEPT_ROLE_META_PREFIX = "plugin-role-kept.";

/** The record key of the kept role `slug`. */
function recordKey(slug: string): string {
  return `${KEPT_ROLE_META_PREFIX}${slug}`;
}

/** A declared role kept in step with a preset. */
type KeptRole = CollectedRole & {
  basedOn: NonNullable<CollectedRole["basedOn"]>;
};

/** Whether `role` is one this module keeps. */
export function isKeptRole(role: CollectedRole): role is KeptRole {
  return role.basedOn !== undefined;
}

/**
 * The one write to a role row this module makes itself: releasing a kept
 * role, which no role service offers because a built-in role is otherwise
 * never made ordinary. Its grants, name and slug are left as they are.
 */
class KeptRoleRelease extends BaseService {
  async release(roleId: string): Promise<void> {
    const { roles } = this.tables;
    await this.db
      .update(roles)
      .set({ isSystem: toDialectBool(false) })
      .where(eq(roles.id, roleId));
  }
}

/** Who declared `role`, as a sentence names it. */
function declaredBy(role: CollectedRole): string {
  return role.owner === "app" ? "the Nextly config" : role.owner;
}

/**
 * Make each of `kept` that is missing, and bring each this module made back
 * to its preset's set less what it leaves out. With `releaseUndeclared`, a
 * role this module made that nothing declares any longer is released; give
 * it only where `kept` comes from every plugin the site has, never from a
 * single plugin's install, where every other plugin's roles would look
 * undeclared.
 *
 * Each role is judged on its own: one that fails is said, and the rest go on.
 */
export async function keepRolesInStep(
  adapter: DrizzleAdapter,
  container: ServiceContainer,
  kept: readonly KeptRole[],
  logger: Logger,
  options: {
    releaseUndeclared: boolean;
    /**
     * Slugs that name no one permission (`seedPluginRoles`). A role naming one
     * waits whole, as it is: set without it, it would lose what it holds by it.
     */
    ambiguous?: ReadonlySet<string>;
  }
): Promise<void> {
  const meta = new MetaService(adapter, logger);
  if (kept.length > 0) {
    // One bulk read: every stored permission, slug to id.
    const all = await container.permissions.listPermissions({ limit: 100000 });
    const stored = new Map(all.data.map(p => [p.slug, p.id]));
    for (const role of kept) {
      const shared = role.permissionSlugs.filter(slug =>
        options.ambiguous?.has(slug)
      );
      if (shared.length > 0) {
        logger.warn?.(
          `Role "${role.slug}" (${role.owner}) was left as it is: it names ${shared.map(slug => `"${slug}"`).join(" and ")}, a slug two permissions have between them. It is kept in step with "${role.basedOn}" again once the slug names one.`
        );
        continue;
      }
      try {
        await keepOne(container, meta, role, stored, logger);
      } catch (error) {
        logger.warn?.(
          `Failed to keep role "${role.slug}" (${role.owner}) in step with "${role.basedOn}": ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
  }
  if (options.releaseUndeclared) {
    await releaseUndeclared(adapter, container, meta, kept, logger);
  }
}

/** Make `role`, or bring it back to its set, or say why neither was done. */
async function keepOne(
  container: ServiceContainer,
  meta: MetaService,
  role: KeptRole,
  stored: ReadonlyMap<string, string>,
  logger: Logger
): Promise<void> {
  const permissionIds = await keptSetOf(container, role, stored, logger);
  if (permissionIds === undefined) return;
  const existing = await container.roles.findRoleIdBySlug(role.slug);
  if (!existing) {
    await makeKept(container, meta, role, permissionIds, logger);
    return;
  }
  if (!(await keptByThis(container, meta, existing.id, role.slug))) {
    logger.warn?.(
      `Role "${role.slug}" ("${role.name}", declared by ${declaredBy(role)}) was not made: this site already has a role with the slug "${role.slug}" that is not kept in step (one made on the site, or one released when the plugin that declared it was removed), which is left as it is. Rename that role's slug to have this one made.`
    );
    return;
  }
  // Now declared by `role.owner`: the record says so, so a release judges it
  // by who declares it today (the app's role, taken over from a removed
  // plugin, is never released by a migrate).
  await recordOwner(meta, role);
  await container.rolePermissions.setRolePermissions(
    existing.id,
    permissionIds,
    // As the presets: an orphaned permission's grant is left, not taken, so
    // it is there again if its permission is declared again. Such a grant
    // decides nothing while its permission is orphaned, and the first
    // seeding after it is declared again sets the role by difference.
    { leaveOrphanedGrants: true }
  );
}

/**
 * The ids `role` holds: its preset role's stored permissions less what it
 * leaves out, plus what it names; or `undefined`, said, while the preset
 * role does not exist yet (a start whose presets were not made: the next one
 * makes this).
 */
async function keptSetOf(
  container: ServiceContainer,
  role: KeptRole,
  stored: ReadonlyMap<string, string>,
  logger: Logger
): Promise<string[] | undefined> {
  const preset = await container.roles.findRoleIdBySlug(role.basedOn);
  if (!preset) {
    logger.warn?.(
      `Role "${role.slug}" (${role.owner}) was not made yet: the "${role.basedOn}" role it is based on does not exist yet.`
    );
    return undefined;
  }
  return derivedPermissionIds(
    await container.rolePermissions.listRolePermissions(preset.id),
    { without: role.without ?? [], permissionSlugs: role.permissionSlugs },
    stored
  );
}

/** Record `role.owner` as who declares the kept role `role.slug`, where it is not already. */
async function recordOwner(meta: MetaService, role: KeptRole): Promise<void> {
  const key = recordKey(role.slug);
  if ((await meta.get(key)) !== role.owner) await meta.upsert(key, role.owner);
}

/**
 * Whether the role `roleId` under `slug` is one this module keeps: built in
 * AND recorded. Either alone is not enough: a site's own role is never built
 * in, and a built-in role this never made has no record.
 */
async function keptByThis(
  container: ServiceContainer,
  meta: MetaService,
  roleId: string,
  slug: string
): Promise<boolean> {
  const current = await container.roles.getRoleById(roleId);
  return current.isSystem && (await meta.get(recordKey(slug))) !== null;
}

/**
 * Make `role` holding `permissionIds`, built in, unless a role of the site's
 * own already has its name, which is said and left as it is.
 */
async function makeKept(
  container: ServiceContainer,
  meta: MetaService,
  role: KeptRole,
  permissionIds: string[],
  logger: Logger
): Promise<void> {
  if (await container.roles.getRoleByName(role.name)) {
    logger.warn?.(
      `Role "${role.slug}" ("${role.name}", declared by ${declaredBy(role)}) was not made: this site already has a role named "${role.name}", which is left as it is. Rename that role to have this one made.`
    );
    return;
  }
  // Recorded before it is made: a start that stops between the two leaves a
  // record with no role, which the next start makes; the other order would
  // leave a built-in role nothing may write.
  await meta.insertIfAbsent(recordKey(role.slug), role.owner);
  await createSeededRole(
    container.roles,
    {
      name: role.name,
      slug: role.slug,
      description: role.description,
      level: role.level,
      isSystem: true,
      permissionIds,
    },
    logger
  );
}

/**
 * Release each recorded role a plugin declared that is no longer in `kept`:
 * an ordinary role from now on, holding what it held, so nobody it is given
 * to gains or loses anything and an administrator may change or delete it.
 * Only a built-in role is changed; the record goes either way.
 *
 * A role the app declares is never released here: `nextly migrate` reads a
 * configuration without the app's own roles, where every one of them would
 * look undeclared.
 */
async function releaseUndeclared(
  adapter: DrizzleAdapter,
  container: ServiceContainer,
  meta: MetaService,
  kept: readonly KeptRole[],
  logger: Logger
): Promise<void> {
  const declared = new Set(kept.map(role => role.slug));
  const release = new KeptRoleRelease(adapter, logger);
  const records = await meta.entriesWithPrefix(KEPT_ROLE_META_PREFIX);
  for (const { key, value } of records) {
    const slug = key.slice(KEPT_ROLE_META_PREFIX.length);
    if (declared.has(slug) || value === "app") continue;
    await releaseOne(container, meta, release, slug, logger).catch(
      (error: unknown) => {
        logger.warn?.(
          `Failed to release role "${slug}": ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    );
  }
}

/** Release the recorded role `slug` where it is still built in, then drop its record. */
async function releaseOne(
  container: ServiceContainer,
  meta: MetaService,
  release: KeptRoleRelease,
  slug: string,
  logger: Logger
): Promise<void> {
  const existing = await container.roles.findRoleIdBySlug(slug);
  const builtIn =
    existing !== null &&
    (await container.roles.getRoleById(existing.id)).isSystem;
  if (existing !== null && builtIn) {
    await release.release(existing.id);
    logger.info?.(
      `Role "${slug}" is no longer declared, so it is now an ordinary role: it keeps what it holds, and can be changed or deleted on the Roles page.`
    );
  }
  await meta.delete(recordKey(slug));
}
