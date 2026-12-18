/**
 * Companion-aware read primitives (i18n M4).
 *
 * Localized collections store their translatable fields in a companion `<table>_locales` table
 * (Option B). The read path resolves each localized field to the requested language with fallback.
 * Following Nextly's component-data precedent (spec §14 — "same cost profile as component data,
 * already batch-populated"), display resolution is a **batch populate**: one extra query fetches
 * the companion rows for the page of results, then values are merged onto each row in JS with the
 * blank-as-untranslated fallback rule (spec §8). Search / sort / where filtering, which must run
 * in SQL, use the EXISTS builder here instead (M4c).
 *
 * @module domains/i18n/companion-join
 */

// The reads, filters and status live in `./companion-join/`, one module per
// area; this file re-exports what it always exported, so every import of it
// keeps working.

import { isBlank } from "./blank-value";

export {
  resolveLocalizedValue,
  resolveLocalizedSource,
  SOURCE_LOCALES_KEY,
} from "./companion-join/refs";

export type { LocalizedFieldRef } from "./companion-join/refs";

export {
  populateCompanionFields,
  populateCompanionFieldsByLanguage,
  fillCompanionFields,
  structuresBeside,
  structuresIn,
  populateCompanionFieldsAllLocales,
} from "./companion-join/populate";

export {
  selectRowsWithCompanion,
  selectEntryWithCompanion,
} from "./companion-join/joined-select";

export {
  readCompanionLocaleStatus,
  companionRowExists,
  readCompanionLocaleStatusAll,
  readCompanionLocaleStatusAllOf,
} from "./companion-join/locale-status";

export {
  buildLocalizedOrderExpr,
  buildCompanionExists,
} from "./companion-join/sort-and-search";

export {
  buildTranslationStatusCondition,
  buildFieldMissingCondition,
} from "./companion-join/status-filter";

export type { TranslationStatusFilter } from "./companion-join/status-filter";

export {
  placedComponentTranslations,
  readComponentLanguages,
} from "./companion-join/component-languages";

export type { ComponentLanguage } from "./companion-join/component-languages";

export {
  TRANSLATION_OVERVIEW_KEY,
  stampBehindOf,
  populateTranslationStatus,
  populateComponentOnlyTranslationStatus,
} from "./companion-join/translation-status";

export type { LocaleTranslationMeta } from "./companion-join/translation-status";

// The blank rule lives beside nothing else, so the shared-structure assembly reads the same one.
export { isBlank };

// Declared in a module of its own, which imports nothing, so a browser can read
// the list without the SQL this file builds. Re-exported so every server
// caller keeps importing it from here.
export {
  TRANSLATION_FILTER_STATES,
  type TranslationFilterState,
} from "./translation-filter-states";
