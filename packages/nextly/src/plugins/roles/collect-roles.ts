import {
  isOwnerOnlyPermission,
  PRESET_ROLE_SLUGS,
  type PresetRoleSlug,
} from "../../auth/role-presets";
import type { NextlyServiceConfig } from "../../di/register";
import { PUBLIC_ROLE_SLUG } from "../../domains/auth/services/public-role";
import { NextlyError } from "../../errors/nextly-error";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import type { PluginRole, PluginRoleExclusion } from "../contributions";
import type { PluginDefinition } from "../plugin-context";
import { parsePermissionSlug } from "../routes/permission-slug";
import { renamedSlug } from "../served-collection-slug";

/** A role bundle resolved to its concrete, seedable shape. */
export interface CollectedRole {
  slug: string;
  name: string;
  description?: string;
  /** Permission slugs (`${action}-${resource}`) this role bundles. */
  permissionSlugs: string[];
  level: number;
  /** Declaring owner — `"app"` or the plugin name (provenance for logs). */
  owner: string;
  /** The preset a role kept in step is based on (`plugins/roles/kept-roles`). */
  basedOn?: PresetRoleSlug;
  /** What such a role leaves out of its preset; none when absent. */
  without?: PluginRoleExclusion[];
}

/**
 * Role slugs the system owns; a plugin/app may not redeclare them. Seeding
 * skips a role whose slug exists, so one declared under a built-in role's
 * slug would otherwise never be made, with nothing said.
 */
const RESERVED_ROLE_SLUGS = new Set([SUPER_ADMIN_SLUG, PUBLIC_ROLE_SLUG]);

/**
 * Fold every plugin's `contributes.roles` (and app-level `config.roles`) into a
 * deduped, collision-validated list of seedable role bundles. Pure — no DB
 * access. Runs over ALL plugins incl. disabled ones so declarative roles stay
 * deterministic across environments (D49 — same policy as the permission fold).
 *
 * Throws on:
 *  - the same slug declared by two sources (duplicate-role);
 *  - a slug that collides with a reserved system role (e.g. `super-admin`);
 *  - a role bundling a permission only owners grant (`manage-ai-access`):
 *    a configuration file or a plugin never opens what an owner decides.
 *
 * Permission-slug existence is validated later, at seed time (where the DB is) —
 * an unresolvable permission slug is logged and skipped, not a boot error.
 *
 * Reads only `roles` of the config, and asks for no more, so `nextly migrate`
 * folds the roles from the config it loads as a start does from its own.
 */
export function collectRoles(
  config: Pick<NextlyServiceConfig, "roles">,
  plugins: PluginDefinition[]
): CollectedRole[] {
  const seen = new Map<string, string>(); // slug -> first owner
  const out: CollectedRole[] = [];

  // The app names its collections as they are registered; a plugin names its
  // own by the slugs it declares, which a host may have renamed.
  const consider = (
    role: PluginRole,
    owner: string,
    renameResource: (resource: string) => string = resource => resource
  ): void => {
    const rename = (permissionSlug: string): string => {
      const { action, resource } = parsePermissionSlug(permissionSlug);
      const renamed = renameResource(resource);
      return renamed === resource ? permissionSlug : `${action}-${renamed}`;
    };
    const { slug } = role;

    // Folded: MySQL's collation reads `Client` and `client` as one role, so
    // two declarations differing only in case would keep one role in step
    // with both, each set written over the other's.
    const folded = slug.toLowerCase();
    const prev = seen.get(folded);
    if (prev !== undefined) {
      throw new Error(
        `NEXTLY_ROLE_COLLISION: role slug "${slug}" is declared by both "${prev}" and "${owner}". Role slugs must be unique.`
      );
    }
    // In any case: MySQL's collation reads `Public` as `public`, so a role
    // declared so would meet the built-in role there and be skipped.
    if (RESERVED_ROLE_SLUGS.has(slug.toLowerCase())) {
      throw new Error(
        `NEXTLY_ROLE_COLLISION: "${owner}" declares role slug "${slug}", which is reserved for a built-in system role.`
      );
    }

    // Judged as the role will hold them, after the host's renames: a rename
    // could otherwise make a permission only owners grant out of one that
    // reads as harmless where it is declared.
    const permissionSlugs = (role.permissionSlugs ?? []).map(rename);
    refuseOwnerOnly({ ...role, permissionSlugs }, owner);
    refuseUnknownPreset(role, owner);
    refusePresetSlugKeptInStep(role, owner);

    seen.set(folded, owner);
    out.push({
      slug,
      name: role.name,
      description: role.description,
      permissionSlugs,
      level: role.level ?? 0,
      owner,
      ...(role.basedOn === undefined ? {} : { basedOn: role.basedOn }),
      without: (role.without ?? []).map(exclusion => ({
        ...exclusion,
        resource: renameResource(exclusion.resource),
      })),
    });
  };

  for (const role of config.roles ?? []) consider(role, "app");
  for (const plugin of plugins) {
    const renameMap = plugin.renameMap ?? {};
    for (const role of plugin.contributes?.roles ?? []) {
      consider(role, plugin.name, resource => renamedSlug(renameMap, resource));
    }
  }

  return out;
}

/**
 * Refuse a declared role that bundles a permission only owners grant, naming
 * the role, who declared it and the permission: such a permission is given
 * to a role by an owner, in the admin, never by a configuration file or a
 * plugin.
 */
function refuseOwnerOnly(role: PluginRole, owner: string): void {
  const ownerOnly = (role.permissionSlugs ?? []).filter(isOwnerOnlyPermission);
  if (ownerOnly.length === 0) return;
  const declaredBy = owner === "app" ? "the Nextly config" : `"${owner}"`;
  const named = ownerOnly.map(slug => `"${slug}"`).join(", ");
  throw new NextlyError({
    code: "CONFIGURATION_ERROR",
    publicMessage:
      `Role "${role.slug}", declared by ${declaredBy}, bundles ${named}, which only an owner grants. ` +
      `Remove it from the role; an owner gives it to a role in the admin, on the Roles page.`,
    logContext: { role: role.slug, owner, permissions: ownerOnly },
  });
}

/**
 * Refuse a declared role based on a preset that does not exist, naming the
 * role, who declared it and the presets there are: TypeScript catches it in
 * a typed configuration, but a plain JavaScript one reaches here.
 */
function refuseUnknownPreset(role: PluginRole, owner: string): void {
  const basedOn: string | undefined = role.basedOn;
  if (basedOn === undefined) return;
  if ((PRESET_ROLE_SLUGS as readonly string[]).includes(basedOn)) return;
  const declaredBy = owner === "app" ? "the Nextly config" : `"${owner}"`;
  throw new NextlyError({
    code: "CONFIGURATION_ERROR",
    publicMessage: `Role "${role.slug}", declared by ${declaredBy}, is based on "${basedOn}", which is not a built-in role. Use one of: ${PRESET_ROLE_SLUGS.join(", ")}.`,
    logContext: { role: role.slug, owner, basedOn },
  });
}

/**
 * Refuse a role kept in step with a preset under a preset's own slug: it is
 * written at every start, and must never be taken for the preset. A role made
 * once under such a slug is left as it was, skipped where the preset exists.
 */
function refusePresetSlugKeptInStep(role: PluginRole, owner: string): void {
  if (role.basedOn === undefined) return;
  const slug = role.slug.toLowerCase();
  if (!(PRESET_ROLE_SLUGS as readonly string[]).includes(slug)) return;
  const declaredBy = owner === "app" ? "the Nextly config" : `"${owner}"`;
  throw new NextlyError({
    code: "CONFIGURATION_ERROR",
    publicMessage: `Role "${role.slug}", declared by ${declaredBy}, is kept in step with a preset under a slug reserved for a built-in system role. Give it a slug of its own.`,
    logContext: { role: role.slug, owner },
  });
}
