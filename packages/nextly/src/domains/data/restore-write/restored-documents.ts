/**
 * A restored entry as the documents a person's saves would have made it
 * from: one per language it has, each holding the values shared by every
 * language beside that language's own, the site's default language first.
 * An entry of a collection with no languages is one document.
 *
 * Asked before anything is read or written, so an entry naming a language
 * the site does not have, missing the default one, or carrying a version
 * history that does not hold together is refused by name.
 *
 * @module domains/data/restore-write/restored-documents
 */
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";

import type { RestoredEntry, RestoredLanguage, RestoreIssue } from "./types";

/** One language of the entry, as one document. */
export interface RestoredDocument {
  /** The language; null for an entry of a collection with no languages. */
  locale: string | null;
  /** The values shared by every language, with this language's own. */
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
 * The entry's documents, the default language's first, or the issues that
 * keep it from being written.
 */
export function restoredDocuments(
  entry: RestoredEntry,
  /** The site's languages; null for a site with none. */
  localization: SanitizedLocalizationConfig | null | undefined,
  /** Whether the collection keeps its values per language. */
  translated: boolean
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
    ...historyIssues(entry, locale => locale !== null && configured.has(locale))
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
        values: { ...entry.values, ...language.values },
        ownValues: language.values,
        language,
      };
    }),
  };
}

/**
 * The documents once the before hooks returned `hooked` for the first, the
 * default language's: it holds what they returned, and each other language
 * lays its own values over the shared values they returned. Never over the
 * default language's own values, which would be judged and written as that
 * language's.
 */
export function documentsAfterHooks(
  documents: readonly RestoredDocument[],
  hooked: Record<string, unknown>
): RestoredDocument[] {
  const [first, ...others] = documents;
  if (!first) return [];
  const shared = Object.fromEntries(
    Object.entries(hooked).filter(([key]) => !(key in first.ownValues))
  );
  return [
    { ...first, values: hooked },
    ...others.map(document => ({
      ...document,
      values: { ...shared, ...document.ownValues },
    })),
  ];
}
