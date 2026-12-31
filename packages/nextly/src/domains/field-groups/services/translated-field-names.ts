/**
 * Which of a field group's own fields keep a value per language: the one answer the write of the
 * shared part alone and a publish's judgement of it both read.
 *
 * @module domains/field-groups/services/translated-field-names
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { storesPerLanguage } from "../../i18n/per-language-storage";
import { buildCompanionSchema } from "../../i18n/runtime/companion-io";

/**
 * The names of `record`'s fields stored per language, as its companion table holds them; none
 * where the field group keeps every value on its shared row.
 */
export function translatedFieldNames(
  record: {
    slug: string;
    tableName: string;
    fields: readonly unknown[];
    localized?: boolean;
  },
  dialect: SupportedDialect
): ReadonlySet<string> | undefined {
  if (!storesPerLanguage(record)) return undefined;
  const schema = buildCompanionSchema({
    slug: record.slug,
    tableName: record.tableName,
    fields: record.fields as { name: string; type: string }[],
    dialect,
    status: false,
  });
  return schema
    ? new Set(schema.localizedFields.map(field => field.name))
    : undefined;
}
