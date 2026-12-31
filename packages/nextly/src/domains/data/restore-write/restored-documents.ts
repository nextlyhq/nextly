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
import { rowId, rowPairing } from "../../../shared/lib/denied-change";
import {
  directComponentFields,
  type DirectField,
} from "../../field-groups/direct-component-fields";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import {
  rowKeyOf,
  shapeOfRow,
  type SharedStructureShape,
} from "../../i18n/shared-structure";

import { changedPaths } from "./changed-paths";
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

/** Which values belong where, for an entry kept per language; see {@link restoreBuckets}. */
export interface RestoreBuckets {
  /** The fields translated whole, which only each language's values may carry. */
  localized: ReadonlySet<string>;
  /** Every field a language's values may carry. */
  perLanguage: ReadonlySet<string>;
  /**
   * The lists each language writes to the same rows, by field: a field
   * group's instances (null: the list alone), and a list or group keeping
   * one structure in every language, with its shape, whose nested lists keep
   * it too.
   */
  rowLists: ReadonlyMap<string, SharedStructureShape | null>;
  /**
   * The shape of a field group's instance, by field (`fieldGroupShapes`):
   * its translated values, and what every language shares. A field group
   * without one is compared by its instances' ids alone.
   */
  instanceShapes?: ReadonlyMap<string, SharedStructureShape>;
}

/**
 * The issues of the entry's given working drafts: one in a language the
 * document does not keep, and two for the same language (or two shared),
 * since a document holds one working draft in each.
 */
function workingDraftIssues(
  entry: RestoredEntry,
  known: (locale: string | null) => boolean
): RestoreIssue[] {
  const seen = new Set<string | null>();
  return (entry.workingDrafts ?? []).flatMap((draft, index) => {
    const path = `workingDrafts.${index}`;
    const issues: RestoreIssue[] = [];
    if (!known(draft.locale)) {
      issues.push(
        entryIssue(
          path,
          "UNKNOWN_LANGUAGE",
          `A working draft is in "${String(draft.locale)}", which this document does not keep.`,
          draft.locale
        )
      );
    } else if (seen.has(draft.locale)) {
      issues.push(
        entryIssue(
          path,
          "DUPLICATE",
          "A document holds one working draft in each language: this one is given twice.",
          draft.locale
        )
      );
    }
    seen.add(draft.locale);
    return issues;
  });
}

/**
 * Which values belong where for a collection or Single with `companion`.
 * A field translated whole is given in each language's values alone. A list
 * or group keeping one structure in every language (`sharedStructure`) is
 * given in each language's values, and its shared part may come with the
 * values shared by every language too, as a field group's may: each
 * language's document merges the two. Field groups keep their values per
 * language in their own tables.
 */
export function restoreBuckets(
  companion: {
    localizedFields: readonly {
      name: string;
      sharedStructure?: SharedStructureShape;
    }[];
  } | null,
  fields: readonly unknown[],
  /** Whether it keeps values per language: a translation table, or field groups that do. */
  translated: boolean,
  /** Each field group's instance shape, by field (`fieldGroupShapes`). */
  instanceShapes?: ReadonlyMap<string, SharedStructureShape>
): RestoreBuckets | undefined {
  if (!translated) return undefined;
  const refs = companion?.localizedFields ?? [];
  // Every field group the entry's write reaches, a layout container's too,
  // as the readiness of its translations is asked of them.
  const groups = directComponentFields(fields as DirectField[]).map(field =>
    String(field.name)
  );
  return {
    localized: new Set(
      refs
        .filter(field => field.sharedStructure === undefined)
        .map(field => field.name)
    ),
    perLanguage: new Set([...refs.map(field => field.name), ...groups]),
    rowLists: new Map<string, SharedStructureShape | null>([
      ...refs.flatMap(field =>
        field.sharedStructure === undefined
          ? []
          : [[field.name, field.sharedStructure] as const]
      ),
      ...groups.map(name => [name, null] as const),
    ]),
    instanceShapes,
  };
}

/**
 * Each value given where the write would not store it: a translated field in
 * the values shared by every language, which no language would keep, or a
 * shared field in one language's values, which that language's row would
 * drop.
 */
function bucketIssues(
  entry: RestoredEntry,
  buckets: RestoreBuckets | undefined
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
   * Which values belong where (`restoreBuckets`). Absent for a collection
   * with no languages.
   */
  buckets?: RestoreBuckets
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
    issues.push(
      ...historyIssues(entry, locale => locale === null),
      ...workingDraftIssues(entry, locale => locale === null)
    );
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
    // A version with no language is one whose snapshot no language owns (an
    // older version, or one with nothing translated in it), which a
    // translated document's history may hold; one in a language the site
    // lacks is refused.
    ...historyIssues(
      entry,
      locale => locale === null || configured.has(locale)
    ),
    // The shared draft (null) and one in each of the site's languages.
    ...workingDraftIssues(
      entry,
      locale => locale === null || configured.has(locale)
    ),
    ...bucketIssues(entry, buckets)
  );
  if (issues.length > 0) return { issues };
  const ordered = [
    defaultLocale,
    ...given.filter(locale => locale !== defaultLocale),
  ];
  const documents = ordered.map(locale => {
    const language = entry.languages[locale];
    return {
      locale,
      values: mergedValues(entry.values, language.values),
      ownValues: language.values,
      language,
    };
  });
  const unmatched = unmatchedRows(documents, buckets);
  if (unmatched.length > 0) return { issues: unmatched };
  const disagreeing = disagreeingLanguages(documents, buckets);
  return disagreeing.length > 0 ? { issues: disagreeing } : { documents };
}

/**
 * Where a language's document disagrees with the default language's on what
 * every language writes once for them all (`RestoreBuckets.rowLists`): a
 * field group's instances, and a list's or group's rows and the values it
 * keeps alike in every language. A restore writes one set of them, so the
 * others' would be lost, or would land on rows no language reads back; each
 * place is refused by name, in the language that disagrees.
 */
function disagreeingLanguages(
  documents: readonly RestoredDocument[],
  buckets: RestoreBuckets | undefined
): RestoreIssue[] {
  if (!buckets || documents.length < 2) return [];
  return [...buckets.rowLists].flatMap(([name, shape]) => {
    // A language that gives none of it says nothing of it: its write leaves
    // what the others write. Nothing (null) is a value it gives, since its
    // write clears a field group on it, and would clear what another language
    // wrote. A list's or group's structure is the default language's; a field
    // group's instances are written by each language that gives them, so they
    // are held to the first language that does.
    const gives = (document: RestoredDocument) =>
      document.values[name] !== undefined;
    const giving = documents.filter(gives);
    const baseline = shape === null ? giving[0] : documents[0];
    if (baseline === undefined) return [];
    const instance = buckets.instanceShapes?.get(name);
    const expected = sharedSkeleton(baseline.values[name], shape, instance);
    return giving
      .filter(document => document !== baseline)
      .flatMap(document => {
        const given = sharedSkeleton(document.values[name], shape, instance);
        const paths = new Set([
          ...changedPaths(expected, given),
          ...changedPaths(given, expected),
        ]);
        return [...paths].map(path =>
          entryIssue(
            path === "" ? name : `${name}.${path}`,
            "DIFFERS_FROM_DEFAULT_LANGUAGE",
            `This differs from what "${String(baseline.locale)}" gives, but every language shares it, and a restore writes it once for them all.`,
            document.locale
          )
        );
      });
  });
}

/**
 * What every language must give alike of a value kept in every language: a
 * field group's instances (`shape` null) with every value their shape
 * (`instance`) does not keep per language, or by their ids where it has
 * none; and a list's or group's rows with every value but the translated
 * ones (`SharedStructureShape.texts`), the lists it keeps inside it in the
 * same form (`inner`).
 */
function sharedSkeleton(
  value: unknown,
  shape: SharedStructureShape | null,
  instance?: SharedStructureShape
): unknown {
  if (shape === null) {
    if (instance === undefined) {
      return Array.isArray(value) ? value.map(row => rowId(row) ?? null) : null;
    }
    const each = (row: unknown) =>
      isRecord(row) ? recordSkeleton(row, instance) : row;
    if (Array.isArray(value)) return value.map(each);
    return isRecord(value) ? each(value) : null;
  }
  if (shape.kind === "group") {
    return isRecord(value) ? recordSkeleton(value, shape) : null;
  }
  return Array.isArray(value)
    ? value.map(row => (isRecord(row) ? recordSkeleton(row, shape) : row))
    : null;
}

/**
 * {@link sharedSkeleton} for one record: its values but the translated ones,
 * by its own type's shape where a field holds several (`shapeOfRow`).
 */
function recordSkeleton(
  record: Record<string, unknown>,
  shape: SharedStructureShape
): Record<string, unknown> {
  const own = shapeOfRow(record, shape);
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !own.texts.includes(key))
      .map(([key, inner]) => [
        key,
        key in own.inner ? sharedSkeleton(inner, own.inner[key]) : inner,
      ])
  );
}

/**
 * The rows of a list every language writes to the same rows
 * (`RestoreBuckets.rowLists`) that no language could be matched to, where the
 * entry has more than one language: a row with no id, which each language's
 * write would give an id of its own, and an id given twice, whose second row
 * would take a new id in each language. Its values in one language would
 * land on a row the others do not have.
 */
function unmatchedRows(
  documents: readonly RestoredDocument[],
  buckets: RestoreBuckets | undefined
): RestoreIssue[] {
  if (!buckets || documents.length < 2) return [];
  return documents.flatMap(document =>
    [...buckets.rowLists].flatMap(([name, shape]) =>
      unmatchedRowsIn(
        document.values[name],
        shape,
        name,
        buckets.instanceShapes?.get(name)
      ).map(([path, code, message]) =>
        entryIssue(path, code, message, document.locale)
      )
    )
  );
}

/**
 * {@link unmatchedRows} for one value: the rows of a list (a repeater, or a
 * field group's instances, whose `shape` is null), and the lists a shared
 * structure keeps inside it, at every depth (`SharedStructureShape.inner`):
 * inside a field group's instance, those its own type's shape keeps
 * (`instance`, read through `shapeOfRow`).
 */
function unmatchedRowsIn(
  value: unknown,
  shape: SharedStructureShape | null,
  path: string,
  instance?: SharedStructureShape
): [string, string, string][] {
  // Each record read by its own type's shape where its list holds several
  // (`shapeOfRow`), at every depth: a zone's union would read another
  // type's list under the same name as a group, and leave its rows unchecked.
  const nested = (record: Record<string, unknown>, at: string) => {
    const own =
      shape !== null
        ? shapeOfRow(record, shape)
        : instance === undefined
          ? undefined
          : shapeOfRow(record, instance);
    return Object.entries(own?.inner ?? {}).flatMap(([name, inner]) =>
      unmatchedRowsIn(record[name], inner, `${at}.${name}`)
    );
  };
  if (shape?.kind === "group") {
    return isRecord(value) ? nested(value, path) : [];
  }
  // A single field group's instance: the lists it keeps.
  if (shape === null && isRecord(value)) return nested(value, path);
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((row: unknown, index): [string, string, string][] => {
    const at = `${path}.${index}`;
    // A list's rows by the key their translations are stored under
    // (`rowKeyOf`): a non-empty text id, or a number a list's own id field
    // holds. A field group's instances (`shape` null) keep a text id, which
    // their write requires.
    const key = shape === null ? rowId(row) : rowKeyOf(row);
    if (!isRecord(row) || key === undefined) {
      return [
        [
          at,
          "ROW_ID_REQUIRED",
          "A row of a list kept in every language needs its id, so each language's values are written to the same row.",
        ],
      ];
    }
    if (seen.has(key)) {
      return [
        [
          `${at}.id`,
          "DUPLICATE",
          "This row's id is given to another row of the list too. Give each row its own.",
        ],
      ];
    }
    seen.add(key);
    return nested(row, at);
  });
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
 * than in its place, and a list of its rows is laid in row by row: each on the
 * shared row of the same id, and by position where the rows carry no ids
 * (`rowPairing`), in the shared list's order, so every language's document
 * lists the rows alike. Where the two lists do not line up (a different
 * length, a row that is not a record, or a row no row of the other list
 * pairs with), the language's list is taken as given.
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
  if (Array.isArray(shared) && Array.isArray(own)) {
    return mergedRows(shared, own) ?? own;
  }
  return own;
}

/**
 * {@link mergedValues} for two lists of rows: each shared row with the row
 * of its own it pairs with (`rowPairing`), in the shared order; undefined
 * where they do not line up (a different length, a row that is not a
 * record, or a row left without a pair).
 */
function mergedRows(
  shared: readonly unknown[],
  own: readonly unknown[]
): Record<string, unknown>[] | undefined {
  if (shared.length !== own.length) return undefined;
  if (!shared.every(isRecord) || !own.every(isRecord)) return undefined;
  // By the key each row's translations are stored under (`rowKeyOf`), as
  // the check of a list's rows reads them: a number a list's own id field
  // holds pairs a reordered row too.
  const pairing = rowPairing(shared, own, rowKeyOf);
  const paired = shared.flatMap((_, index) => {
    const at = pairing(index);
    return at === undefined ? [] : [at];
  });
  // Every shared row paired, each with a row of its own.
  if (paired.length !== own.length || new Set(paired).size !== own.length) {
    return undefined;
  }
  return shared.map((row, index) => mergedValues(row, own[paired[index]]));
}
