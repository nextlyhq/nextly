/**
 * Syncing the components a config declares in code.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { resolveTableColumns } from "../../domains/field-groups/storage/resolve-storage-names";
import { storesPerLanguage } from "../../domains/i18n/per-language-storage";
import { pluginEntitySources } from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import { markNotInLine } from "../../init/boot-apply";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type {
  FieldGroupRegistryService,
  CodeFirstComponentConfig,
} from "../../services/field-groups";
import type { Logger } from "../../services/shared";
import { container } from "../container";

import type { BootTableWork } from "./code-first-table-work";
import type { NextlyServiceConfig } from "./service-config";

/**
 * Syncs code-first components (reusable field groups) to the
 * `dynamic_components` table and auto-creates their `comp_*` data
 * tables so component enrichment works at runtime.
 */
export async function syncCodeFirstComponents(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<void> {
  if (
    !transformedConfig.fieldGroups ||
    transformedConfig.fieldGroups.length === 0
  ) {
    return;
  }

  const componentRegistry = container.get<FieldGroupRegistryService>(
    "fieldGroupRegistryService"
  );

  // The one projection from a config entry to the sync payload, shared with
  // `nextly migrate` so both write a component's row the same way. Loaded
  // here, as the registry service is elsewhere in this file, rather than with
  // this module.
  const { toCodeFirstComponentConfig } = await import(
    "../../domains/field-groups/services/field-group-registry-service"
  );
  // Each field group carries its origin, as each collection does (`codeFirstCollectionConfigs`).
  const componentSources = pluginEntitySources(
    transformedConfig.plugins ?? []
  ).fieldGroups;
  const codeFirstComponentConfigs: CodeFirstComponentConfig[] =
    transformedConfig.fieldGroups.map(comp =>
      toCodeFirstComponentConfig(
        comp,
        componentSources.get(comp.slug) ?? "code"
      )
    );

  const componentSyncResult = await componentRegistry.syncCodeFirstComponents(
    codeFirstComponentConfigs
  );

  logger.info?.(
    `Components registered: ${componentSyncResult.created.length} created, ${componentSyncResult.updated.length} updated, ${componentSyncResult.unchanged.length} unchanged`
  );

  if (componentSyncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of componentSyncResult.errors) {
      markNotInLine("fieldGroup", slug);
    }
    const errorDetails = componentSyncResult.errors
      .map(e => `  - ${e.slug}: ${e.error}`)
      .join("\n");
    logger.warn?.(`Component sync errors:\n${errorDetails}`);
  }

  const componentsNeedingTableSync = [
    ...componentSyncResult.created,
    ...componentSyncResult.updated,
  ];
  const componentsCreatedHere = new Set(componentSyncResult.created);

  // The table each group's registry row names after the sync, so the probe below and the create
  // further down address the group's own storage. Derived again from the slug, the name would be
  // the legacy one on a site whose storage moved to the current names, and the probe would queue a
  // `comp_` table to be created beside the group's real one.
  const tableNameOf = (slug: string): string | undefined =>
    componentSyncResult.tableNames[slug];

  for (const slug of componentSyncResult.unchanged) {
    const tableName = tableNameOf(slug);
    if (tableName === undefined) continue;
    try {
      const tableExists = await adapter.tableExists(tableName);
      if (!tableExists) {
        logger.info?.(
          `Table ${tableName} missing for registered component ${slug}, adding to sync`
        );
        componentsNeedingTableSync.push(slug);
      }
    } catch {
      // Ignore table check errors.
    }
  }

  if (componentsNeedingTableSync.length === 0) return;

  logger.info?.(
    `Auto-syncing ${componentsNeedingTableSync.length} component table(s)...`
  );

  const { FieldGroupSchemaService: CompSchemaService } = await import(
    "../../services/field-groups/field-group-schema-service"
  );
  const dialect = adapter.getCapabilities().dialect;
  const compSchemaService = new CompSchemaService(dialect);

  for (const slug of componentsNeedingTableSync) {
    const compConfig = transformedConfig.fieldGroups.find(c => c.slug === slug);
    if (!compConfig) continue;

    const tableName = tableNameOf(slug);
    if (tableName === undefined) continue;

    // i18n: a localized component omits its translatable columns from the main
    // table and gets a companion `<table>_locales` (created below).
    // Where its translatable columns live: its companion, for a translatable component or for every
    // component on a site that keeps every translatable field per language.
    const compLocalized = storesPerLanguage(compConfig);

    // A missing table is created by the pipeline, in the one boot apply shared
    // with collections and singles, so it carries every column the desired
    // schema declares — including any a schema hook contributed, which a DDL
    // generator of its own would leave out. An existing table is never handed
    // to it: a diff against a live table can raise a prompt, and boot has no
    // terminal to answer one. It still gets the registration below, because a
    // component whose fields changed has to be served in its new shape.
    let tableExists = false;
    try {
      tableExists = await adapter.tableExists(tableName);
    } catch {
      // Treated as missing, so the pipeline can attempt the create.
    }
    if (!tableExists) {
      work.desired.components[slug] = {
        slug,
        tableName,
        fields: compConfig.fields,
        localized: compLocalized,
      };
    }

    work.followUps.push({
      tableName,
      onMissing: () => {
        logger.warn?.(`Failed to create table for component ${slug}`);
      },
      afterCreate: async () => {
        // Applied where this start made the table, or wrote a new row over a table already there,
        // which that row describes, as a collection's is. A row it updated over a table already
        // there says what the registry decided: a changed definition is pending until a
        // migration makes it.
        if (!tableExists || componentsCreatedHere.has(slug)) {
          await componentRegistry
            .updateMigrationStatus(slug, "applied")
            .catch(() => {});
        }
        if (!tableExists) {
          logger.info?.(`Created table ${tableName} for component ${slug}`);
        }

        try {
          // 🔴 Resolved, not assumed. A component whose *fields* changed
          // reaches here with its table untouched — and this registration then
          // overwrites the catalog-resolved one made during the boot pass.
          // Hard-coding the creator's spelling here therefore does not describe
          // a table this code just made; it describes a table that may have
          // been migrated long ago.
          // With the columns the table holds, read by the same listing: a field inside a group
          // with no name whose column it lacks yet is left out (`heldColumns`).
          const held = (await resolveTableColumns(adapter, [tableName])).get(
            tableName
          );
          const compRuntimeTable = compSchemaService.generateRuntimeSchema(
            tableName,
            compConfig.fields,
            {
              localized: compLocalized,
              typeColumn: held?.typeColumn ?? STORAGE_FORMAT.columns.type,
              heldColumns: held?.columns,
            }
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
          resolver.registerDynamicSchema(tableName, compRuntimeTable);
          // i18n: create + register the component's companion (the pipeline
          // excludes companion tables) so a localized component works on a
          // fresh code-first boot.
          if (compLocalized) {
            const { ensureCompanionTable } = await import(
              "../../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // A code-first component's companion, created on a fresh boot.
              builtBy: "codeFirst" as const,
              slug,
              tableName,
              fields: compConfig.fields as { name: string; type: string }[],
              dialect,
              status: false,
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
                  slug,
                  tableName,
                  fields: compConfig.fields as { name: string; type: string }[],
                },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug,
              tableName,
              fields: compConfig.fields as { name: string; type: string }[],
              dialect,
              localized: true,
              status: false,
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
}
