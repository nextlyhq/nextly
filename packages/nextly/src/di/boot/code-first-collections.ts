/**
 * Syncing the collections a config declares in code.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { publishCollectionDbOptions } from "../../domains/collections/services/collection-id";
import { publishDeclaredCollectionFields } from "../../domains/collections/services/declared-collection-fields";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../../domains/i18n/per-language-storage";
import type { DesiredCollection } from "../../domains/schema/pipeline/types";
import { markNotInLine } from "../../init/boot-apply";
import { bootSeedingFollows } from "../../init/seed-permissions";
import type { CollectionRegistryService } from "../../services/collections/collection-registry-service";
import type { Logger } from "../../services/shared";
import { container } from "../container";

import {
  codeFirstCollectionConfigs,
  publishBootDeferrals,
} from "./code-first-table-work";
import type { BootTableWork } from "./code-first-table-work";
import type { NextlyServiceConfig } from "./service-config";

/**
 * Answers whether the collections registry was found not yet created (every
 * sync error a missing table), which boot tolerates so `/setup` can run.
 */
export async function syncCodeFirstCollections(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<boolean> {
  if (
    !transformedConfig.collections ||
    transformedConfig.collections.length === 0
  ) {
    // Published even with nothing to sync: the options are the config's, and
    // a config with no code-first collections declares none. Returning first
    // would leave whatever an earlier registration in this process published
    // — an `allowIdOnCreate` a later collection of the same slug would inherit.
    publishCollectionDbOptions([]);
    publishDeclaredCollectionFields([]);
    return false;
  }

  const collectionRegistry = container.get<CollectionRegistryService>(
    "collectionRegistryService"
  );

  // Wire schema-cache invalidation before sync so a dbName change drops the
  // stale Drizzle table from CollectionFileManager on the next request.
  if (container.has("collectionService")) {
    try {
      const collectionService = container.get<{
        invalidateSchemaForSlug: (slug: string) => void;
      }>("collectionService");
      collectionRegistry.setOnTableNameChanged((slug: string) => {
        collectionService.invalidateSchemaForSlug(slug);
      });
    } catch (err) {
      logger.warn?.(
        `[registerServices] Could not wire tableName-change cache invalidation: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const codeFirstConfigs = codeFirstCollectionConfigs(transformedConfig);

  // Boot's one publish of the collection db options, from the same projection
  // the sync stores, and before it: they are the config's, not the
  // database's, so they hold whatever the rows below do.
  publishCollectionDbOptions(codeFirstConfigs);
  // The fields each collection declares, kept in this process so a read or
  // write that meets a declared field the database lacks names it.
  publishDeclaredCollectionFields(transformedConfig.collections);

  // A start's own seeding ensures every entity's permissions once it has
  // registered the services, so the sync leaves them to it and each is
  // ensured once. A caller with no seeding to follow has the sync seed them.
  const syncResult = await collectionRegistry.syncCodeFirstCollections(
    codeFirstConfigs,
    { seedPermissions: !bootSeedingFollows() }
  );

  logger.info?.(
    `Collections registered: ${syncResult.created.length} created, ${syncResult.updated.length} updated, ${syncResult.unchanged.length} unchanged`
  );

  // This boot has now spoken for the collections: whatever a previous boot's
  // reload refused is either fixed or reported here, so its set is replaced
  // rather than inherited.
  await publishBootDeferrals("collection", syncResult);

  // On a fresh database the dynamic_collections table hasn't been created
  // by migrations yet, so every sync fails with "does not exist". That's
  // expected — the app should still start so the /setup endpoint works.
  if (syncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of syncResult.errors) markNotInLine("collection", slug);
    const allAreMissingTable = syncResult.errors.every(
      e =>
        e.error.includes("does not exist") ||
        e.error.includes("no such table") ||
        e.error.includes("doesn't exist")
    );

    if (allAreMissingTable) {
      logger.warn?.(
        `Collections sync skipped (database tables not yet created — run migrations first). ${syncResult.errors.length} collection(s) deferred.`
      );
      return true;
    } else {
      const errorDetails = syncResult.errors
        .map(e => `  - ${e.slug}: ${e.error}`)
        .join("\n");
      throw new Error(`Failed to register collections:\n${errorDetails}`);
    }
  }

  // Runtime auto-sync: create database tables for new/updated collections.
  // Treats dev databases as sandboxes where schema changes are auto-applied.
  const collectionsNeedingTableSync = [
    ...syncResult.created,
    ...syncResult.updated,
  ];

  // Also check unchanged collections that might be missing their tables.
  // Resolve via the config's dbName (falling back to slug) so dbName-using
  // collections check the correct physical table.
  const collectionsBySlug = new Map(
    (transformedConfig.collections ?? []).map(c => [c.slug, c])
  );
  // Asked of one listing of the tables there are, read once, rather than of the
  // database once per collection: a table dropped since the last start is
  // still found missing, at the same cost for five collections as for fifty.
  // Compared exactly, as the database compares a quoted table name.
  let existingTables: Promise<Set<string> | null> | undefined;
  const tableIsThere = async (tableName: string): Promise<boolean> => {
    // In the schema the tables are configured to live in (PostgreSQL), which
    // the listing would otherwise read as `public`.
    existingTables ??= adapter.listTables(adapter.getConfiguredSchema?.()).then(
      names => new Set(names),
      () => null
    );
    const listed = await existingTables;
    return listed ? listed.has(tableName) : adapter.tableExists(tableName);
  };
  for (const slug of syncResult.unchanged) {
    const collection = collectionsBySlug.get(slug);
    const baseTableName = collection?.dbName ?? slug.replace(/-/g, "_");
    const tableName = baseTableName.startsWith("dc_")
      ? baseTableName
      : `dc_${baseTableName}`;
    try {
      const tableExists = await tableIsThere(tableName);
      if (!tableExists) {
        logger.info?.(
          `Table ${tableName} missing for registered collection ${slug}, adding to sync`
        );
        collectionsNeedingTableSync.push(slug);
      }
    } catch {
      // Ignore table check errors.
    }
  }

  if (collectionsNeedingTableSync.length === 0) return false;

  logger.info?.(
    `Auto-syncing ${collectionsNeedingTableSync.length} collection table(s)...`
  );

  // Only collections whose physical tables DO NOT EXIST are handed to the
  // pipeline, which creates them in the one boot apply shared with singles and
  // field groups (`createMissingCodeFirstTables`). Why only missing ones:
  //
  //   The pipeline runs the classifier on every diff. If we passed
  //   collections with existing tables, the classifier could emit
  //   add_not_null_with_nulls or add_required_field_no_default events
  //   for drift between the live table and the new config. Those
  //   events trigger the (terminal) PromptDispatcher, which throws
  //   TTYRequiredError on production deploys (Docker, PM2, systemd).
  //   That would crash boot where the legacy code silently skipped.
  //
  //   By restricting to truly-missing tables, the pipeline only sees
  //   add_table ops — pure additive, no prompts, no TTY dependency.
  //
  //   Drift on existing tables is intentionally not handled here —
  //   the dev-server.ts auto-sync (manual `nextly db:sync`) and the
  //   HMR reload-config path remain the canonical drift-handling
  //   entry points (those have a TTY and accept prompts).
  const { generateRuntimeSchema } = await import(
    "../../domains/schema/services/runtime-schema-generator"
  );
  const syncDialect = adapter.getCapabilities().dialect;
  const createdHere = new Set(syncResult.created);

  for (const collection of transformedConfig.collections) {
    if (!collectionsNeedingTableSync.includes(collection.slug)) continue;
    const slug = collection.slug;
    const baseTableName = collection.dbName ?? slug.replace(/-/g, "_");
    const tableName = baseTableName.startsWith("dc_")
      ? baseTableName
      : `dc_${baseTableName}`;

    // Skip collections whose tables already exist — the pipeline's
    // diff would compare against the live table and could emit
    // interactive events. Mirrors legacy `skipExistingTables: true`.
    let tableExists = false;
    try {
      tableExists = await adapter.tableExists(tableName);
    } catch {
      // Defensive: treat introspect failure as "table missing" so
      // the pipeline can attempt to create it. If it really exists
      // and we're wrong, drizzle-kit will emit `CREATE TABLE IF NOT
      // EXISTS`-equivalent semantics or a no-op diff.
    }
    if (tableExists) {
      logger.info?.(`Table ${tableName} already exists for ${slug}, skipping`);
      // A row this sync created over a table already there describes that table, so it is applied.
      // One it updated says what the registry decided: a changed definition is pending until a
      // migration makes it, as this start changes no table.
      if (createdHere.has(slug)) {
        await collectionRegistry
          .updateMigrationStatus(slug, "applied")
          .catch(() => {});
      }
      continue;
    }

    // Why: forward the code-first `status: true` flag so the diff
    // pipeline's first-run CREATE TABLE includes the system status
    // column. Without this, `defineCollection({ status: true })` would
    // silently come up with no status column on this auto-sync path
    // (boot-time fast track for collections whose tables don't exist
    // yet). Mirrors the same forwarding done for HMR in
    // init/reload-config.ts.
    const desired: DesiredCollection = {
      slug,
      tableName,
      fields: collection.fields ?? [],
      status: (collection as { status?: boolean }).status === true,
      // i18n: carry the localized flag so the boot-time push pipeline omits translatable
      // columns from the main table (they live in the companion `_locales` table). Without
      // this the main table is created WITH the translatable columns and no companion is
      // ever provisioned — the exact "no _locales table" failure on a fresh boot.
      localized: (collection as { localized?: boolean }).localized === true,
      // The compound indexes the collection declares, created with its table.
      // A table made here without them would carry none until a later push,
      // and a declared unique index would enforce nothing in the meantime.
      ...(collection.indexes !== undefined
        ? { indexes: collection.indexes }
        : {}),
    };
    work.desired.collections[slug] = desired;

    // Post-apply: update migration_status + register runtime schemas in
    // the adapter resolver. The pipeline owns CREATE TABLE; these are
    // app-level concerns that stay in the boot path.
    work.followUps.push({
      tableName,
      onMissing: () => {
        logger.warn?.(`Auto-sync did not create ${tableName} for ${slug}`);
      },
      afterCreate: async () => {
        await collectionRegistry
          .updateMigrationStatus(slug, "applied")
          .catch(() => {});
        logger.info?.(`Created table ${tableName} for ${slug}`);

        try {
          // Read fields back from dynamic_collections (the pipeline's
          // apply already wrote them) so the runtime schema mirrors
          // exactly what's in the DB. Belt-and-braces against any in-
          // memory drift between transformedConfig and persisted state.
          const rows = await adapter.executeQuery<{ fields: string }>(
            `SELECT fields FROM dynamic_collections WHERE table_name = '${tableName}'`
          );
          if (!rows[0]) return;
          const fields =
            typeof rows[0].fields === "string"
              ? JSON.parse(rows[0].fields)
              : rows[0].fields;
          if (!Array.isArray(fields) || fields.length === 0) return;
          // Why: forward the desired status + localized flags so the live runtime
          // table descriptor matches what the pipeline applied — the main table
          // omits translatable columns (they live in the companion), keeping config
          // and runtime in lockstep.
          // Where the translatable columns live, for the table and its companion alike.
          const localized = storesPerLanguage(desired);
          const { table: runtimeTable } = generateRuntimeSchema(
            tableName,
            fields,
            syncDialect,
            { status: desired.status === true, localized }
          );
          const resolver = (
            adapter as unknown as {
              tableResolver?: {
                registerDynamicSchema?: (name: string, table: unknown) => void;
              };
            }
          ).tableResolver;
          if (
            !resolver ||
            typeof resolver.registerDynamicSchema !== "function"
          ) {
            return;
          }
          resolver.registerDynamicSchema(tableName, runtimeTable);
          // i18n: the push pipeline excludes companion tables, so create the
          // localized collection's companion here (idempotent) and register its
          // runtime table — the fix for "no _locales table" on a fresh code-first boot.
          if (localized) {
            const { ensureCompanionTable } = await import(
              "../../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // This branch boots entities declared in nextly.config.ts.
              builtBy: "codeFirst" as const,
              slug,
              tableName,
              fields,
              dialect: syncDialect,
              status: publishesPerLanguage(desired),
            });
            // A table made here gets its per-language unique indexes, as
            // `nextly migrate` makes them: the table alone would accept a
            // unique value twice.
            if (created) {
              const { reconcileCompanionUniquesAtStart } = await import(
                "../../domains/i18n/runtime/companion-unique-reconcile"
              );
              await reconcileCompanionUniquesAtStart(
                adapter,
                { builtBy: "codeFirst" as const, slug, tableName, fields },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug,
              tableName,
              fields,
              dialect: syncDialect,
              localized: true,
              status: publishesPerLanguage(desired),
            });
            if (companion) {
              resolver.registerDynamicSchema(
                companion.companionTableName,
                companion.table
              );
            }
          }
        } catch {
          // Non-fatal: schema will be registered on next server restart.
        }
      },
    });
  }
  return false;
}
