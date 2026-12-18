/**
 * What the code-first sync shares: the table work it gathers, the tables it
 * creates, the deferrals it publishes and the access code declares.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  declareClosedToSuperAdmin,
  useStoredClosedMarks,
} from "../../auth/access/closed-to-super-admin";
import type { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import { toCodeFirstCollectionConfig } from "../../domains/collections/services/collection-sync-service";
import type { MetaService } from "../../domains/meta";
import { readStoredClosedMarks } from "../../domains/meta/closed-to-super-admin-marks";
import {
  collectionOwner,
  pluginEntitySources,
} from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import type { DesiredSchema } from "../../domains/schema/pipeline/types";
import type { DeferrableEntityKind } from "../../domains/widgets/deferred-entities";
import { markStartIncomplete } from "../../init/boot-apply";
import { codeDefinedAccessTargets } from "../../init/code-rule-context";
import { unwrittenSlugs } from "../../init/sync-outcome";
import type { CodeFirstCollectionConfig } from "../../services/collections/collection-registry-service";
import type { Logger } from "../../services/shared";
import { container } from "../container";

import type { NextlyServiceConfig } from "./service-config";

/**
 * Syncs code-first collections from `transformedConfig.collections` to the
 * DB registry, registers their access rules, and (when possible)
 * auto-creates their tables so plugin-provided collections work without
 * a separate CLI run.
 */
/**
 * Publish every code-defined `access` block to the RBAC service.
 *
 * The access decision resolves these from an in-memory registry, and a slug missing
 * from it falls through to the caller's stored permissions — so a rule that is
 * never registered does not fail closed, it stops applying. A restrictive
 * `access.read` silently stops restricting.
 *
 * Registration therefore runs for its own reasons rather than as a step of the
 * collection sync: a config with no code-first collections still has Singles
 * whose rules have to apply, and the sync returns early for exactly that config.
 */
export function registerCodeDefinedAccess(
  transformedConfig: NextlyServiceConfig
): void {
  const rbacService = container.get<RBACAccessControlService>(
    "rbacAccessControlService"
  );
  // Which collections the configuration closes to super-admin, and how the
  // marks set in the admin are read: registered with the rules, so every way
  // in that asks the rules asks these too.
  declareClosedToSuperAdmin(transformedConfig.collections ?? []);
  useStoredClosedMarks(executor =>
    readStoredClosedMarks(container.get<MetaService>("metaService"), executor)
  );
  // The targets a command asks the same rules through (`codeDefinedAccessTargets`).
  for (const target of codeDefinedAccessTargets(transformedConfig)) {
    if (target.kind === "collection") {
      rbacService.registerCollectionAccess(target.slug, target.access);
    } else {
      rbacService.registerSingleAccess(target.slug, target.access);
    }
  }
}

/**
 * Replace one kind's deferral set from a boot sync that actually RAN.
 *
 * 🔴 Called only after the sync resolved, never from the reset that precedes
 * it. `resetWidgetRegistries` runs before any metadata has been synced, so
 * clearing there would publish "nothing is withheld" on the strength of work
 * that has not happened -- and the sync can then fail and be caught, leaving
 * the registry as stale as the previous reload found it while the set says
 * otherwise. Replacing it HERE means a previous boot's refusal is cleared by
 * the pass that earned the right to clear it, and retained when the sync
 * throws, because this line is never reached.
 *
 * The set is the slugs whose registry WRITE did not land -- not everything the
 * sync reported an error for. A slug that errored AFTER its row was written
 * has current metadata, and withholding its source would hide a working card.
 */
export async function publishBootDeferrals(
  kind: DeferrableEntityKind,
  syncResult: unknown
): Promise<void> {
  const { setDeferredEntities } = await import(
    "../../domains/widgets/deferred-entities"
  );
  setDeferredEntities(kind, unwrittenSlugs(syncResult));
}

/**
 * The configuration's collections as the code-first sync stores them: the
 * projection every sync route shares, so what boot stores and publishes for a
 * collection is what reload and `db:sync` store and publish for it.
 */
export function codeFirstCollectionConfigs(
  transformedConfig: NextlyServiceConfig
): CodeFirstCollectionConfig[] {
  // Provenance (D14): tag each collection by who contributed it. A slug that a
  // resolved plugin declares in `contributes.collections` is `plugin:<name>`;
  // everything else (app code-first) is `code`. Drives locking + `nextly prune`.
  // The rule `nextly migrate`'s registry writer gives a row it creates, too.
  const sources = pluginEntitySources(transformedConfig.plugins ?? []);
  return (transformedConfig.collections ?? []).map(collection =>
    toCodeFirstCollectionConfig(
      collection,
      collectionOwner(sources, collection.slug)
    )
  );
}

/**
 * The storage a code-first boot has to create, gathered from every entity
 * kind so it is created in ONE pipeline apply.
 *
 * Each kind's sync decides which of its tables are missing and what each is
 * owed once it exists, but none of them creates a table itself. A table
 * made by anything other than the pipeline carries only what that creator
 * knows about, and the pipeline alone assembles the full desired schema —
 * the entity's fields AND the columns schema hooks contributed to it. A
 * single or field group created by its own DDL came up without those
 * columns while its runtime table named them, so every read of it failed.
 */
export interface BootTableWork {
  /** Only tables that do not exist yet: see `createMissingCodeFirstTables`. */
  desired: DesiredSchema;
  /** Checked in order once the apply has run. */
  followUps: Array<{
    tableName: string;
    /** Migration status, runtime registration and companion provisioning. */
    afterCreate: () => Promise<void>;
    /** The table is still missing after the apply. */
    onMissing: () => void | Promise<void>;
  }>;
}

export function emptyBootTableWork(): BootTableWork {
  return {
    desired: { collections: {}, singles: {}, components: {} },
    followUps: [],
  };
}

/**
 * Create every missing code-first table in one pipeline apply, then settle
 * what each is owed.
 *
 * Runs after all three registry syncs, so each follow-up finds the registry
 * row it updates. Only missing tables are in `work.desired`: the pipeline
 * diffs what it is given against the live database, and a diff against an
 * existing table can raise a prompt that boot has no terminal to answer.
 * Drift on existing tables belongs to `nextly db:sync` and the HMR reload,
 * which can.
 *
 * Each table's creation waits for a busy database in the schema pipeline's tries, bounded by
 * `NEXTLY_LOCK_TIMEOUT` and `NEXTLY_LOCK_TIMEOUT_TOTAL` as every pipeline apply is; one that stays
 * busy past them leaves the start incomplete with the stop's report as the warning. Exported for
 * the test that holds the database while a start creates its tables.
 */
export async function createMissingCodeFirstTables(
  adapter: DrizzleAdapter,
  logger: Logger,
  work: BootTableWork
): Promise<void> {
  const { collections, singles, components } = work.desired;
  const toCreate =
    Object.keys(collections).length +
    Object.keys(singles).length +
    Object.keys(components).length;

  if (toCreate > 0) {
    try {
      const { applyDesiredSchema } = await import(
        "../../domains/schema/pipeline/index"
      );
      const result = await applyDesiredSchema(work.desired, "code", {
        promptChannel: "terminal",
      });
      if (!result.success) {
        // Tables this start could not create: nothing it did is vouched for.
        markStartIncomplete();
        logger.warn?.(
          `Auto-sync tables failed (${result.error.code}): ${result.error.message}`
        );
      }
    } catch (error) {
      markStartIncomplete();
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn?.(`Auto-sync tables failed: ${errorMsg}`);
    }
  }

  // Judged by the table rather than by the apply's verdict: a follow-up is
  // owed to a table that exists, whoever made it, and a table that is still
  // missing is reported against its own entity.
  for (const followUp of work.followUps) {
    let exists = false;
    try {
      exists = await adapter.tableExists(followUp.tableName);
    } catch {
      // Reported as missing below.
    }
    try {
      // A table still missing is not in line, so the next start checks again.
      if (!exists) markStartIncomplete();
      await (exists ? followUp.afterCreate() : followUp.onMissing());
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn?.(
        `Auto-sync follow-up for ${followUp.tableName} failed: ${errorMsg}`
      );
    }
  }
}
