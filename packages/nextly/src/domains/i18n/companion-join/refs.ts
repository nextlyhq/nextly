/**
 * What every companion read shares: a localized field and its companion
 * table, the value a field resolves to, and the database shape the readers take.
 */

import { eq, inArray, type sql, type SQL } from "drizzle-orm";

import { isBlank } from "../blank-value";
import type {
  SharedStructureShape,
  StructuredField,
} from "../shared-structure";

/**
 * A quoted table or alias reference, as `sql.identifier` produces one.
 *
 * Named because the staleness comparison joins the companion to itself and has to pass those
 * references around: `sql.identifier` returns Drizzle's `Name`, not a `SQL`, and spelling the
 * distinction out here is what keeps the helpers below honest instead of casting it away.
 */
export type CompanionTableRef = ReturnType<typeof sql.identifier>;

/** One localized field: its API/row key (camelCase) + its physical companion column (snake_case). */
export interface LocalizedFieldRef {
  /** Field name — the API/row key (e.g. `metaTitle`). */
  name: string;
  /** Physical companion column — snake_case (e.g. `meta_title`). Used for SQL/lookup. */
  column: string;
  /**
   * The field is unique. A unique value identifies one document in one
   * language, so it is read in the requested language alone and never filled
   * from a fallback language: filled, a read would show a value its own
   * language's lookup can never find.
   */
  unique?: boolean;
  /**
   * The column does not store text: a number, a boolean, a date, a decimal or
   * JSON. Such a value is never an empty string, and comparing the column with
   * one fails the query on PostgreSQL and is coerced on MySQL (where `0` or
   * `false` would read as blank), so it is non-blank when not null.
   */
  nonText?: boolean;
  /**
   * The field's storage is JSON (a structure, a JSON value, a list kept as one), which some
   * databases hand back as text: only such a field's text is read back to the value it encodes.
   */
  json?: boolean;
  /**
   * Set for a repeater or group that keeps one structure in every language and translations
   * inside it: its column here holds a language's OVERLAY (its translatable values keyed by row
   * id), and its structure stays on the main row. A read assembles the two
   * (`assembleStoredValue`), each value inside falling back on its own; it is never a value to
   * resolve or compare whole.
   */
  sharedStructure?: SharedStructureShape;
  /**
   * Set beside `sharedStructure` for a container placing a component inside it, whose values its
   * rows hold inline: the container's definition, which its shape is read again from once the
   * components' fields are read (`withComponentShapes`). Until then the shape holds only what the
   * container translates of its own.
   */
  placingComponents?: StructuredField;
}

/**
 * Resolve one localized field's value from its per-locale values along a fallback `chain`
 * (`[requested, …fallbacks, default]`). Returns the first non-blank value; `null` if none.
 * A single-element chain (fallback disabled) returns the raw requested value (or `null` if blank).
 */
export function resolveLocalizedValue(
  perLocale: Record<string, unknown>,
  chain: string[]
): unknown {
  return resolveLocalizedSource(perLocale, chain).value;
}

/**
 * {@link resolveLocalizedValue}, with the language the value came from: the
 * first language of `chain` holding a non-blank value, or `null` where none
 * does. The one walk both answer from.
 */
export function resolveLocalizedSource(
  perLocale: Record<string, unknown>,
  chain: readonly string[]
): { value: unknown; locale: string | null } {
  for (const code of chain) {
    const value = perLocale[code];
    if (!isBlank(value)) return { value, locale: code };
  }
  return { value: null, locale: null };
}

/** The key a read's per-field source languages are attached under (`sources`). */
export const SOURCE_LOCALES_KEY = "_sources";

/** A minimal Drizzle-select surface so this helper stays adapter/dialect agnostic. */
export interface SelectableDb {
  // An optional column projection narrows the SELECT to specific columns; a
  // bare call selects every column of the table object.
  select: (projection?: Record<string, unknown>) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

/** A Drizzle table object exposing its columns as properties (`_parent`, `_locale`, fields). */
export type CompanionTable = Record<string, unknown>;

/**
 * The companion rows of `localeChain`'s languages: `_locale = <code>` for a chain of one, as a
 * single-language site's always is, and `_locale IN (…)` for a longer one.
 */
export function inLocaleChain(
  companionTable: unknown,
  localeChain: string[]
): SQL {
  const localeCol = (companionTable as CompanionTable)._locale as never;
  return localeChain.length === 1
    ? eq(localeCol, localeChain[0])
    : inArray(localeCol, localeChain);
}
