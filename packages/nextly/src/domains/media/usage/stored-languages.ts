/**
 * The languages a rebuild of the media usage record reads field groups in,
 * beside the site's own: those the content still holds. A language taken out of
 * the configuration keeps its content, and listing it again shows it, so what
 * that content uses is in use.
 *
 * @module domains/media/usage/stored-languages
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { Logger } from "../../../shared/types";
import { FieldGroupRegistryService } from "../../field-groups/services/field-group-registry-service";
import { companionTableOf } from "../../i18n/migration/derive-companion-spec";

/**
 * Every language a field group's translations are stored in, each table asked
 * once: for a rebuild, which asks before it reads any document. Not for a save,
 * which knows its own document's languages from the record.
 */
export async function fieldGroupLanguages(
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<string[]> {
  const groups = await new FieldGroupRegistryService(
    adapter,
    logger
  ).getAllComponents();
  const held = new Set<string>();
  for (const { tableName } of groups) {
    const table = companionTableOf(tableName);
    // A field group without translated fields has none, nor one whose
    // translations migration has not run.
    if (!(await adapter.tableExists(table))) continue;
    const rows = await adapter.select<{ _locale: string }>(table, {
      columns: ["_locale"],
      distinct: true,
    });
    for (const row of rows) held.add(row._locale);
  }
  return [...held].sort();
}
