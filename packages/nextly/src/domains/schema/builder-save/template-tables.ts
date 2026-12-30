/**
 * How a Schema Builder save meets a project made from a template, whose migrations folder starts
 * from the template's older-format snapshot: that snapshot read as the tables the template's
 * entities were made with (`templateStartOf`), as `appMigrationInputs` reads it for the migration
 * the save writes, and the refusal of a change to a table the template made differently from how
 * Nextly declares it (`refuseTemplateTableChange`).
 *
 * @module domains/schema/builder-save/template-tables
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { UiSchemaManifest } from "../../../schemas/_zod/ui-schema";
import { snapshotsEquivalent, toDriftItem } from "../migrate/drift-reconcile";
import type { AppMigrationInputsArgs } from "../migrate-create/app-migration-inputs";
import type { TemplateStart } from "../migrate-create/snapshot-io";
import { templateStartFor } from "../migrate-create/template-start";
import { diffSnapshots } from "../pipeline/diff/diff";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";
import { readBuilderDefinitions } from "../ui-schema/builder-definitions";

/** What reading a template's snapshot takes of a save's dependencies (`CollectionSaveDeps`). */
export interface TemplateReadDeps {
  adapter: { getCapabilities(): { dialect: SupportedDialect } };
  config: AppMigrationInputsArgs["config"];
  deferredExtends?: AppMigrationInputsArgs["deferredExtends"];
  projectRoot: string;
  logger: { warn(message: string): void };
}

/**
 * How a save reads a template's older-format snapshot: as the tables the template's listed
 * entities were made with, for the entities the site declares (`templateStartFor`), which is how
 * `appMigrationInputs` reads it for the migration the save writes. The declarations are the
 * configuration's and the definition's: `manifest` where the save holds one it has not written,
 * otherwise the file as it stands.
 */
export async function templateStartOf(
  deps: TemplateReadDeps,
  manifest?: UiSchemaManifest
): Promise<TemplateStart> {
  const read = await readBuilderDefinitions({
    config: deps.config,
    ...(deps.deferredExtends === undefined
      ? {}
      : { deferredExtends: deps.deferredExtends }),
    projectRoot: deps.projectRoot,
    ...(manifest === undefined ? {} : { manifest }),
    logger: deps.logger,
  });
  return templateStartFor({
    collections: read.merged.collections,
    singles: read.merged.singles,
    plugins: deps.config.plugins,
    dialect: deps.adapter.getCapabilities().dialect,
  });
}

/**
 * Refuse a change to an entity whose table a template made, where the table in the database
 * (`live`) is not the one the template's snapshot is read as (`made`, through `templateStartOf`):
 * the table the one field-to-column mapping declares for the fields the template lists. A
 * template's hand-written migration may make its tables with more than that (columns, defaults,
 * indexes of its own), and the save's file, written against the mapping's table, would then be
 * refused as drift when it runs, here and on every database it reaches. No history describes such
 * a table as it stands, and adopting it would offer to convert what the template made, so the
 * change is refused before anything is written, naming each difference. A table equal to `made`,
 * or one the template did not make (`made` holds no table), is left to the save; so is a table the
 * database lacks, which the save's own checks name.
 */
export function refuseTemplateTableChange(args: {
  /** The entity, as a refusal names it (`entityLabel`). */
  label: string;
  table: string;
  made: NextlySchemaSnapshot;
  live: NextlySchemaSnapshot;
}): void {
  const { made, live } = args;
  if (made.tables.length === 0 || live.tables.length === 0) return;
  if (snapshotsEquivalent(live, made)) return;
  const differences = diffSnapshots(made, live).map(toDriftItem);
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
    publicMessage: `${args.label} came with the project's template, whose migration made its table ${args.table} differently from how Nextly declares it: ${differences.map(item => item.detail).join("; ")}. The Schema Builder cannot save a change to it yet, so nothing was changed.`,
    logContext: { table: args.table, differences },
  });
}
