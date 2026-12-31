/**
 * The code-first sync at boot: collections, components and singles in
 * order, and what it reports about rows and declared entities.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { publishCollectionDbOptions } from "../../domains/collections/services/collection-id";
import { publishDeclaredCollectionFields } from "../../domains/collections/services/declared-collection-fields";
import { publishDeclaredEntities } from "../../domains/dynamic-collections/services/removed-from-code-writes";
import { pluginEntitySources } from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import {
  holdRecordedAtStart,
  registryRows,
} from "../../domains/schema/pipeline/recorded-fields";
import type { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import {
  publishWorkflowJudgement,
  type WorkflowJudgement,
} from "../../domains/workflows/registry";
import { bootApplyEnabled } from "../../init/boot-apply";
import type { CollectionRegistryService } from "../../services/collections/collection-registry-service";
import type { FieldGroupRegistryService } from "../../services/field-groups";
import type { Logger } from "../../services/shared";
import { container } from "../container";
import { startRegistryNow } from "../start-reads";

import { syncCodeFirstCollections } from "./code-first-collections";
import { syncCodeFirstComponents } from "./code-first-components";
import { syncCodeFirstSingles } from "./code-first-singles";
import {
  codeFirstCollectionConfigs,
  createMissingCodeFirstTables,
  emptyBootTableWork,
  publishBootDeferrals,
  registerCodeDefinedAccess,
} from "./code-first-table-work";
import type { NextlyServiceConfig } from "./service-config";

/**
 * Layers 4–6.1: sync the code-first collections, components and singles,
 * then create the tables they are missing.
 *
 * Each sync registers its entities and gathers the tables they are
 * missing; `createMissingCodeFirstTables` (Layer 6.1) then creates all of
 * them in one pipeline apply, once every registry row exists.
 */
export async function syncCodeFirstEntities(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /**
   * Judged before the Builder reconcile wrote anything: a configuration whose
   * workflows are refused leaves the registries and tables as it found them.
   */
  judgement: WorkflowJudgement
): Promise<{ databaseNotSetUp: boolean }> {
  // In development only, what each code-first collection's, Single's and field group's registry
  // row records before the syncs below replace it, held for the apply this start runs next: on
  // SQLite a relationship switched between one related entry and many while the server was stopped
  // is told by nothing else. A read alone, and a production start, which applies nothing, makes
  // none.
  if (bootApplyEnabled()) {
    holdRecordedAtStart({
      collections: await registryRows(
        () =>
          container
            .get<CollectionRegistryService>("collectionRegistryService")
            .getAllCollections(),
        { kind: "collections", tableExists: name => adapter.tableExists(name) }
      ),
      singles: await registryRows(
        () =>
          container
            .get<SingleRegistryService>("singleRegistryService")
            .getAllSingles(),
        { kind: "singles", tableExists: name => adapter.tableExists(name) }
      ),
      components: await registryRows(
        () =>
          container
            .get<FieldGroupRegistryService>("fieldGroupRegistryService")
            .getAllComponents(),
        { kind: "components", tableExists: name => adapter.tableExists(name) }
      ),
    });
  }

  // ----------------------------------------
  // Layer 4: Sync Code-First Collections
  // ----------------------------------------
  const bootTableWork = emptyBootTableWork();
  const collectionsNotSetUp = await syncCodeFirstCollections(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // Independent of that sync, and deliberately not inside it: an app with no
  // code-first collections still has Singles whose access functions decide what
  // its callers may do. Registration only writes to an in-memory map, so it owes
  // nothing to the table sync above.
  registerCodeDefinedAccess(transformedConfig);

  // The collections and Singles this configuration declares, published for
  // the write guard: a registry row from code whose slug is not among them is
  // removed from code, and its entries' writes are refused. Published on
  // every boot, a configuration declaring none included, for the reason the
  // access rules above are.
  publishDeclaredEntities(transformedConfig);

  // ----------------------------------------
  // Layer 5: Sync Code-First Components
  // ----------------------------------------
  await syncCodeFirstComponents(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // ----------------------------------------
  // Layer 6: Sync Code-First Singles
  // ----------------------------------------
  const singlesNotSetUp = await syncCodeFirstSingles(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // ----------------------------------------
  // Layer 6.1: Create the missing code-first tables
  // ----------------------------------------
  await createMissingCodeFirstTables(adapter, logger, bootTableWork);

  // ----------------------------------------
  // Layer 6.2: Register the workflows judged above, once the syncs landed
  // ----------------------------------------
  publishWorkflowJudgement(judgement);

  // Whether either sync found the registries not yet created: a fresh
  // database, before migrations and `/setup` have run. Reported so a check
  // that reads the registries can tell that apart from a read that failed.
  return { databaseNotSetUp: collectionsNotSetUp || singlesNotSetUp };
}

/**
 * What a production start does in place of the code-first sync: it publishes,
 * in this process, what the configuration declares (the collections' write
 * options and declared fields, the Singles' live definitions, the code-defined
 * access, the declared entities and the workflows) and writes nothing. The
 * registry rows, the permissions and each entity's migration status stay as
 * `nextly migrate` left them, so a build older or newer than the one that
 * migrated the database changes none of them, and the number of statements
 * the start sends does not grow with the number of entities. A declared field
 * the database was not migrated for is answered as not migrated where a read
 * or write reaches it.
 */
/**
 * Log each code-first collection or Single whose registry row a production
 * start finds missing or lacking a field the build declares
 * (`registry-rows-behind-build`), from the rows the start read, sending no
 * statement of its own. Never fails the start.
 */
export async function reportStartRowsBehindBuild(
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): Promise<void> {
  const registry = startRegistryNow();
  if (registry === undefined) return;
  try {
    const [{ reportRowsBehindBuild }, { toCodeFirstSingleConfig }] =
      await Promise.all([
        import("../registry-rows-behind-build"),
        import("../../domains/singles/services/single-registry-service"),
      ]);
    const singleSources = pluginEntitySources(
      transformedConfig.plugins ?? []
    ).singles;
    await reportRowsBehindBuild(
      registry,
      [
        ...codeFirstCollectionConfigs(transformedConfig).map(config => ({
          kind: "collection" as const,
          slug: config.slug,
          fields: config.fields,
        })),
        ...(transformedConfig.singles ?? []).map(single => {
          const config = toCodeFirstSingleConfig(
            single,
            singleSources.get(single.slug) ?? "code"
          );
          return {
            kind: "single" as const,
            slug: config.slug,
            fields: config.fields,
          };
        }),
      ],
      logger
    );
  } catch (error) {
    logger.debug("The registry rows could not be compared with the build", {
      error,
    });
  }
}

export async function publishDeclaredCodeFirstEntities(
  transformedConfig: NextlyServiceConfig,
  judgement: WorkflowJudgement
): Promise<void> {
  publishCollectionDbOptions(codeFirstCollectionConfigs(transformedConfig));
  publishDeclaredCollectionFields(transformedConfig.collections ?? []);
  container
    .get<SingleRegistryService>("singleRegistryService")
    .setCodeFirstSingles(transformedConfig.singles ?? []);
  registerCodeDefinedAccess(transformedConfig);
  publishDeclaredEntities(transformedConfig);
  // Nothing was refused a write, since nothing was written: this start's
  // set replaces whatever an earlier registration in this process published.
  await publishBootDeferrals("collection", undefined);
  await publishBootDeferrals("single", undefined);
  publishWorkflowJudgement(judgement);
}
