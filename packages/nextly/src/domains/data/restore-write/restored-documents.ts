/**
 * A restored entry as the documents a person's saves would have made it
 * from: one per language it has, each holding the values shared by every
 * language with that language's own merged into them, the site's default
 * language first. An entry of a collection with no languages is one document.
 *
 * Asked before anything is read or written, so an entry naming a language
 * the site does not have, missing the default one, or carrying a version
 * history that does not hold together is refused by name.
 *
 * @module domains/data/restore-write/restored-documents
 */
import { isFieldGroupField } from "../../../collections/fields/guards";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";

import type { RestoredEntry, RestoredLanguage, RestoreIssue } from "./types";

/** One language of the entry, as one document. */
export interface RestoredDocument {
  /** The language; null for an entry of a collection with no languages. */
  locale: string | null;
  /**
   * The values shared by every language, with this language's own merged
   * into them at every depth (see `mergedValues`).
   */
  values: Record<string, unknown>;
  /** This language's own values alone. Empty for an entry with no languages. */
  ownValues: Record<string, unknown>;
  /** The language's row as it was; null for an entry with no languages. */
  language: RestoredLanguage | null;
}

/** An issue about the entry as a whole, or its history, not one field. */
function entryIssue(
  path: string,
  code: string,
  message: string,
  locale: string | null = null
): RestoreIssue {
  return { path, code, message, locale };
}

/** The issues of the entry's version history: what makes it no history. */
function historyIssues(
  entry: RestoredEntry,
  known: (locale: string | null) => boolean
): RestoreIssue[] {
  const issues: RestoreIssue[] = [];
  const seen = new Set<number>();
  (entry.versions ?? []).forEach((version, index) => {
    const path = `versions.${index}`;
    if (!Number.isInteger(version.versionNo) || version.versionNo < 1) {
      issues.push(
        entryIssue(path, "INVALID", "A version's number must be 1 or more.")
      );
    } else if (seen.has(version.versionNo)) {
      issues.push(
        entryIssue(
          path,
          "DUPLICATE",
          `Version ${version.versionNo} is given more than once.`
        )
      );
    }
    seen.add(version.versionNo);
    if (!known(version.locale)) {
      issues.push(
        entryIssue(
          path,
          "UNKNOWN_LANGUAGE",
          `A version is in "${String(version.locale)}", which this site does not have.`,
          version.locale
        )
      );
    }
  });
  return issues;
}

/**
 * Which values belong where for a collection or Single with `companion`: the
 * fields it keeps per language, and those with its field groups, which keep
 * their values per language in their own tables.
 */
export function restoreBuckets(
  companion: { localizedFields: readonly { name: string }[] } | null,
  fields: readonly unknown[],
  /** Whether it keeps values per language: a translation table, or field groups that do. */
  translated: boolean
):
  | { localized: ReadonlySet<string>; perLanguage: ReadonlySet<string> }
  | undefined {
  if (!translated) return undefined;
  const localized = new Set(
    (companion?.localizedFields ?? []).map(field => field.name)
  );
  const groups = (fields as { name?: unknown }[])
    .filter(field => isFieldGroupField(field as never))
    .map(field => String(field.name));
  return { localized, perLanguage: new Set([...localized, ...groups]) };
}

/**
 * Each value given where the write would not store it: a translated field in
 * the values shared by every language, which no language would keep, or a
 * shared field in one language's values, which that language's row would
 * drop.
 */
function bucketIssues(
  entry: RestoredEntry,
  buckets:
    | { localized: ReadonlySet<string>; perLanguage: ReadonlySet<string> }
    | undefined
): RestoreIssue[] {
  if (!buckets) return [];
  return [
    ...Object.keys(entry.values)
      .filter(key => buckets.localized.has(key))
      .map(key =>
        entryIssue(
          key,
          "TRANSLATED",
          "This value is kept per language. Give it in each language's values.",
          null
        )
      ),
    ...Object.entries(entry.languages).flatMap(([locale, language]) =>
      Object.keys(language.values)
        .filter(key => !buckets.perLanguage.has(key))
        .map(key =>
          entryIssue(
            key,
            "NOT_TRANSLATED",
            "This value is the same in every language. Give it with the values shared by every language.",
            locale
          )
        )
    ),
  ];
}

/**
 * The entry's documents, the default language's first, or the issues that
 * keep it from being written.
 */
export function restoredDocuments(
  entry: RestoredEntry,
  /** The site's languages; null for a site with none. */
  localization: SanitizedLocalizationConfig | null | undefined,
  /** Whether the collection keeps its values per language. */
  translated: boolean,
  /**
   * Which values belong where: `localized`, the fields kept per language,
   * which only each language's values may carry; `perLanguage`, every field a
   * language's values may carry (those, and field groups, kept per language
   * in their own tables). Absent for a collection with no languages.
   */
  buckets?: { localized: ReadonlySet<string>; perLanguage: ReadonlySet<string> }
): { documents: RestoredDocument[] } | { issues: RestoreIssue[] } {
  const given = Object.keys(entry.languages);
  if (!translated || !localization) {
    const issues = given.map(locale =>
      entryIssue(
        "",
        "UNKNOWN_LANGUAGE",
        `This collection keeps no values per language, so "${locale}" cannot be written.`,
        locale
      )
    );
    issues.push(...historyIssues(entry, locale => locale === null));
    if (issues.length > 0) return { issues };
    return {
      documents: [
        { locale: null, values: entry.values, ownValues: {}, language: null },
      ],
    };
  }
  const configured = new Set(localization.locales.map(locale => locale.code));
  const issues: RestoreIssue[] = given
    .filter(locale => !configured.has(locale))
    .map(locale =>
      entryIssue(
        "",
        "UNKNOWN_LANGUAGE",
        `"${locale}" is not one of this site's languages.`,
        locale
      )
    );
  const defaultLocale = localization.defaultLocale;
  if (!given.includes(defaultLocale)) {
    issues.push(
      entryIssue(
        "",
        "REQUIRED",
        `The entry has no values in the site's default language, "${defaultLocale}".`,
        defaultLocale
      )
    );
  }
  issues.push(
    ...historyIssues(
      entry,
      locale => locale !== null && configured.has(locale)
    ),
    ...bucketIssues(entry, buckets)
  );
  if (issues.length > 0) return { issues };
  const ordered = [
    defaultLocale,
    ...given.filter(locale => locale !== defaultLocale),
  ];
  return {
    documents: ordered.map(locale => {
      const language = entry.languages[locale];
      return {
        locale,
        values: mergedValues(entry.values, language.values),
        ownValues: language.values,
        language,
      };
    }),
  };
}

/** Whether `value` is a plain record of named values, not a list or a date. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/**
 * One language's document: the values shared by every language with that
 * language's own laid over them, merged at every depth. A field group keeps
 * its shared fields with the shared values and its translated ones with each
 * language, so a language's part of it is laid into the shared part rather
 * than in its place, and a list of its rows is laid in row by row. Where the
 * two lists do not line up (a different length, or a row that is not a
 * record), the language's list is taken as given.
 */
function mergedValues(
  shared: Record<string, unknown>,
  own: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...shared };
  for (const [key, value] of Object.entries(own)) {
    merged[key] = key in shared ? mergedValue(shared[key], value) : value;
  }
  return merged;
}

/** {@link mergedValues} for one value. */
function mergedValue(shared: unknown, own: unknown): unknown {
  if (isRecord(shared) && isRecord(own)) return mergedValues(shared, own);
  if (
    Array.isArray(shared) &&
    Array.isArray(own) &&
    shared.length === own.length &&
    shared.every(isRecord) &&
    own.every(isRecord)
  ) {
    return own.map((row, index) => mergedValues(shared[index], row));
  }
  return own;
}
