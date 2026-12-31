/**
 * Syncing the singles a config declares in code, and reconciling their
 * tables.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../../domains/i18n/per-language-storage";
import { pluginEntitySources } from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import { splitSqlStatements } from "../../domains/schema/migrate/split-sql";
import type {
  SingleRegistryService,
  CodeFirstSingleConfig,
} from "../../domains/singles/services/single-registry-service";
import { NextlyError } from "../../errors/nextly-error";
import { markNotInLine } from "../../init/boot-apply";
import { bootSeedingFollows } from "../../init/seed-permissions";
import { unwrittenSlugs } from "../../init/sync-outcome";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import type { Logger } from "../../services/shared";
import { container } from "../container";

import { publishBootDeferrals } from "./code-first-table-work";
import type { BootTableWork } from "./code-first-table-work";
import type { NextlyServiceConfig } from "./service-config";

/**
 * Syncs code-first Singles to the `dynamic_singles` table so permission
 * seeding (in `runPostInitTasks`) can find them. Mirrors collection sync
 * at Layer 4. Answers whether the Singles registry was found not yet created,
 * as {@link syncCodeFirstCollections} does for collections.
 */
export async function syncCodeFirstSingles(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<boolean> {
  if (!transformedConfig.singles || transformedConfig.singles.length === 0) {
    return false;
  }

  const singleRegistry = container.get<SingleRegistryService>(
    "singleRegistryService"
  );

  // The one projection from a config entry to the sync payload, shared with
  // `nextly migrate` so both write a Single's row the same way. Loaded here,
  // as the registry service is elsewhere in this file, rather than with this
  // module.
  const { toCodeFirstSingleConfig } = await import(
    "../../domains/singles/services/single-registry-service"
  );
  // Each Single carries its origin, as each collection does (`codeFirstCollectionConfigs`).
  const singleSources = pluginEntitySources(
    transformedConfig.plugins ?? []
  ).singles;
  const codeFirstSingleConfigs: CodeFirstSingleConfig[] =
    transformedConfig.singles.map(single =>
      toCodeFirstSingleConfig(single, singleSources.get(single.slug) ?? "code")
    );

  // Declared out here so the per-single failures can be judged AFTER the catch
  // below. Judged inside it, the refusal this raises would be caught by the
  // same catch and turned back into the warning it exists to replace.
  let singleSyncResult: Awaited<
    ReturnType<SingleRegistryService["syncCodeFirstSingles"]>
  > | null = null;
  try {
    // As for collections: left to the start's seeding when one follows.
    singleSyncResult = await singleRegistry.syncCodeFirstSingles(
      codeFirstSingleConfigs,
      { seedPermissions: !bootSeedingFollows() }
    );
    logger.info?.(
      `Singles registered: ${singleSyncResult.created.length} created, ${singleSyncResult.updated.length} updated, ${singleSyncResult.unchanged.length} unchanged`
    );
    // The singles' half of the same statement, on the path where their sync
    // actually ran.
    await publishBootDeferrals("single", singleSyncResult);
    // Expose the live code-first snapshot (for function/structured defaults)
    // only for singles that synced. Narrowed to the writes that did NOT land:
    // a slug the sync pushed onto `created` or `updated` before its permission
    // seeding threw appears in `errors` too, and its row is current -- keeping
    // its PRIOR snapshot there would pair new fields with stale metadata, the
    // very thing this option exists to prevent.
    const failedSingleSlugs = new Set(unwrittenSlugs(singleSyncResult));
    singleRegistry.setCodeFirstSingles(transformedConfig.singles, {
      keepPriorFor: failedSingleSlugs,
    });
  } catch (error) {
    logger.warn?.(
      `Singles sync failed: ${error instanceof Error ? error.message : String(error)}`
    );
    return false;
  }

  // 🔴 The same reading the collections sync makes of its own errors, and for
  // the same reason. On a fresh database the registry table does not exist yet
  // and every entry fails that way, which must not stop the app from reaching
  // `/setup`. ANY OTHER failure means this single did not register at all -- a
  // slug a collection already owns is refused right here, by the guard that
  // keeps one slug to one kind -- and the app then ran without it, answering
  // not-found for a single the config declares. Reported rather than
  // swallowed, so the boot says which single and why.
  if (singleSyncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of singleSyncResult.errors)
      markNotInLine("single", slug);
    const allAreMissingTable = singleSyncResult.errors.every(
      entry =>
        entry.error.includes("does not exist") ||
        entry.error.includes("no such table") ||
        entry.error.includes("doesn't exist")
    );
    if (allAreMissingTable) {
      logger.warn?.(
        `Singles sync skipped (database tables not yet created — run migrations first). ${singleSyncResult.errors.length} single(s) deferred.`
      );
      return true;
    } else {
      // `NextlyError`, unlike the bare throw the collections path still
      // carries: the slugs and the driver's words are operator detail, so they
      // ride in `logContext` while the thrown message stays canonical.
      throw new NextlyError({
        code: "INTERNAL_ERROR",
        publicMessage: "An unexpected error occurred.",
        logMessage: `Failed to register ${singleSyncResult.errors.length} single(s)`,
        logContext: {
          reason: "single-sync-failed",
          singles: singleSyncResult.errors.map(entry => ({
            slug: entry.slug,
            error: entry.error,
          })),
        },
      });
    }
  }

  // dynamic_singles) only describe what SHOULD exist; the actual storage
  // tables (e.g. single_site_settings) need DDL too. Without this, every
  // boot that brings up a fresh code-first project leaves singles
  // registered-but-unbacked, and the very first read from the frontend
  // hits "no such table: single_site_settings". Mirrors the existing
  // reconcileSingleTables call in cli/commands/dev-server.ts so the
  // dev-server boot path and the `nextly db:sync` CLI converge on the
  // same physical-table contract.
  await reconcileSingleTablesForBoot(adapter, logger, transformedConfig, work);
  return false;
}

// physical `single_*` tables match `dynamic_singles`. Lives next to the
// caller because the dev-server has its own slightly richer flavour
// (logger.success, reconciledSlugs aggregation) — the dev-server flow
// can converge on this helper later as part of a tidier refactor; for
// now the duplication is intentional + minimal.
async function reconcileSingleTablesForBoot(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  work: BootTableWork
): Promise<void> {
  try {
    const { reconcileSingleTables, singleTableSources } = await import(
      "../../domains/singles/services/reconcile-single-tables"
    );
    const singleRegistry = container.get<SingleRegistryService>(
      "singleRegistryService"
    );
    const dialect = adapter.getCapabilities().dialect;

    /**
     * What a single's table is owed once it exists: its runtime shape in the
     * live resolver, so queries in this same boot (the user's
     * nextly.seed.ts, the homepage's first render) find it without a
     * restart, and a localized single's companion, which no table creator
     * makes.
     */
    const completeSingleTable = async (
      single: { slug: string; tableName: string },
      fields: FieldDefinition[],
      hasStatus: boolean,
      entityLocalized: boolean
    ): Promise<void> => {
      // Where the Single's translatable columns live, for its table and its companion alike.
      const localized = storesPerLanguage({ localized: entityLocalized });
      try {
        const { generateRuntimeSchema: genRt } = await import(
          "../../domains/schema/services/runtime-schema-generator"
        );
        // Why: the same status + localized flags the table was created with
        // — keep the runtime resolver in lockstep with the physical table
        // (localized omits translatable columns from main).
        const { table } = genRt(single.tableName, fields, dialect, {
          status: hasStatus,
          localized,
        });
        const resolver = (
          adapter as unknown as {
            tableResolver?: {
              registerDynamicSchema?: (name: string, t: unknown) => void;
            };
          }
        ).tableResolver;
        if (resolver && typeof resolver.registerDynamicSchema === "function") {
          resolver.registerDynamicSchema(single.tableName, table);
          // i18n: create + register the single's companion
          // `single_<slug>_locales`, which no table creator makes, so a
          // localized single works on a fresh boot.
          if (localized) {
            const { ensureCompanionTable } = await import(
              "../../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // From codeFirstConfig, so the pipeline owns this table.
              builtBy: "codeFirst" as const,
              slug: single.slug,
              tableName: single.tableName,
              fields: fields,
              dialect,
              status: publishesPerLanguage({
                localized: entityLocalized,
                status: hasStatus,
              }),
            });
            // A table made here gets its per-language unique indexes, as
            // `nextly migrate` makes them.
            if (created) {
              const { reconcileCompanionUniquesAtStart } = await import(
                "../../domains/i18n/runtime/companion-unique-reconcile"
              );
              await reconcileCompanionUniquesAtStart(
                adapter,
                {
                  builtBy: "codeFirst" as const,
                  slug: single.slug,
                  tableName: single.tableName,
                  fields,
                },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug: single.slug,
              tableName: single.tableName,
              fields: fields,
              dialect,
              localized: true,
              status: publishesPerLanguage({
                localized: entityLocalized,
                status: hasStatus,
              }),
            });
            if (companion) {
              resolver.registerDynamicSchema(
                companion.companionTableName,
                companion.table
              );
            }
          }
        }
      } catch {
        // Resolver registration is best-effort; the table itself is
        // committed and the next boot will pick it up either way.
      }
      await singleRegistry
        .updateMigrationStatus(single.slug, "applied")
        .catch(() => {});
      logger.info?.(
        `Created single table ${single.tableName} for ${single.slug}`
      );
    };

    const recordMissing = async (single: {
      slug: string;
      tableName: string;
    }): Promise<void> => {
      await singleRegistry
        .updateMigrationStatus(single.slug, "failed")
        .catch(() => {});
      logger.warn?.(
        `Single-table reconcile could not create "${single.tableName}" for "${single.slug}"`
      );
    };

    // The configuration's own Singles: a code-first one it no longer declares
    // is left out of the reconcile, so its dropped table is not built again.
    const { declaredSlugsOf } = await import(
      "../../domains/dynamic-collections/services/removed-from-code"
    );
    let builderCreatedCount = 0;
    await reconcileSingleTables({
      ...singleTableSources(
        singleRegistry,
        () => adapter.listTables(),
        declaredSlugsOf(transformedConfig.singles)
      ),
      createTable: async single => {
        const codeFirstConfig = transformedConfig.singles?.find(
          s => s.slug === single.slug
        );

        // A code-first single's table is created by the pipeline, in the one
        // boot apply shared with collections and field groups, so it carries
        // every column the desired schema declares — including any a schema
        // hook contributed, which a DDL generator of its own leaves out.
        // Deferred to that apply rather than run here; what the table is owed
        // afterwards runs once it exists.
        if (codeFirstConfig) {
          const fields = codeFirstConfig.fields as unknown as FieldDefinition[];
          // Why: forward the Draft/Published flag, or a code-first single
          // declared with `defineSingle({ status: true })` gets a physical
          // table without the system status column.
          const hasStatus =
            (codeFirstConfig as { status?: boolean }).status === true;
          // i18n: same for the localized flag — a localized single must omit
          // its translatable columns from the main table (they live in the
          // companion).
          const localized =
            (codeFirstConfig as { localized?: boolean }).localized === true;
          work.desired.singles[single.slug] = {
            slug: single.slug,
            tableName: single.tableName,
            fields: codeFirstConfig.fields,
            status: hasStatus,
            localized,
          };
          work.followUps.push({
            tableName: single.tableName,
            afterCreate: () =>
              completeSingleTable(single, fields, hasStatus, localized),
            onMissing: () => recordMissing(single),
          });
          return;
        }

        // A single created in the Schema Builder keeps its own DDL path. It is
        // not in the config, so it is not in the desired schema the pipeline
        // is built from, and no schema hook can target it: hooks see only the
        // tables the config declares. Its stored fields are the source of
        // truth here.
        const record = await singleRegistry.getSingleBySlug(single.slug);
        if (!record) {
          throw new Error(
            `Cannot reconcile "${single.slug}": registry row disappeared between list and fetch`
          );
        }
        const fields = record.fields as unknown as FieldDefinition[];
        const hasStatus = record.status === true;
        const localized =
          (record as { localized?: boolean }).localized === true;

        const { DynamicCollectionSchemaService } = await import(
          "../../domains/dynamic-collections/services/dynamic-collection-schema-service"
        );
        // The dialect comes from the adapter that will run this DDL. Left to
        // its own default the service reads DB_DIALECT, which is optional and
        // falls back to "postgresql" — so an app configured with only a MySQL
        // or SQLite DATABASE_URL would generate a single's table as
        // PostgreSQL.
        const schemaService = new DynamicCollectionSchemaService(
          undefined,
          dialect
        );
        const migrationSQL = schemaService.generateMigrationSQL(
          single.tableName,
          fields,
          // Where its translatable columns live: its per-language table when it is translated, or
          // for every Single under `experimental.perLanguageStorage`, as `completeSingleTable`
          // registers it.
          {
            isSingle: true,
            hasStatus,
            localized: storesPerLanguage({ localized }),
          }
        );

        // Split as the migration runner splits SQL (`splitSqlStatements`), so
        // a boot-time table and a migration read the same text the same way:
        // breakpoint markers and comment lines dropped, and never a split
        // inside quoted text or a routine body.
        for (const statement of splitSqlStatements(migrationSQL, dialect)) {
          await adapter.executeQuery(statement);
        }

        if (await adapter.tableExists(single.tableName)) {
          await completeSingleTable(single, fields, hasStatus, localized);
          builderCreatedCount++;
        } else {
          await singleRegistry
            .updateMigrationStatus(single.slug, "failed")
            .catch(() => {});
          throw new Error(
            `Reconcile ran DDL for "${single.slug}" but table "${single.tableName}" still missing`
          );
        }
      },
    });

    if (builderCreatedCount > 0) {
      logger.info?.(
        `Reconciled ${builderCreatedCount} missing single table(s).`
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn?.(`Single-table reconcile failed: ${msg}`);
  }
}
