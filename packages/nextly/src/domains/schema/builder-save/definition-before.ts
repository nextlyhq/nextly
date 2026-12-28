/**
 * The Schema Builder's definition as a save starts from it: the file, with the settings it leaves
 * out that the newest migration records (`unsaid-settings`). A save writes the entity it changes
 * whole, from the entry before it, so an entry the file holds short would otherwise write those
 * settings' clearing into the save's own migration, and take them from every deployed site.
 *
 * @module domains/schema/builder-save/definition-before
 */
import { resolve } from "node:path";

import type { UiSchemaManifest } from "../../../schemas/_zod/ui-schema";
import { loadLatestSnapshot } from "../migrate-create/snapshot-io";
import { loadUiSchema } from "../ui-schema/loader";
import { entriesWithUnsaidSettings } from "../ui-schema/unsaid-settings";

import type { CollectionSaveDeps } from "./collection-save";

/** The definition before a save, read beside the newest migration in the project's folder. */
export async function definitionBeforeSave(
  deps: Pick<CollectionSaveDeps, "projectRoot" | "migrationsDir"> & {
    config: { db: { uiSchemaFile: string } };
  }
): Promise<UiSchemaManifest> {
  const [manifest, latest] = await Promise.all([
    loadUiSchema({
      projectRoot: deps.projectRoot,
      uiSchemaFile: deps.config.db.uiSchemaFile,
    }),
    loadLatestSnapshot(resolve(deps.migrationsDir, "meta"), () => ({
      tables: [],
    })),
  ]);
  return entriesWithUnsaidSettings(manifest, latest?.data.entities).entries;
}
