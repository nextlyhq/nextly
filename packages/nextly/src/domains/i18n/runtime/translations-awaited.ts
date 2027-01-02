/**
 * Whether an entity's translations have nowhere to be read from yet.
 *
 * @module domains/i18n/runtime/translations-awaited
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { SanitizedLocalizationConfig } from "../config/types";
import { storesPerLanguage } from "../per-language-storage";

import { buildCompanionSchema } from "./companion-io";
import { isCompanionReady } from "./companion-readiness";

/** What an entity's record says of the values it keeps per language. */
export interface TranslatedEntity {
  readonly slug: string;
  readonly tableName: string;
  readonly fields?: unknown;
  readonly localized?: unknown;
}

/**
 * Whether the collection or Single keeps values per language whose table is
 * not there: declared, and not migrated yet. An update is refused meanwhile,
 * and a rule that looks at a translated value cannot be answered, so nobody
 * but trusted code is shown a draft of it. False for one that keeps none.
 */
export async function awaitsTranslations(
  adapter: DrizzleAdapter,
  localization: SanitizedLocalizationConfig | undefined,
  entity: TranslatedEntity
): Promise<boolean> {
  if (!localization || !storesPerLanguage(entity)) return false;
  const companion = buildCompanionSchema({
    slug: entity.slug,
    tableName: entity.tableName,
    fields: (entity.fields ?? []) as { name: string; type: string }[],
    dialect: adapter.dialect,
  });
  return (
    companion !== null &&
    !(await isCompanionReady(adapter, companion.companionTableName))
  );
}
