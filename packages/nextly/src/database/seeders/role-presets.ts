/**
 * Applying the built-in role presets to a database.
 *
 * The presets THEMSELVES — what "Editor" means — are declared in
 * `auth/role-presets`, which takes no I/O and so can be read by callers that
 * only need to ask a predicate what it would grant. This module is the one use
 * of them that needs an adapter.
 *
 * They are re-exported here so every existing importer of this path keeps
 * working, and because a seeder is where most readers will look for them.
 *
 * @module database/seeders/role-presets
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  collectionOpenedPresets,
  formatPresetReachNotice,
  presetDeclarationsOf,
  presetReachNotice,
  presetReachOf,
  type PresetDeclarationSource,
} from "../../auth/preset-reach";
import {
  ROLE_PRESETS,
  resolvePreset,
  type PresetContext,
  type PresetPermission,
  type PresetReach,
  type RolePreset,
} from "../../auth/role-presets";
import type { RolePermissionService } from "../../domains/auth/services/role-permission-service";
import type { RoleService } from "../../domains/auth/services/role-service";
import {
  presetGrantsRecording,
  presetGrantsStanding,
  readPresetGrantsRelease,
  recordPresetGrantsRelease,
  type PresetGrantsRecording,
} from "../../domains/meta/preset-grants-release";
import { APP_OWNER } from "../../plugins/permissions/collect-permissions";
import type { ServiceContainer } from "../../services/index";
import { serviceContainerFor } from "../../services/service-container-for";
import type { Logger } from "../../services/shared";

import { createSeededRole } from "./create-seeded-role";

export {
  ROLE_PRESETS,
  resolvePreset,
  type PresetContext,
  type PresetPermission,
  type PresetReach,
  type RolePreset,
};

/**
 * Create the preset roles, and bring existing ones back in line with what
 * their predicate now resolves to.
 *
 * Re-synced on every boot, not created once. A preset that was right when it
 * was written goes stale the moment a collection is added: the role would
 * still exist, still be assigned, and quietly not cover the new content.
 * Super Admin already works this way — it re-ensures every permission on each
 * boot — and a preset is the same promise narrowed.
 *
 * The cost is that edits to a preset do not survive, which is why they are
 * system roles: they are the framework's, and an admin who wants a variant
 * builds a custom role on top of one rather than editing it underneath. That
 * keeps "Editor means Editor" true across every project, and leaves the
 * variant visible as its own role instead of hidden as a drifted copy.
 *
 * Presets are never assigned to anyone. Defining a role is not granting it.
 *
 * Inside a recording scope (`withPresetGrantsRecorded`, which `nextly
 * migrate` opens), every preset role's grants are set together with the
 * release record instead ({@link setPresetGrantsRecorded}).
 */
export async function seedRolePresets(
  adapter: DrizzleAdapter,
  logger: Logger,
  /**
   * The configuration whose collections' `grants.presets`, declared
   * permissions' `presets` and `presetGrants` open them to the presets.
   * Without one, nothing is opened by configuration: every collection the
   * grandfather record does not keep is closed to the presets.
   */
  declared: PresetDeclarationSource = {}
): Promise<void> {
  // Loaded when the presets are seeded, not by importing this module: the
  // container imports every core service.
  const container = await serviceContainerFor(adapter);
  const recording = presetGrantsRecording();
  if (recording !== undefined) {
    await setPresetGrantsRecorded(
      adapter,
      container,
      recording,
      logger,
      declared
    );
    return;
  }
  const roleService = container.roles;
  const rolePermissionService = container.rolePermissions;

  for (const { preset, permissionIds, keep } of await resolvePresetGrants(
    adapter,
    container,
    logger,
    declared
  )) {
    try {
      // Returns the row, not the id, despite the name.
      const existing = await roleService.findRoleIdBySlug(preset.slug);

      if (!existing) {
        await createSeededRole(
          roleService,
          {
            name: preset.name,
            slug: preset.slug,
            description: preset.description,
            level: preset.level,
            isSystem: true,
            permissionIds,
          },
          logger
        );
        continue;
      }

      // The presets resolve against the declared permissions only, so an
      // orphaned one is in no preset's set. Set by difference alone, that
      // took a preset's grant of it away at the start that orphaned it; an
      // orphan mark takes nothing away, so its grants are left as they are,
      // and are there as they were when it is declared again. A kept
      // permission the role holds is kept, decided under the role's lock.
      await rolePermissionService.setRolePermissions(
        String(existing.id),
        permissionIds,
        { leaveOrphanedGrants: true, keep }
      );
    } catch (error) {
      // One bad preset must not stop the rest, and must never stop boot.
      logger.warn?.(
        `Failed to seed role preset "${preset.slug}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
}

/**
 * The flows whose recorded preset seeding must set every preset role's grants
 * or fail ({@link withPresetGrantsRequired}).
 */
const presetGrantsRequired = new AsyncLocalStorage<true>();

/**
 * Runs `run` with a recorded preset seeding inside it ({@link
 * setPresetGrantsRecorded}) throwing when it could not set the grants, rather
 * than warning and going on: for a write whose own record must not commit
 * without them, as a plugin's install records the plugin installed, which is
 * what lets a production start serve it. The grants' transaction has rolled
 * back by then, so the caller's rolls back too and nothing is recorded.
 */
export function withPresetGrantsRequired<T>(run: () => Promise<T>): Promise<T> {
  return presetGrantsRequired.run(true, run);
}

/** A preset, the ids of the stored permissions it resolves to, and what its roles keep. */
interface PresetGrants {
  preset: RolePreset;
  permissionIds: string[];
  /**
   * The keys of the flagged permissions this preset's own `presets` no longer
   * name: whoever holds one keeps it, decided under the role's lock when the
   * grants are written.
   */
  keep?: ReadonlySet<string>;
}

/**
 * Each preset with the permissions it resolves to over the stored ones: the
 * one resolution both ways of seeding set the roles from.
 *
 * A collection's permissions reach a preset only where the configuration
 * opens the collection to it, or the grandfather record keeps it open
 * (`auth/preset-reach`). The record is written here, before any grant is set,
 * where this database has none yet: set by difference first, the presets
 * would lose every existing collection's grants at the first run after the
 * upgrade.
 *
 * A declared permission whose presets stop naming a role — or which names
 * none at all, the flag standing alone — is kept by whoever holds it
 * (`keepWhenPresetsDropIt`): the keys of the ones dropped travel with the
 * grants, and the write keeps what the role holds of them, decided under
 * the role's lock. A role without them — a new install's preset included —
 * is given none, and a drop the collection's opening decides is the site's
 * word, not undone.
 */
async function resolvePresetGrants(
  adapter: DrizzleAdapter,
  container: ServiceContainer,
  logger: Logger,
  declared: PresetDeclarationSource
): Promise<PresetGrants[]> {
  const [
    { CollectionRegistryService },
    { MetaService },
    { grandfatheredPresetGrants },
  ] = await Promise.all([
    import("../../domains/collections/services/collection-registry-service"),
    import("../../domains/meta/services/meta-service"),
    import("../../domains/meta/preset-grants-grandfathered"),
  ]);
  // As stored: the grants are written from them.
  const collectionSlugs = (
    await new CollectionRegistryService(adapter, logger).getAllLabels({
      forWrite: true,
    })
  ).map(({ slug }) => String(slug));
  const collections = new Set(collectionSlugs);
  const presetRoleIds = async () => {
    const found: Array<{ slug: string; id: string }> = [];
    for (const { slug } of ROLE_PRESETS) {
      const role = await container.roles.findRoleIdBySlug(slug);
      if (role) found.push({ slug, id: String(role.id) });
    }
    return found;
  };
  const grandfathered = await grandfatheredPresetGrants({
    meta: new MetaService(adapter, logger),
    presetRolesExist: async () => (await presetRoleIds()).length > 0,
    presetHoldings: async () => {
      const holdings = new Map<string, string[]>();
      for (const { slug, id } of await presetRoleIds()) {
        for (const {
          resource,
        } of await container.rolePermissions.listRolePermissions(id)) {
          if (!collections.has(resource)) continue;
          const presets = holdings.get(resource) ?? [];
          if (!presets.includes(slug)) presets.push(slug);
          holdings.set(resource, presets);
        }
      }
      return holdings;
    },
  });
  const declarations = presetDeclarationsOf(declared);
  const inputs = {
    collectionSlugs,
    declarations,
    grandfathered,
  };
  tellPresetReach(formatPresetReachNotice(presetReachNotice(inputs)), logger);
  const reach = presetReachOf(inputs);

  const all = await container.permissions.listPermissions({ limit: 100000 });
  const permissions = all.data.map(p => ({
    id: String(p.id),
    action: String(p.action),
    resource: String(p.resource),
    owner: p.owner ?? null,
    group: p.group ?? null,
  }));

  // The permissions workflows seed, which no preset grants: those the published workflows seed
  // (boot publishes them before it seeds the presets), and any row stored under the workflow
  // group, which a workflow seeded before it was detached or its action renamed.
  const [
    { registeredWorkflows },
    { isWorkflowSeededRow, workflowSeededPermissions },
  ] = await Promise.all([
    import("../../domains/workflows/registry"),
    import("../../domains/workflows/permissions"),
  ]);
  const attached = workflowSeededPermissions(registeredWorkflows());
  const isWorkflow = (p: (typeof permissions)[number]) =>
    attached(p) || isWorkflowSeededRow(p);

  // A flagged permission's resource and owner, matched to collections the
  // way the reach matches them: in lower case, against the registry's slugs.
  const collectionByLower = new Map(
    collectionSlugs.map(slug => [slug.toLowerCase(), slug])
  );
  const flaggedByKey = new Map(
    permissions.map(p => [
      `${p.action.toLowerCase()}:${p.resource.toLowerCase()}`,
      { resource: p.resource.toLowerCase(), owner: p.owner },
    ])
  );

  return ROLE_PRESETS.map(preset => {
    const matched = resolvePreset(preset, permissions, reach, isWorkflow);
    // The flagged permissions this preset's own `presets` dropped: the ones
    // the seeding keeps for whoever holds them — and, where a list exists,
    // only where the reach still permits the role. The reach asks the
    // collection's opening of a plugin's permission alone, exactly as
    // `presetReachOf` asks it: the app's own declaration keeps the presets
    // it names, and a closure never decides for it. A drop the collection's
    // opening decides, alone or stacked on the presets' drop, is the site's
    // word, and none of these. A declaration with no list at all consults
    // neither: retention is the flag's promise there.
    const keep = new Set(
      [...declarations.kept].filter(key => {
        const named = declarations.permissions.get(key);
        if (named === undefined) return true;
        if (named.includes(preset.slug)) return false;
        const flagged = flaggedByKey.get(key);
        const slug =
          flagged === undefined || flagged.owner === APP_OWNER
            ? undefined
            : collectionByLower.get(flagged.resource);
        return (
          slug === undefined ||
          collectionOpenedPresets(declarations, grandfathered, slug).includes(
            preset.slug
          )
        );
      })
    );
    return {
      preset,
      permissionIds: permissions
        .filter(p => matched.includes(p))
        .map(p => p.id),
      ...(keep.size > 0 ? { keep } : {}),
    };
  });
}

/**
 * Set every preset role's grants and record the running release with them,
 * in ONE transaction, or leave every grant as it is where a newer release is
 * recorded.
 *
 * The record names the release whose rules every preset role's grants
 * follow, so the roles are made where missing and their grants replaced on
 * the one transaction the record is written on: a failure anywhere, a role
 * that cannot be made included, rolls back every role's grants and the
 * record together, and is logged as a warning, as a preset the unrecorded
 * seeding cannot set is, so the rest of the run goes on. The record keeps
 * the newest release: it is written only where the running release is
 * newer, or none is recorded (`presetGrantsStanding`).
 *
 * Where a newer release is recorded, nothing is written and the scope is told
 * which release the grants were left to. The recorded release is read first
 * without a transaction, so a run from an older release, or one finding every
 * role and the record settled, opens none; it is read again, locked, inside
 * the transaction, which decides.
 */
async function setPresetGrantsRecorded(
  adapter: DrizzleAdapter,
  container: ServiceContainer,
  recording: PresetGrantsRecording,
  logger: Logger,
  declared: PresetDeclarationSource
): Promise<void> {
  // Loaded here, as the container is: a start that imports this module and
  // records nothing never loads them.
  const [
    { MetaService },
    { afterGrantsChanged, afterRoleGrantsChanged, changingRoleGrants },
  ] = await Promise.all([
    import("../../domains/meta/services/meta-service"),
    import("../../domains/auth/services/role-grants-changed"),
  ]);
  const meta = new MetaService(adapter, logger);
  const read = presetGrantsStanding(
    await readPresetGrantsRelease(meta),
    recording.release
  );
  if (read.kind === "leave") {
    recording.leftTo = read.recorded;
    return;
  }

  // Typed by their classes, which the container's getters return.
  const roleService: RoleService = container.roles;
  const rolePermissionService: RolePermissionService =
    container.rolePermissions;
  const resolved = await resolvePresetGrants(
    adapter,
    container,
    logger,
    declared
  );
  const settled = async (): Promise<boolean> => {
    for (const { preset, permissionIds, keep } of resolved) {
      const existing = await roleService.findRoleIdBySlug(preset.slug);
      if (
        !existing ||
        !(await rolePermissionService.rolePermissionsSettled(
          String(existing.id),
          permissionIds,
          { leaveOrphanedGrants: true, keep }
        ))
      ) {
        return false;
      }
    }
    return true;
  };
  if (read.record === undefined && (await settled())) return;

  // The content expiry this change owes is queued before it is written.
  await changingRoleGrants(async () => {
    let changed: string[] = [];
    let leftTo: string | undefined;
    try {
      await adapter.transaction(async tx => {
        // Started afresh by an attempt the adapter retries.
        changed = [];
        leftTo = undefined;
        const executor = tx.getDrizzle();
        const standing = presetGrantsStanding(
          await readPresetGrantsRelease(meta, executor, { lock: true }),
          recording.release
        );
        if (standing.kind === "leave") {
          leftTo = standing.recorded;
          return;
        }
        for (const { preset, permissionIds, keep } of resolved) {
          const role = await roleService.ensureSystemRoleOn(tx, {
            name: preset.name,
            slug: preset.slug,
            description: preset.description,
            level: preset.level,
          });
          // Orphaned permissions' grants are left as they are, as the
          // unrecorded seeding leaves them; a kept permission the role
          // holds is kept, decided under the role's lock.
          if (
            await rolePermissionService.replaceRolePermissionsOn(
              tx,
              role.id,
              permissionIds,
              { leaveOrphanedGrants: true, keep }
            )
          ) {
            changed.push(role.id);
          }
        }
        if (standing.record !== undefined) {
          await recordPresetGrantsRelease(meta, executor, standing.record);
        }
      });
    } catch (error) {
      // Where the caller's own record needs the grants, it fails with them.
      if (presetGrantsRequired.getStore() === true) throw error;
      // As the unrecorded seeding treats a preset it cannot set, the run goes
      // on, said; set together, none of the preset roles' grants changed, and
      // the next run sets them all again.
      logger.warn?.(
        `The preset roles' grants were not set, so none of them changed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return;
    }
    recording.leftTo = leftTo;
    // Announced once the transaction has committed: each changed role's
    // cached answers retired, then the scheduled releases checked once.
    for (const roleId of changed) {
      await afterRoleGrantsChanged(roleId, { recheckReleases: false });
    }
    if (changed.length > 0) await afterGrantsChanged();
  });
}

/**
 * Logs which collections the preset roles reach only by the grandfather
 * record (a warning, since they close the day the configuration says nothing
 * and the record is gone) and which they reach not at all (for information).
 * Said at each seeding, which is each development start and each `nextly
 * migrate`, so it is seen until the configuration speaks for each one.
 */
function tellPresetReach(
  { kept, closed }: { kept: string | null; closed: string | null },
  logger: Logger
): void {
  if (kept !== null) logger.warn?.(kept);
  if (closed !== null) logger.info?.(closed);
}
