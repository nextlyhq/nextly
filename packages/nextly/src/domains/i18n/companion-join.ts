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

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import { batches } from "../../auth/access/retired-manage-permissions";
import { isMissingNamedColumnError } from "../../database/missing-column";
import { getService } from "../../di";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import {
  addressableFields,
  type AddressableField,
} from "../../shared/addressable-fields";
import {
  lockedForRead,
  type ReadingAdapter,
} from "../../shared/lib/read-transaction-scope";
import { extractFieldGroupReferences } from "../field-groups/storage/field-group-field-type";
import { RELEASE_PUBLISHED_STATUS } from "../releases/release-scope";
import { DOCUMENT_REVISION_COLUMN } from "../versions/document-revision";
import { draftsKeptByPart } from "../versions/part-drafts";

import { isBlank } from "./blank-value";
import { COMPANION_UPDATED_AT_COLUMN } from "./companion-columns";
import { nonBlankColumnSql } from "./non-blank-sql";
import {
  documentLanguageKey,
  fieldProvenanceOf,
  languageOutOfDateSql,
  stampSourceLocaleSql,
  type FieldProvenance,
  type ProvenanceScope,
} from "./provenance/field-status";
import {
  cachedCompanionReadiness,
  isCompanionReady,
  resolveCompanionColumn,
  type CompanionReadiness,
} from "./runtime/companion-readiness";
import { buildCompanionSchema } from "./runtime/companion-schema-build";
import { buildCompanionStampTable } from "./runtime/companion-stamp-table";
import {
  componentFieldShapesOf,
  withComponentShapes,
} from "./runtime/component-shapes";
import {
  assembleStoredValue,
  type SharedStructureShape,
  splitStoredValue,
  type StructuredField,
} from "./shared-structure";
import type { TranslationFilterState } from "./translation-filter-states";

/**
 * A quoted table or alias reference, as `sql.identifier` produces one.
 *
 * Named because the staleness comparison joins the companion to itself and has to pass those
 * references around: `sql.identifier` returns Drizzle's `Name`, not a `SQL`, and spelling the
 * distinction out here is what keeps the helpers below honest instead of casting it away.
 */
type CompanionTableRef = ReturnType<typeof sql.identifier>;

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

// The blank rule lives beside nothing else, so the shared-structure assembly reads the same one.
export { isBlank };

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
interface SelectableDb {
  // An optional column projection narrows the SELECT to specific columns; a
  // bare call selects every column of the table object.
  select: (projection?: Record<string, unknown>) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

/** A Drizzle table object exposing its columns as properties (`_parent`, `_locale`, fields). */
type CompanionTable = Record<string, unknown>;

export interface PopulateCompanionArgs {
  db: SelectableDb;
  /** The companion `_locales` Drizzle table object (from `loadCompanionSchema`). */
  companionTable: unknown;
  /** The localized fields to resolve onto each row (row key = `name`, companion column = `column`). */
  localizedFields: LocalizedFieldRef[];
  /** The result rows to mutate in place (each must carry the parent id under `idKey`). */
  rows: Record<string, unknown>[];
  /** The fallback chain: `[requested, …fallbacks, default]`. Single element = no fallback. */
  localeChain: string[];
  /** The main-row primary-key property (defaults to `"id"`). */
  idKey?: string;
  /** See {@link CompanionReadBudget.maxParams}. */
  maxParams?: number;
  /**
   * Per-locale status filter (i18n M6). When set, only companion rows whose `_status` is one of
   * these are considered — a draft translation is filtered out and the field falls back to the
   * published default, so a draft never leaks to a public read. Undefined = no filter
   * (admin/`status=all`, or a collection without per-locale status).
   *
   * A SET rather than one value, because a workflow names its own states: a read bounded to
   * "not yet public" covers `in_review` and `legal_hold` as much as `draft`, and an equality here
   * would silently treat every row in the other states as non-matching.
   */
  statusValues?: readonly string[];
  /**
   * The documents a due release has made public that this read admits (the
   * release decisions' `reveal`). A release publishes each language's row as
   * it stands, so a revealed document's rows are read whatever their status,
   * as the release will publish them. Left out, a document the read admits
   * shows no translated value until the release is applied.
   */
  revealed?: ReadonlySet<unknown>;
  /**
   * Also attach, on each row, the language each translatable value came from
   * (`_sources`, {@link SOURCE_LOCALES_KEY}): `null` for a value no language
   * holds.
   */
  sources?: boolean;
  /**
   * Also take each translation row's version counter, for a read whose version comes out of this
   * statement rather than one of its own: the translation table's runtime model does not declare
   * it, so it is named here. The rows read are then returned with it.
   */
  withRevisions?: boolean;
  /**
   * Whether the companion table is physically there, resolved by the caller.
   *
   * This module used to answer that itself by running the join and catching the failure, which is
   * a valid existence check on SQLite and MySQL and a transaction-killer on PostgreSQL: a query
   * against a missing relation marks the whole transaction aborted, so the next statement — often
   * an unrelated one — dies with `current transaction is aborted` and gets the blame. Several of
   * these reads run inside the caller's write transaction, so the check was doing the damage it
   * was written to avoid.
   *
   * Required rather than optional, and required on every one of these readers, so a new caller
   * cannot omit it and quietly reintroduce the blind join. Anything other than `ready` skips the
   * query entirely and the main table's values stand — which is exactly right before a companion
   * migration has run.
   *
   * Callers outside a transaction resolve it with `resolveCompanionReadiness`; callers inside one
   * read `cachedCompanionReadiness`, which cannot query. Undefined means unresolved, and is
   * treated as not ready for the same reason.
   */
  readiness: CompanionReadiness | undefined;
}

/**
 * Batch-populate localized fields onto `rows` for the requested language with fallback.
 * One query fetches every relevant companion row (`_parent ∈ ids`, `_locale ∈ chain`); each main
 * row then gets `row[field]` set to the fallback-resolved value. Mutates `rows` in place.
 */
export async function populateCompanionFields(
  args: PopulateCompanionArgs
): Promise<Record<string, unknown>[] | undefined> {
  const { rows, localeChain, ...shared } = args;
  return populateCompanionFieldsByLanguage({
    ...shared,
    byLanguage: [{ rows, localeChain }],
  });
}

/**
 * {@link populateCompanionFields} for several languages at once, each with its
 * own rows and fallback chain: ONE query fetches the companion rows of every
 * chain (`_parent ∈ ids`, `_locale ∈` their union), and each language's rows
 * are then resolved from them by its own chain, as a read of that language
 * alone resolves them. One language is the read above. Mutates each
 * language's rows in place.
 */
export async function populateCompanionFieldsByLanguage(
  args: Omit<PopulateCompanionArgs, "rows" | "localeChain"> & {
    byLanguage: readonly {
      rows: Record<string, unknown>[];
      localeChain: string[];
    }[];
  }
): Promise<Record<string, unknown>[] | undefined> {
  const { db, companionTable, localizedFields } = args;
  const idKey = args.idKey ?? "id";
  // Not ready means there is nothing to join to, so the main table's values stand.
  if (args.readiness !== "ready") return undefined;
  const languages = args.byLanguage.filter(
    language => language.rows.length > 0 && language.localeChain.length > 0
  );
  if (localizedFields.length === 0 || languages.length === 0) return undefined;

  // Every read first, then every row filled: a read that fails leaves no
  // row half translated. One row per entry and the union of the chains, so
  // the entries every language asks about are read once for them all.
  const ids = [
    ...new Set(
      languages
        .flatMap(language => language.rows.map(r => r[idKey]))
        .filter((id): id is string | number => id !== null && id !== undefined)
    ),
  ];
  const companionRows = await readCompanionRows({
    db,
    companionTable,
    rows: ids.map(id => ({ [idKey]: id })),
    idKey,
    locales: [...new Set(languages.flatMap(language => language.localeChain))],
    maxParams: args.maxParams,
    withRevisions: args.withRevisions,
  });
  if (companionRows === undefined) return undefined;

  // A container placing a component is put back by its component's fields, read on this read's
  // own handle (`withComponentShapes`).
  const refs = await withComponentShapes(localizedFields, db);
  for (const language of languages) {
    fillCompanionFields({
      localizedFields: refs,
      statusValues: args.statusValues,
      revealed: args.revealed,
      idKey: args.idKey,
      rows: language.rows,
      localeChain: language.localeChain,
      companionRows,
      sources: args.sources,
    });
  }
  return companionRows;
}

/** How many values one companion read may bind. */
interface CompanionReadBudget {
  /**
   * The most values one statement may bind, the adapter's
   * `maxParamsPerQuery`. A read binds one per row id and one per language,
   * so a batch of more is read in several statements, splitting the
   * languages too where they alone would reach it. Absent, one statement.
   */
  maxParams?: number;
}

/**
 * The companion rows of `rows` (by their `idKey`) in `locales`, in as many
 * statements as `maxParams` needs, every one read before any is used.
 * `undefined` where no row carries an id, which reads nothing.
 */
async function readCompanionRows(
  args: CompanionReadBudget & {
    db: SelectableDb;
    companionTable: unknown;
    rows: Record<string, unknown>[];
    idKey: string;
    locales: string[];
    /** See {@link PopulateCompanionArgs.withRevisions}. */
    withRevisions?: boolean;
  }
): Promise<Record<string, unknown>[] | undefined> {
  const ids = args.rows
    .map(row => row[args.idKey])
    .filter((id): id is string | number => id !== null && id !== undefined);
  if (ids.length === 0) return undefined;
  const table = args.companionTable as CompanionTable;
  const limit = args.maxParams;
  const bounded = limit !== undefined && Number.isFinite(limit);
  // Each statement binds a run of languages and a run of ids. The languages
  // take what they need, leaving at least one bind for an id.
  const localeRun = bounded
    ? Math.max(1, Math.min(args.locales.length, limit - 1))
    : args.locales.length;
  const idRun = bounded
    ? Math.max(1, limit - localeRun)
    : Number.MAX_SAFE_INTEGER;
  // The counter, when asked for, beside the row the runtime model describes.
  const projection = args.withRevisions
    ? {
        translation: args.companionTable,
        revision: sql`${args.companionTable}.${sql.identifier(DOCUMENT_REVISION_COLUMN)}`,
      }
    : undefined;
  const rows: Record<string, unknown>[] = [];
  for (const locales of batches(args.locales, localeRun)) {
    for (const run of batches(ids, idRun)) {
      const read = await args.db
        .select(projection)
        .from(args.companionTable)
        .where(
          and(
            inArray(table._parent as never, run),
            inLocaleChain(table, locales)
          )
        );
      rows.push(
        ...(projection
          ? read.map(result => ({
              ...(result.translation as Record<string, unknown>),
              [DOCUMENT_REVISION_COLUMN]: result.revision,
            }))
          : read)
      );
    }
  }
  return rows;
}

/**
 * The companion rows of `localeChain`'s languages: `_locale = <code>` for a chain of one, as a
 * single-language site's always is, and `_locale IN (…)` for a longer one.
 */
function inLocaleChain(companionTable: unknown, localeChain: string[]): SQL {
  const localeCol = (companionTable as CompanionTable)._locale as never;
  return localeChain.length === 1
    ? eq(localeCol, localeChain[0])
    : inArray(localeCol, localeChain);
}

/** One result of a left join: a row, one of its translations or none, and that translation's counter. */
interface JoinedResult {
  entry: Record<string, unknown> | null;
  translation: Record<string, unknown> | null;
  revision?: unknown;
}

/** A Drizzle-select surface with a left join, as a read takes its rows' companion rows with them. */
interface JoinableQuery extends PromiseLike<JoinedResult[]> {
  orderBy: (...columns: unknown[]) => PromiseLike<JoinedResult[]>;
}
interface JoinableDb {
  select: (projection: Record<string, unknown>) => {
    from: (table: unknown) => {
      leftJoin: (
        table: unknown,
        on: SQL
      ) => {
        where: (where: SQL | SQLWrapper | undefined) => JoinableQuery;
      };
    };
  };
}

/**
 * Rows and their companion rows for `localeChain`, in one statement: each row left-joined to its
 * translations in the chain's languages, so a read that took them after the rows makes one round
 * trip instead of two. The join gives one result per language a row has a translation in, or one
 * with none; the rows come back once each, in the order the statement returned them first.
 *
 * `projection` is what is selected of the main table: the table itself, or its columns with any
 * computed ones the caller needs beside them.
 */
export async function selectRowsWithCompanion(args: {
  db: unknown;
  mainTable: unknown;
  projection?: Record<string, unknown>;
  where: SQL | SQLWrapper | undefined;
  orderBy?: unknown[];
  companionTable: unknown;
  localeChain: string[];
  idKey?: string;
  /**
   * Also take each translation row's version counter, for a read whose version comes out of this
   * statement: the translation table's runtime model does not declare it, so it is named here.
   */
  withRevisions?: boolean;
  /**
   * The adapter the read is made through, when it may run inside a read
   * routed to a transaction: the rows are then read with a shared lock
   * (`lockedForRead`). Absent, nothing is locked.
   */
  lockingOn?: ReadingAdapter;
}): Promise<{
  rows: Record<string, unknown>[];
  companionRows: Record<string, unknown>[];
}> {
  const idKey = args.idKey ?? "id";
  const main = args.mainTable as Record<string, unknown>;
  const companion = args.companionTable as CompanionTable;
  const query = (args.db as JoinableDb)
    .select({
      entry: args.projection ?? args.mainTable,
      translation: args.companionTable,
      ...(args.withRevisions
        ? {
            revision: sql`${args.companionTable}.${sql.identifier(DOCUMENT_REVISION_COLUMN)}`,
          }
        : {}),
    })
    .from(args.mainTable)
    .leftJoin(
      args.companionTable,
      and(
        eq(companion._parent as never, main[idKey] as never),
        inLocaleChain(args.companionTable, args.localeChain)
      ) as SQL
    )
    .where(args.where);
  const ordered =
    args.orderBy && args.orderBy.length > 0
      ? query.orderBy(...args.orderBy)
      : query;
  // Locked last, after any order: the lock clause closes the statement.
  const joined = await (args.lockingOn
    ? lockedForRead(ordered, args.lockingOn, args.mainTable)
    : ordered);

  const rows: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const companionRows: Record<string, unknown>[] = [];
  for (const result of joined) {
    const entry = result.entry;
    if (entry && !seen.has(entry[idKey])) {
      seen.add(entry[idKey]);
      rows.push(entry);
    }
    if (result.translation) {
      companionRows.push(
        args.withRevisions
          ? {
              ...result.translation,
              [DOCUMENT_REVISION_COLUMN]: result.revision,
            }
          : result.translation
      );
    }
  }
  return { rows, companionRows };
}

/**
 * One entry and its companion rows for `localeChain`, in one statement, as
 * {@link selectRowsWithCompanion} reads any number of rows. `where` selects at most one entry.
 */
export async function selectEntryWithCompanion(args: {
  db: unknown;
  mainTable: unknown;
  /** What is selected of the main table; the whole table when absent. */
  projection?: Record<string, unknown>;
  where: SQL | SQLWrapper | undefined;
  companionTable: unknown;
  localeChain: string[];
  idKey?: string;
  /**
   * The adapter the read is made through, when it may run inside a read
   * routed to a transaction: the entry's row is then read with a shared lock
   * (`lockedForRead`). Absent, nothing is locked.
   */
  lockingOn?: ReadingAdapter;
}): Promise<{
  entry: Record<string, unknown> | undefined;
  companionRows: Record<string, unknown>[];
}> {
  const { rows, companionRows } = await selectRowsWithCompanion({
    ...args,
    withRevisions: true,
  });
  return { entry: rows[0], companionRows };
}

/**
 * Sets each row's localized fields from `companionRows`, the companion rows already read for
 * them, resolving each field down the fallback chain. Shared by the batched read above and by a
 * detail read that took its companion rows in the same query as its main row, so both resolve a
 * row the same way. Mutates `rows` in place.
 */
export function fillCompanionFields(args: {
  rows: Record<string, unknown>[];
  companionRows: Record<string, unknown>[];
  localizedFields: LocalizedFieldRef[];
  localeChain: string[];
  statusValues?: readonly string[];
  /** See `revealed` on {@link PopulateCompanionArgs}. */
  revealed?: ReadonlySet<unknown>;
  idKey?: string;
  /** Also attach each value's source language (`PopulateCompanionArgs.sources`). */
  sources?: boolean;
}): void {
  const idKey = args.idKey ?? "id";
  const byParent = indexCompanionRowsByParent(
    args.companionRows,
    args.statusValues,
    args.revealed
  );

  // A unique field is read in the requested language alone (`LocalizedFieldRef.unique`).
  const ownLanguage = args.localeChain.slice(0, 1);
  for (const row of args.rows) {
    const perLocaleRows = byParent.get(row[idKey]) ?? {};
    const found: Record<string, string | null> = {};
    for (const field of args.localizedFields) {
      if (field.sharedStructure) {
        // The structure is on the main row; a row read without it (a read of the translated
        // values alone) has nothing to fill and keeps no key for it.
        if (!Object.hasOwn(row, field.name)) continue;
        const overlays = args.localeChain.map(
          code => perLocaleRows[code]?.[field.column]
        );
        row[field.name] = assembleStoredValue(
          row[field.name],
          overlays,
          field.sharedStructure
        );
        // The first language whose overlay holds anything, as a whole field's source.
        if (args.sources) {
          const index = overlays.findIndex(overlay => !isBlank(overlay));
          found[field.name] = index < 0 ? null : args.localeChain[index];
        }
        continue;
      }
      const chain = field.unique === true ? ownLanguage : args.localeChain;
      const perLocaleValue: Record<string, unknown> = {};
      for (const code of chain) {
        perLocaleValue[code] = perLocaleRows[code]?.[field.column];
      }
      const picked = resolveLocalizedSource(perLocaleValue, chain);
      row[field.name] = picked.value;
      if (args.sources) found[field.name] = picked.locale;
    }
    if (args.sources) row[SOURCE_LOCALES_KEY] = found;
  }
}

/** A Drizzle-select surface that also supports `.limit()` for a single-row read. */
interface LimitableDb {
  // An optional column projection narrows the SELECT; a bare call selects every
  // column of the table object.
  select: (projection?: Record<string, unknown>) => {
    from: (table: unknown) => {
      where: (cond: unknown) => {
        limit: (n: number) => Promise<Record<string, unknown>[]>;
      };
    };
  };
}

/**
 * Read one companion row's per-locale `_status` for `(parentId, locale)`.
 *
 * Goes through the Drizzle companion table object rather than raw SQL, so the
 * read uses the same typed query builder the populate helpers do. Returns the
 * `_status` string, or `null` when no companion row exists for the pair (or the
 * stored value is not a string). An entity whose companion migration has not run yet is not
 * queried at all and reads as having no per-locale status — see `readiness` on
 * {@link PopulateCompanionArgs}. Everything else propagates: this value drives the
 * publish/unpublish transition, so reading a real failure as "no per-locale status" would emit a
 * spurious event.
 */
export async function readCompanionLocaleStatus(
  db: LimitableDb,
  companionTable: unknown,
  parentId: string | number,
  locale: string,
  readiness: CompanionReadiness | undefined
): Promise<string | null> {
  if (readiness !== "ready") return null;
  const table = companionTable as CompanionTable;
  // A companion built without per-language status has no `_status` column, so
  // there is no status of the language's own to read.
  if (table._status === undefined) return null;
  // Projects only `_status`: a bare select names every column of the table
  // object, and one whose migration has not run yet would fail the read, and
  // inside a write's transaction on PostgreSQL abort the write with it.
  const rows = await db
    .select({ _status: table._status })
    .from(companionTable)
    .where(
      and(
        eq(table._parent as never, parentId),
        eq(table._locale as never, locale)
      )
    )
    .limit(1);
  const status = rows[0]?._status;
  return typeof status === "string" ? status : null;
}

/**
 * Whether a companion `_locales` row exists for `(parentId, locale)`.
 *
 * Distinct from {@link readCompanionLocaleStatus}: a row can exist while every
 * translatable value is blank/null, which a value read cannot tell apart from a
 * missing row. Callers deciding whether a snapshot is locale-specific need the
 * row's existence, not its contents. Projects only `_parent` so unrelated
 * companion drift cannot fail the probe. A companion that is not there is not queried and reports
 * no row — see `readiness` on {@link PopulateCompanionArgs}.
 */
export async function companionRowExists(
  db: LimitableDb,
  companionTable: unknown,
  parentId: string | number,
  locale: string,
  readiness: CompanionReadiness | undefined
): Promise<boolean> {
  if (readiness !== "ready") return false;
  const table = companionTable as CompanionTable;
  const rows = await db
    .select({ parent: table._parent })
    .from(companionTable)
    .where(
      and(
        eq(table._parent as never, parentId),
        eq(table._locale as never, locale)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Read every locale's per-locale `_status` for one entry, keyed by locale.
 *
 * The all-locales companion of {@link readCompanionLocaleStatus}: one query over
 * the Drizzle companion table returns every stored translation's status, so a
 * publish-all can tell which locales actually transition from the single flip.
 * Only locales that have a companion row appear. Goes through the typed query
 * builder rather than raw SQL, and is not run at all against a companion that is not there — see
 * `readiness` on {@link PopulateCompanionArgs}.
 */
export async function readCompanionLocaleStatusAll(
  db: SelectableDb,
  companionTable: unknown,
  parentId: string | number,
  readiness: CompanionReadiness | undefined
): Promise<Map<string, string | null>> {
  const byParent = await readCompanionLocaleStatusAllOf(
    db,
    companionTable,
    [parentId],
    readiness
  );
  return byParent.get(String(parentId)) ?? new Map();
}

/**
 * {@link readCompanionLocaleStatusAll} for many parents in one query, keyed by
 * the parent's id as a string. A parent with no companion row is absent.
 */
export async function readCompanionLocaleStatusAllOf(
  db: SelectableDb,
  companionTable: unknown,
  parentIds: readonly (string | number)[],
  readiness: CompanionReadiness | undefined
): Promise<Map<string, Map<string, string | null>>> {
  const table = companionTable as CompanionTable;
  const byParent = new Map<string, Map<string, string | null>>();
  if (readiness !== "ready" || parentIds.length === 0) return byParent;
  // A companion built without per-language status has no `_status` column, as an untranslated
  // entity's under `experimental.perLanguageStorage`, which publishes as a document: no state of
  // its own per language to read, as `readCompanionLocaleStatus` answers too.
  if (table._status === undefined) return byParent;
  // Project ONLY the columns this scan needs. A bare `.select()` requests
  // every column of the configured Drizzle table object, which throws a
  // missing-column error when the companion table is behind its metadata (a
  // localized field added but its column migration not yet applied) — blocking
  // an otherwise valid publish. `_parent`/`_locale`/`_status` always exist.
  const rows = await db
    .select({
      parent: table._parent,
      locale: table._locale,
      status: table._status,
    })
    .from(companionTable)
    .where(inArray(table._parent as never, [...new Set(parentIds)]));
  for (const row of rows) {
    const locale = row.locale;
    if (typeof locale !== "string") continue;
    const parent = String(row.parent);
    const byLocale = byParent.get(parent) ?? new Map<string, string | null>();
    byLocale.set(locale, typeof row.status === "string" ? row.status : null);
    byParent.set(parent, byLocale);
  }
  return byParent;
}

export interface PopulateCompanionAllArgs {
  db: SelectableDb;
  companionTable: unknown;
  localizedFields: LocalizedFieldRef[];
  rows: Record<string, unknown>[];
  /** Every configured locale code to project. */
  locales: string[];
  idKey?: string;
  /**
   * Per-locale status filter (i18n M6). When set (e.g. `"published"`), a companion row whose
   * `_status` differs is treated as absent, so a published `locale=all` read never surfaces a
   * draft translation. Undefined = no filter (admin / no per-locale status).
   */
  statusValues?: readonly string[];
  /** See `revealed` on {@link PopulateCompanionArgs}. */
  revealed?: ReadonlySet<unknown>;
  /** See `readiness` on {@link PopulateCompanionArgs}. */
  readiness: CompanionReadiness | undefined;
  /** See {@link CompanionReadBudget.maxParams}. */
  maxParams?: number;
}

/**
 * The structures of `source`'s repeaters and groups keeping one structure in every language, by
 * field name: what an every-language read lays each language's overlay on
 * (`populateCompanionFieldsAllLocales`), which reads into rows holding their id alone. Taken from a
 * row as read (one language's text on it, named by field) or as stored (named by column): either
 * way its structure alone, the text
 * split off by its shape, read with its components' fields on `db`.
 */
export async function structuresBeside(
  source: Record<string, unknown>,
  localizedFields: readonly LocalizedFieldRef[],
  db: unknown
): Promise<Record<string, unknown>> {
  if (!localizedFields.some(field => field.sharedStructure)) return {};
  return structuresIn(source, await withComponentShapes(localizedFields, db));
}

/**
 * {@link structuresBeside} by refs whose shapes already hold their components' fields
 * (`withComponentShapes`): what a read of many rows takes, resolving the shapes once for them all.
 */
export function structuresIn(
  source: Record<string, unknown>,
  refs: readonly LocalizedFieldRef[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of refs) {
    if (!field.sharedStructure) continue;
    // A row as read names it by field, a main row as stored by column.
    const key = Object.hasOwn(source, field.name)
      ? field.name
      : Object.hasOwn(source, field.column)
        ? field.column
        : null;
    if (key === null) continue;
    out[field.name] = splitStoredValue(
      source[key],
      field.sharedStructure
    ).structure;
  }
  return out;
}

/**
 * `locale=all` variant (admin/export): instead of one resolved value, set each localized field
 * to a language-keyed object (`{ en: "...", de: "..." }`) covering every configured locale.
 * Missing translations are `null`. Mutates `rows` in place; a companion that is not there yet is
 * not queried (same as {@link populateCompanionFields}).
 */
export async function populateCompanionFieldsAllLocales(
  args: PopulateCompanionAllArgs
): Promise<void> {
  const { db, companionTable, localizedFields, rows, locales } = args;
  const idKey = args.idKey ?? "id";
  if (args.readiness !== "ready") return;
  if (
    rows.length === 0 ||
    localizedFields.length === 0 ||
    locales.length === 0
  ) {
    return;
  }
  // Every read first, then every row filled: a read that fails leaves no
  // row half translated.
  const companionRows = await readCompanionRows({
    db,
    companionTable,
    rows,
    idKey,
    locales,
    maxParams: args.maxParams,
  });
  if (companionRows === undefined) return;

  // A container placing a component is put back by its component's fields (`withComponentShapes`).
  const refs = await withComponentShapes(localizedFields, db);
  const byParent = indexCompanionRowsByParent(
    companionRows,
    args.statusValues,
    args.revealed
  );

  for (const row of rows) {
    const perLocaleRows = byParent.get(row[idKey]) ?? {};
    for (const field of refs) {
      const keyed: Record<string, unknown> = {};
      if (field.sharedStructure) {
        // Each language's value assembled from the one structure and that language's overlay
        // alone, where the row holds the structure.
        if (!Object.hasOwn(row, field.name)) continue;
        const shape = field.sharedStructure;
        for (const code of locales) {
          keyed[code] = assembleStoredValue(
            row[field.name],
            [perLocaleRows[code]?.[field.column]],
            shape
          );
        }
        row[field.name] = keyed;
        continue;
      }
      for (const code of locales) {
        keyed[code] = perLocaleRows[code]?.[field.column] ?? null;
      }
      row[field.name] = keyed;
    }
  }
}

/**
 * `column` in `states`: an equality for one, a set for several, and no row
 * for none (an empty `IN ()` two dialects refuse).
 */
function statusIn(column: SQL, states: readonly string[]): SQL {
  if (states.length === 0) return sql`1=0`;
  if (states.length === 1) return sql`${column} = ${states[0]}`;
  return sql`${column} IN (${sql.join(
    states.map(state => sql`${state}`),
    sql`, `
  )})`;
}

/**
 * Build an ORDER BY expression for a localized field: a `COALESCE` of correlated subqueries,
 * one per fallback-chain locale, each pulling the companion value for that locale
 * (`NULLIF(...,'')` so a blank translation falls back in sort too). Used in-query so ORDER BY +
 * LIMIT/OFFSET paginate correctly (a post-query populate cannot sort across pages).
 */
export function buildLocalizedOrderExpr(args: {
  companionTableName: string;
  mainIdColumn: unknown;
  /** The companion column name (snake_case). */
  column: string;
  localeChain: string[];
  /**
   * Per-locale status filter. When set, each subquery also requires `_status` to be one of
   * these, so a public read never orders by a draft translation's value (an ordering-only leak
   * otherwise).
   */
  statusValues?: readonly string[];
  /**
   * The column does not store text (`LocalizedFieldRef.nonText`): never blank,
   * and never compared with an empty string.
   */
  nonText?: boolean;
  /**
   * The entity is not translated: its values are kept per language for
   * storage alone, so an empty string is a value rather than a translation
   * left blank, and sorts as the value it was when it was kept on the
   * entity's own row. A language holding text is still read first, as the
   * read shows it; the empty string is ordered by where none does.
   */
  blankIsValue?: boolean;
}): SQL {
  const {
    companionTableName,
    mainIdColumn,
    column: columnName,
    localeChain,
    statusValues,
  } = args;
  const t = sql.identifier(companionTableName);
  const col = sql.identifier(columnName);
  const statusPredicate = statusMembership(t, statusValues);
  const valueIn = (code: string) =>
    sql`(SELECT ${t}.${col} FROM ${t} WHERE ${t}.${sql.identifier("_parent")} = ${mainIdColumn} AND ${t}.${sql.identifier("_locale")} = ${code}${statusPredicate})`;
  if (args.nonText === true) {
    const values = localeChain.map(valueIn);
    return values.length === 1
      ? values[0]
      : sql`COALESCE(${sql.join(values, sql`, `)})`;
  }
  const perLocale = [
    ...localeChain.map(code => sql`NULLIF(${valueIn(code)}, '')`),
    // Where no language holds text, the first empty string, as a value.
    ...(args.blankIsValue === true ? localeChain.map(valueIn) : []),
  ];
  // One language, as a read with fallback off asks: its value alone. SQLite
  // refuses COALESCE with a single argument.
  if (perLocale.length === 1) return perLocale[0];
  return sql`COALESCE(${sql.join(perLocale, sql`, `)})`;
}

/**
 * Build an EXISTS subquery against the companion table for a localized field filter/search
 * (mirrors the component-field EXISTS pattern). Matches when a companion row for the given
 * `locale` and parent satisfies `valueCondition` (a SQL fragment referencing the companion column).
 */
export function buildCompanionExists(args: {
  companionTableName: string;
  mainIdColumn: unknown;
  locale: string;
  valueCondition: SQL;
  /**
   * Per-locale status filter (i18n M6). When set (e.g. `"published"`), the EXISTS only matches a
   * companion row whose `_status` equals it, so a where/search filter can't match a draft
   * translation on a published read. Undefined = no status constraint (admin / no per-locale status).
   */
  statusValues?: readonly string[];
}): SQL {
  const {
    companionTableName,
    mainIdColumn,
    locale,
    valueCondition,
    statusValues,
  } = args;
  const t = sql.identifier(companionTableName);
  const statusCond = statusMembership(t, statusValues);
  return sql`EXISTS (
    SELECT 1 FROM ${t}
    WHERE ${t}.${sql.identifier("_parent")} = ${mainIdColumn}
    AND ${t}.${sql.identifier("_locale")} = ${locale}
    AND ${valueCondition}${statusCond}
  )`;
}

// Declared in a module of its own, which imports nothing, so a browser can read
// the list without the SQL this file builds. Re-exported so every server
// caller keeps importing it from here.
export {
  TRANSLATION_FILTER_STATES,
  type TranslationFilterState,
} from "./translation-filter-states";

export interface TranslationStatusFilter {
  /** Target locale code. */
  locale: string;
  /** Which translation state to keep. */
  state: TranslationFilterState;
}

/**
 * Build a SQL condition for the list "language filter" (i18n M7): keep only entries whose target
 * locale is in the requested translation state. Returns `undefined` when the filter is a no-op
 * (e.g. "translated in the default locale" — always true; or a draft/published filter on a
 * collection without per-locale status), and a always-false `1=0` for "missing in the default
 * locale" (the default is the fallback source, never missing). Mirrors the read-time
 * blank=untranslated rule (spec §8): "translated" = a companion row with a non-blank field.
 */
export function buildTranslationStatusCondition(args: {
  /**
   * The entity's own translation table. Absent for an entity with none (`parentTableName` and
   * `components` are then given): its only translatable text is in its top-level components, so a
   * language has content only there and no status of its own, and `stale` weighs its components'
   * stamps and records alone, as the overview reads such an entity
   * (`populateComponentOnlyTranslationStatus`).
   */
  companionTableName?: string;
  mainIdColumn: unknown;
  /** Localized companion columns (snake_case) for the non-blank test. */
  localizedColumns: string[];
  /**
   * Those of `localizedColumns` that do not store text
   * (`LocalizedFieldRef.nonText`): non-blank when not null, never compared
   * with an empty string.
   */
  nonTextColumns?: readonly string[];
  /** Whether the companion carries `_status` (draft/published filters need it). */
  hasStatus: boolean;
  /**
   * Whether the companion physically carries `_updated_at` (the `stale` filter needs it).
   *
   * A companion created before `_updated_at` existed lacks the column until a reconcile reaches it, and
   * naming a missing column would fail the whole query. Absent or `false` makes `stale` answer
   * "nothing here is known to be stale" rather than erroring or, far worse, matching everything.
   */
  hasUpdatedAt?: boolean;
  defaultLocale: string;
  filter: TranslationStatusFilter;
  /**
   * The collection or Single, where its values' provenance is recorded (the table is there):
   * `stale` then judges a language by its recorded values where it has any.
   */
  provenance?: ProvenanceScope;
  /**
   * The states the `published` filter counts as published: the workflow's
   * public states, as a public read resolved them. Absent, the one state
   * named `published`.
   */
  publicStates?: readonly string[];
  /**
   * The entity's own table, which its component instances name (`_parent_table`): needed with
   * `components`.
   */
  parentTableName?: string;
  /**
   * The components placed at the entity's top level (`placedComponentTranslations`): a language
   * whose only text is in one of them has content, as the overview (`buildLocaleMeta`'s
   * `componentContent`) reports it, so `translated`, `missing`, `draft` and `published` read it
   * too, and `stale` weighs the stamps of those whose translation table carries one (`stamped`)
   * beside the language's own row's, as `componentLanguageStale` does. Absent or empty, the
   * entity's own rows alone, as before.
   */
  components?: readonly PlacedComponentTranslations[];
}): SQL | undefined {
  const { mainIdColumn, localizedColumns, hasStatus, defaultLocale, filter } =
    args;
  const { locale, state } = filter;
  const isDefault = locale === defaultLocale;

  // Qualified by an arbitrary table reference rather than by `t` directly, because the `stale` arm
  // below needs the SAME non-blank rule applied to an ALIASED copy of this table. Two spellings of
  // "this locale has content" would let one filter disagree with another about the same row, which
  // is the two-tab defect this function already carries a fix for.
  const nonText = new Set(args.nonTextColumns ?? []);
  const nonBlankOn = (ref: CompanionTableRef): SQL =>
    localizedColumns.length > 0
      ? sql.join(
          localizedColumns.map(c => nonBlankColumnSql(ref, c, nonText.has(c))),
          sql` OR `
        )
      : sql`1=0`;

  // The language's own row, where the entity has a translation table of its own. With none, the
  // language's text is all in its components and it has no status of its own: no arm below is
  // then asked for a row.
  const own =
    args.companionTableName === undefined
      ? undefined
      : ownRowsOf(args.companionTableName, mainIdColumn, locale, nonBlankOn);

  // The language's text in the entity's top-level components, as the overview counts it
  // (`componentContent`): one EXISTS per placed component, ORed. Correlated with the document
  // alone, never with the entity's own row, so a language with no row of its own still has it.
  const parentTableName = args.parentTableName;
  const inComponents =
    parentTableName === undefined
      ? []
      : (args.components ?? []).map(component =>
          componentTextExists({
            component,
            mainIdColumn,
            parentTableName,
            locale,
          })
        );
  // "The language has content": its own row's text, or a component's. Exactly the entity-only
  // condition where it has no component, so such an entity's SQL is unchanged; the components'
  // alone where the entity has no table of its own, and nothing's where it has neither.
  const content = [
    ...(own === undefined ? [] : [sql`EXISTS (${own.rowFor(own.nonBlank)})`]),
    ...inComponents,
  ];
  const hasContent =
    content.length === 0
      ? sql`1=0`
      : content.length === 1
        ? content[0]
        : sql`(${sql.join(content, sql` OR `)})`;

  switch (state) {
    case "translated":
      // Default locale is always translated (fallback source) → no restriction.
      return isDefault ? undefined : hasContent;
    case "missing":
      // Nothing is missing in the default locale.
      return isDefault ? sql`1=0` : sql`NOT ${hasContent}`;
    case "draft":
    case "published":
      // No row of its own carries a status where the entity has no table of its own.
      if (own === undefined || !hasStatus) return undefined;
      // The lifecycle state AND actual content. `_status` alone is not enough:
      // a companion row can carry a status while every localized column is
      // still blank, and such a row satisfied BOTH this arm and `missing`
      // above — which is `NOT EXISTS (row with non-blank content)`. The same
      // document then appeared under "Not translated" and under "Draft" at
      // once, and a translator could not tell which tab was lying.
      //
      // Conjoining `nonBlank` settles it in the direction the rest of this
      // function already takes: throughout, "translated" means a companion row
      // with non-blank content (spec §8's blank=untranslated rule), so a
      // status with nothing written is untranslated with a status attached,
      // not a draft translation.
      //
      // A component's translation table carries no `_status`: the language's status is its own
      // row's, as the overview reports it, and the content beside it may be that row's text or a
      // component's (`inComponents`), as the overview's `translated` counts either. A language
      // with component text and no row of its own has no status, and is in neither tab.
      return sql`EXISTS (${own.rowFor(sql`${statusIn(sql`${own.t}.${sql.identifier("_status")}`, state === "published" && args.publicStates ? args.publicStates : [state])} AND (${inComponents.length === 0 ? own.nonBlank : sql`${own.nonBlank} OR ${sql.join(inComponents, sql` OR `)}`})`)})`;
    case "stale":
      // Translated, but the source moved afterwards.
      //
      // 🔴 `1=0`, never `undefined`, in EVERY refusing branch, and the difference is the whole
      // safety of this arm. `undefined` means "no restriction", so a worklist tab asking "what
      // needs review" would answer with EVERY document of a collection that cannot answer the
      // question at all — confidently, with nothing on screen to suggest the collection was the
      // problem. `1=0` says "nothing here is KNOWN to be stale", which is what an unanswerable
      // question honestly returns.
      //
      // The default locale IS the source, so it cannot be stale against itself.
      if (isDefault) return sql`1=0`;
      if (own === undefined) {
        // No row of its own: stale by the components' stamps and records alone, as the overview
        // reads an entity with no translation table. With no component either, nothing is known to
        // be stale.
        if (parentTableName === undefined || inComponents.length === 0) {
          return sql`1=0`;
        }
        return sql`(${hasContent} AND ${componentStaleCondition({
          mainIdColumn,
          parentTableName,
          components: args.components ?? [],
          locale,
          defaultLocale,
          provenance: args.provenance,
        })})`;
      }
      if (args.hasUpdatedAt !== true) return sql`1=0`;
      if (parentTableName === undefined || inComponents.length === 0) {
        return buildStaleCondition({
          table: own.t,
          mainIdColumn,
          locale,
          defaultLocale,
          nonBlankOn,
          provenance: args.provenance,
        });
      }
      // The overview's composition (`buildLocaleMeta`): content, its own or a component's, and
      // stale by its own row (`readStaleLocales`, which asks no content of the row) or with its
      // components' stamps weighed beside the row's (`componentLanguageStale`).
      return sql`(${hasContent} AND (${buildStaleCondition({
        table: own.t,
        mainIdColumn,
        locale,
        defaultLocale,
        provenance: args.provenance,
      })} OR ${componentStaleCondition({
        table: own.t,
        mainIdColumn,
        parentTableName,
        components: args.components ?? [],
        locale,
        defaultLocale,
        provenance: args.provenance,
      })}))`;
    default:
      return undefined;
  }
}

/**
 * The language's own row in the entity's translation table, as {@link buildTranslationStatusCondition}
 * reads it: the table, whether the row holds text, and the row's `SELECT` for a condition.
 */
function ownRowsOf(
  table: string,
  mainIdColumn: unknown,
  locale: string,
  nonBlankOn: (ref: CompanionTableRef) => SQL
): {
  t: CompanionTableRef;
  nonBlank: SQL;
  rowFor: (cond: SQL) => SQL;
} {
  const t = sql.identifier(table);
  return {
    t,
    nonBlank: nonBlankOn(t),
    rowFor: (cond: SQL) =>
      sql`SELECT 1 FROM ${t} WHERE ${t}.${sql.identifier("_parent")} = ${mainIdColumn} AND ${t}.${sql.identifier("_locale")} = ${locale} AND (${cond})`,
  };
}

/**
 * Whether the document holds non-blank text in `locale` in one placed top-level component: an
 * instance of it (`_parent_id` / `_parent_table` / `_parent_field` naming the document and the
 * field) with a translation row in the language holding a value, by the same non-blank rule as
 * the entity's own row ({@link nonBlankColumnSql}). The SQL twin of what `readComponentLanguages`
 * reports as `content`.
 *
 * Ids are compared as stored: a document's id, `_parent_id` and the translation row's `_parent`
 * are text on every dialect, as the component-field filter and the instance read compare them.
 * Both tables are aliased, with prefixed names, so neither can shadow a table of the enclosing
 * query.
 */
function componentTextExists(args: {
  component: PlacedComponentTranslations;
  mainIdColumn: unknown;
  parentTableName: string;
  locale: string;
}): SQL {
  const { component, mainIdColumn, parentTableName, locale } = args;
  const nonText = new Set(component.nonTextColumns);
  const nonBlank =
    component.columns.length > 0
      ? sql.join(
          component.columns.map(c =>
            nonBlankColumnSql(COMPONENT_TEXT, c, nonText.has(c))
          ),
          sql` OR `
        )
      : sql`1=0`;
  return sql`EXISTS (
    SELECT 1 ${componentRowsSql({
      component,
      mainIdColumn,
      parentTableName,
      locale: sql`${locale}`,
    })}
    AND (${nonBlank})
  )`;
}

/** The aliases {@link componentRowsSql} gives a component's instances and their translation rows. */
const COMPONENT_INSTANCE = sql.identifier("nx_component_instance");
const COMPONENT_TEXT = sql.identifier("nx_component_text");

/**
 * The FROM and WHERE of the document's translation rows in `locale` of one placed top-level
 * component: its instances (`_parent_id` / `_parent_table` / `_parent_field` naming the document
 * and the field) as {@link COMPONENT_INSTANCE}, joined to their rows as {@link COMPONENT_TEXT}.
 * ONE spelling for the content test ({@link componentTextExists}) and the stamp
 * ({@link componentStampSql}), so the two read the same rows.
 */
function componentRowsSql(args: {
  component: PlacedComponentTranslations;
  mainIdColumn: unknown;
  parentTableName: string;
  locale: SQL;
}): SQL {
  const { component, mainIdColumn, parentTableName, locale } = args;
  const instance = COMPONENT_INSTANCE;
  const text = COMPONENT_TEXT;
  return sql`FROM ${sql.identifier(component.mainTable)} ${instance}
    JOIN ${sql.identifier(component.companionTable)} ${text}
    ON ${text}.${sql.identifier("_parent")} = ${instance}.${sql.identifier("id")}
    WHERE ${instance}.${sql.identifier(STORAGE_FORMAT.columns.parentId)} = ${mainIdColumn}
    AND ${instance}.${sql.identifier(STORAGE_FORMAT.columns.parentTable)} = ${parentTableName}
    AND ${instance}.${sql.identifier(STORAGE_FORMAT.columns.parentField)} = ${component.field}
    AND ${text}.${sql.identifier("_locale")} = ${locale}`;
}

/**
 * One row of the union of a language's stamps ({@link latestStampSql}): the column each row set
 * gives its latest stamp under, and the alias that union is read by.
 */
const STAMP = sql.identifier("stamp");
const STAMPS = sql.identifier("nx_stamps");

/**
 * The row set of the document's translation rows in `language` of one placed component, as one
 * row of {@link latestStampSql}: its latest `_updated_at`, or NULL where it has none. What
 * `readComponentLanguages` reports as `updatedAt`. Asked only of a component whose translation
 * table carries the column (`stamped`).
 */
function componentStampSql(args: {
  component: PlacedComponentTranslations;
  mainIdColumn: unknown;
  parentTableName: string;
  language: SQL;
}): SQL {
  return sql`SELECT MAX(${COMPONENT_TEXT}.${sql.identifier(COMPANION_UPDATED_AT_COLUMN)}) AS ${STAMP} ${componentRowsSql(
    {
      component: args.component,
      mainIdColumn: args.mainIdColumn,
      parentTableName: args.parentTableName,
      locale: args.language,
    }
  )}`;
}

/**
 * The row set of the document's own translation rows in `language`, as one row of
 * {@link latestStampSql}: their latest `_updated_at`, or NULL where there is no row or no stamp.
 * What `readEntityStamps` reads. Its content is not asked, as that read does not ask it.
 */
function entityStampSql(
  table: CompanionTableRef,
  mainIdColumn: unknown,
  language: SQL
): SQL {
  const own = sql.identifier("nx_stale_own");
  return sql`SELECT MAX(${own}.${sql.identifier(COMPANION_UPDATED_AT_COLUMN)}) AS ${STAMP} FROM ${table} ${own}
    WHERE ${own}.${sql.identifier("_parent")} = ${mainIdColumn}
    AND ${own}.${sql.identifier("_locale")} = ${language}`;
}

/**
 * The latest of the stamps of `rowSets`, any of which may be NULL: {@link laterStamp} in SQL.
 * Each row set gives one row (`entityStampSql`, `componentStampSql`), and one aggregate `MAX`
 * takes the latest over their union.
 *
 * 🔴 Never `GREATEST` or a scalar `MAX(a, b)`: their NULL rules differ by dialect (PostgreSQL's
 * `GREATEST` skips a NULL; MySQL's `GREATEST` and SQLite's scalar `MAX` return NULL), and a NULL
 * here is a language with no stamp in one row set, which must leave the others'. The aggregate
 * `MAX` skips a NULL on every dialect, and is NULL only where every row set's is: a language with
 * no stamp anywhere.
 *
 * 🔴 Each row set is written once. Folded two at a time, a `CASE` repeats each of its arguments,
 * and the statement grew fourfold per stamped component: at six it held more bind parameters
 * than SQLite takes. Each row set refers to the outer row (`mainIdColumn`), which every dialect
 * accepts from a derived table inside a scalar subquery.
 */
function latestStampSql(rowSets: SQL[]): SQL {
  return sql`(SELECT MAX(${STAMPS}.${STAMP}) FROM (${sql.join(
    rowSets,
    sql` UNION ALL `
  )}) ${STAMPS})`;
}

/**
 * {@link componentLanguageStale} in SQL: whether the language is stale once its top-level
 * components' stamps are weighed beside its own row's. Each language's stamp is the latest of its
 * own row's and its stamped components' rows' ({@link latestStampSql}); the source's, strictly
 * after the target's, is stale, and either one missing is unknown, never stale. Where provenance
 * is recorded, the language's records decide (`languageOutOfDateSql`), the source being the one
 * they claim (`stampSourceOf`).
 *
 * The language's own row is NOT read for its values here, as `componentLanguageStale` reads no
 * row: the records are judged against a row with none (`nx_stale_no_row`, a join that matches
 * nothing, so each of its columns is NULL), so a field without a record does not leave the
 * language to the stamps. Where the row has such a field, the entity's own arm
 * (`buildStaleCondition`, ORed beside this) judges it, as `readStaleLocales` does beside
 * `componentLanguageStale` in the overview.
 *
 * An entity with no translation table of its own (`table` absent) is read from its components
 * alone, as the overview reads it (`populateComponentOnlyTranslationStatus`): its languages'
 * stamps are their components', and no field of its own is asked of a row. With none of its
 * components stamped either, there is no stamp to compare, and only its records can say that the
 * language is stale.
 *
 * Inside an EXISTS so the answer is true or false, never UNKNOWN: a missing stamp makes the
 * comparison UNKNOWN, which a `NOT` around the filter would otherwise keep UNKNOWN too.
 */
function componentStaleCondition(args: {
  /** The entity's own translation table; absent for an entity with none. */
  table?: CompanionTableRef;
  mainIdColumn: unknown;
  parentTableName: string;
  components: readonly PlacedComponentTranslations[];
  locale: string;
  defaultLocale: string;
  provenance?: ProvenanceScope;
}): SQL {
  const { table, mainIdColumn, parentTableName, locale } = args;
  const stamped = args.components.filter(
    component => component.stamped === true
  );
  const stampIn = (language: SQL): SQL =>
    latestStampSql([
      ...(table === undefined
        ? []
        : [entityStampSql(table, mainIdColumn, language)]),
      ...stamped.map(component =>
        componentStampSql({
          component,
          mainIdColumn,
          parentTableName,
          language,
        })
      ),
    ]);
  const entryId = sql`${mainIdColumn}`;
  const target = sql`${locale}`;
  const source = stampSourceOf({
    provenance: args.provenance,
    entryId,
    locale: target,
    defaultLocale: args.defaultLocale,
  });
  const noRow = sql.identifier("nx_stale_no_row");
  // With no row set to read a stamp from, there is none to compare: never stale by stamp.
  const comparable = table !== undefined || stamped.length > 0;
  return sql`EXISTS (
    SELECT 1 FROM (SELECT 1 AS ${sql.identifier("nx_one")}) ${sql.identifier("nx_stale_anchor")}
    ${table === undefined ? sql`` : sql`LEFT JOIN ${table} ${noRow} ON 1=0`}
    WHERE ${languageStale({
      byStamp: comparable
        ? sql`${stampIn(source)} > ${stampIn(target)}`
        : sql`1=0`,
      entryId,
      locale: target,
      row: table === undefined ? undefined : sql`${noRow}`,
      provenance: args.provenance,
    })}
  )`;
}

/**
 * "This locale has content, and the source locale was written after it was."
 *
 * A correlated comparison between two rows of the SAME companion — the target locale's against the
 * default locale's — so the table is joined to itself and BOTH references must be aliased. The
 * other arms of the filter above get away with the bare table name because they mention it once;
 * a second unaliased reference inside a nested subquery would shadow the first, and every row
 * would then be compared against itself, which is never greater and so reports nothing stale ever.
 *
 * 🔴 NULL is handled by SQL's three-valued logic and by nothing else here, which is worth stating
 * because the obvious `IS NOT NULL` guards are ABSENT on purpose. `NULL > 2000` and `2000 > NULL`
 * both evaluate to UNKNOWN, `WHERE` keeps only TRUE, so either missing timestamp yields no inner
 * row and the document is not stale. Explicit guards were written first and then removed: they
 * could be deleted with every test still green, which makes them untested code that reads as
 * load-bearing — the next person to touch this would take them for the protection and leave the
 * comparison unexamined.
 *
 * The two NULL cases and what they mean:
 *
 *  - the target has no `_updated_at` — it was written before the column existed. UNKNOWN.
 *  - the source has no `_updated_at`, or no companion row at all — UNKNOWN.
 *
 * UNKNOWN is reported as "not stale", which under-reports, and that is the direction to fail in:
 * over-reporting would put "needs review" on translations nobody has touched, and a warning that
 * fires on everything is one people switch off. The design records the same choice as folding
 * unknown into `translated` rather than giving it a state of its own.
 *
 * That reliance is load-bearing enough to be pinned rather than assumed: writing the comparison as
 * `COALESCE(src, 0) > COALESCE(tgt, 0)` — the natural "defensive" spelling — reports every
 * unstamped target as stale, and the unstamped-TARGET test below fails on exactly that.
 *
 * `>` and not `>=`: a source and target written in the same instant are a translation saved
 * alongside its source, not a stale one. It also matters physically — SQLite stores whole epoch
 * seconds, so writes inside one second are stored identically, and `>=` would report every
 * same-second pair as stale.
 */
function buildStaleCondition(args: {
  table: CompanionTableRef;
  mainIdColumn: unknown;
  locale: string;
  defaultLocale: string;
  /**
   * The content the target row must hold. Absent, none is asked of it, as `readStaleLocales`
   * asks none: the caller then asks the language's content itself.
   */
  nonBlankOn?: (ref: CompanionTableRef) => SQL;
  provenance?: ProvenanceScope;
}): SQL {
  const { table, mainIdColumn, locale, defaultLocale, nonBlankOn } = args;
  // Prefixed, because an alias shares a namespace with the caller's own tables and a bare `src`
  // or `target` could collide with a real collection table in the enclosing query.
  const tgt = sql.identifier("nx_stale_target");
  const src = sql.identifier("nx_stale_source");
  const parent = sql.identifier("_parent");
  const localeCol = sql.identifier("_locale");

  return sql`EXISTS (
    SELECT 1 FROM ${table} ${tgt}
    WHERE ${tgt}.${parent} = ${mainIdColumn}
    AND ${tgt}.${localeCol} = ${locale}
    ${nonBlankOn === undefined ? sql`` : sql`AND (${nonBlankOn(tgt)})`}
    AND ${languageStale({
      byStamp: sql`EXISTS (
        SELECT 1 FROM ${table} ${src}
        WHERE ${src}.${parent} = ${mainIdColumn}
        AND ${src}.${localeCol} = ${stampSourceOf({
          provenance: args.provenance,
          entryId: sql`${tgt}.${parent}`,
          locale: sql`${locale}`,
          defaultLocale,
        })}
        AND ${sourceMovedAfterTarget(src, tgt)}
      )`,
      entryId: sql`${tgt}.${parent}`,
      locale: sql`${locale}`,
      row: sql`${tgt}`,
      provenance: args.provenance,
    })}
  )`;
}

/**
 * Whether a document's language is stale: by its recorded values where provenance is recorded
 * (`languageOutOfDateSql`), else by `byStamp` alone. ONE composition, used by the filter arm
 * and by {@link readStaleLocales}, so the worklist and the overview cannot disagree.
 */
function languageStale(args: {
  byStamp: SQL;
  entryId: SQL;
  locale: SQL;
  /**
   * The language's own translation row, whose values say which fields it holds. Absent for an
   * entity with no translation table of its own, which has no field to ask of a row.
   */
  row?: SQL;
  provenance: ProvenanceScope | undefined;
}): SQL {
  return args.provenance
    ? languageOutOfDateSql({
        scope: args.provenance,
        entryId: args.entryId,
        locale: args.locale,
        row: args.row,
        byStamp: args.byStamp,
      })
    : args.byStamp;
}

/**
 * The language a document's language-level stamp is compared with: the source its recorded values
 * claim where provenance is recorded (`stampSourceLocaleSql`), else the default language. ONE
 * answer, for the filter arm and {@link readStaleLocales} alike.
 */
function stampSourceOf(args: {
  provenance: ProvenanceScope | undefined;
  entryId: SQL;
  locale: SQL;
  defaultLocale: string;
}): SQL {
  return args.provenance
    ? stampSourceLocaleSql({
        scope: args.provenance,
        entryId: args.entryId,
        locale: args.locale,
        defaultLocale: args.defaultLocale,
      })
    : sql`${args.defaultLocale}`;
}

/** A table alias as `sql.identifier` produces it — derived, so it cannot drift from that call. */
type TableAlias = ReturnType<typeof sql.identifier>;

/**
 * The rule: the source row was written strictly after the target row.
 *
 * 🔴 ONE spelling, used by the filter arm above and by {@link readStaleLocales}, because the
 * worklist tab and the per-row badge answer the same question about the same document and must
 * not be able to disagree. They ran as two implementations — this predicate in SQL and a JS twin
 * comparing two `Date`s — and the twin's own comment admitted the hazard while keeping it.
 *
 * Both operands are nullable, and SQL's three-valued logic is the whole null policy: `NULL > x`
 * and `x > NULL` are UNKNOWN, which no `WHERE` admits. So a locale with no stamp — one written
 * before the column existed, or seeded from a history that had none — is never reported stale,
 * which is what UNKNOWN has to mean here. Writing that as an explicit `IS NOT NULL` guard would
 * state the same thing twice and let the two drift.
 *
 * STRICT, not `>=`. Equal stamps are a translation saved alongside its source, and on SQLite they
 * are also two writes inside one second, because the column stores whole seconds there.
 */
function sourceMovedAfterTarget(source: TableAlias, target: TableAlias): SQL {
  const stamp = sql.identifier(COMPANION_UPDATED_AT_COLUMN);
  return sql`${source}.${stamp} > ${target}.${stamp}`;
}

/**
 * "Some translatable field has a value in the default language and none in this one."
 *
 * The translation queue's own condition. The public `missing` state is a claim about the
 * LANGUAGE — no non-blank companion row at all — so a document with one of five fields
 * translated never appears under it, and a queue that listed from it alone would hide exactly
 * the partly-translated documents a translator works through most. This asks the question per
 * FIELD instead: a field the default language holds a value of and this one holds none of.
 *
 * Two disjuncts, and both are needed. A language never touched has no companion row, so the
 * per-field comparison finds nothing to compare — that document is still missing work, every
 * field the default language holds a value of, and it is the public `missing` state's answer
 * (`NOT EXISTS (row with non-blank content)`), spelled by the same {@link nonBlankColumnSql}
 * rule so the two cannot disagree about what "holds a value" means. A language partly written
 * has a row with blanks in it, and the second disjunct matches it field by field.
 *
 * A field whose default-language value is blank is NOT missing work — there is nothing to
 * carry over. The first disjunct therefore also asks that the default language hold a value
 * somewhere: a document blank in both languages has no work, and listing it would count it in
 * the total and spend a page's read on a row that holds nothing to offer. In the second, the
 * comparison runs against a correlated row of the default language, so an
 * untouched default field makes its pair UNKNOWN, which no `WHERE` admits: the three-valued
 * logic is the whole null policy, as it is for {@link buildStaleCondition}, and for the same
 * reason — an explicit guard would state what SQL already decides and invite the two to drift.
 *
 * Aliased like {@link buildStaleCondition} — `tgt` and `src`, prefixed so neither can collide
 * with a real table in the enclosing query — because the pair mentions the companion twice and
 * a second unaliased reference would shadow the first and compare every row against itself.
 *
 * INTERNAL, and deliberately not a member of {@link TRANSLATION_FILTER_STATES}: that tuple
 * feeds the public `_translated` filter and the admin's tabs, and a queue state offered beside
 * them would answer a question those filters cannot ask per field. The queue reaches this
 * through its own read option (`translationQueueFilter`), which no caller's filter can carry.
 */
export function buildFieldMissingCondition(args: {
  companionTableName: string;
  mainIdColumn: unknown;
  /** Localized companion columns (snake_case), one pair per column. */
  localizedColumns: string[];
  /**
   * Those of `localizedColumns` that do not store text (`LocalizedFieldRef.nonText`): never
   * compared with an empty string.
   */
  nonTextColumns?: readonly string[];
  defaultLocale: string;
  /** The language the work is missing in. */
  locale: string;
}): SQL {
  const { companionTableName, mainIdColumn, defaultLocale, locale } = args;
  if (locale === defaultLocale) return sql`1=0`;
  // The default language IS the source: nothing can be missing from it, and a predicate
  // matching everything there would list every document on the site as work.
  const t = sql.identifier(companionTableName);
  const tgt = sql.identifier("nx_queue_target");
  const src = sql.identifier("nx_queue_source");
  const parent = sql.identifier("_parent");
  const localeCol = sql.identifier("_locale");
  const nonText = new Set(args.nonTextColumns ?? []);
  const nonBlank = (ref: CompanionTableRef, column: string): SQL =>
    nonBlankColumnSql(ref, column, nonText.has(column));
  // The public `missing` state: the language holds no value anywhere. Reused as a disjunct
  // rather than re-derived, so the queue and the `_translated` filter answer "is anything
  // written here" with one rule.
  const holdsNothing = sql`NOT EXISTS (
    SELECT 1 FROM ${t} ${tgt}
    WHERE ${tgt}.${parent} = ${mainIdColumn}
    AND ${tgt}.${localeCol} = ${locale}
    AND (${sql.join(
      args.localizedColumns.map(c => nonBlank(tgt, c)),
      sql` OR `
    )})
  )`;
  // Something to carry over: the default language holds a value in some field. Without it,
  // a document blank in both languages would hold nothing here and be listed as work.
  const sourceHoldsSomething = sql`EXISTS (
    SELECT 1 FROM ${t} ${src}
    WHERE ${src}.${parent} = ${mainIdColumn}
    AND ${src}.${localeCol} = ${defaultLocale}
    AND (${sql.join(
      args.localizedColumns.map(c => nonBlank(src, c)),
      sql` OR `
    )})
  )`;
  // Partly written: some field with a default-language value is blank here. Pairs where the
  // default language holds nothing compare against no row and match nothing.
  const pairs = args.localizedColumns.map(
    c => sql`(${nonBlank(src, c)} AND NOT ${nonBlank(tgt, c)})`
  );
  const partlyMissing = sql`EXISTS (
    SELECT 1 FROM ${t} ${tgt}
    WHERE ${tgt}.${parent} = ${mainIdColumn}
    AND ${tgt}.${localeCol} = ${locale}
    AND EXISTS (
      SELECT 1 FROM ${t} ${src}
      WHERE ${src}.${parent} = ${mainIdColumn}
      AND ${src}.${localeCol} = ${defaultLocale}
      AND (${pairs.length === 0 ? sql`1=0` : sql.join(pairs, sql` OR `)})
    )
  )`;
  return sql`((${holdsNothing} AND ${sourceHoldsSomething}) OR ${partlyMissing})`;
}

/**
 * The key a read attaches the per-language translation overview under
 * (`?translation-status=1`), unless the caller names another.
 */
export const TRANSLATION_OVERVIEW_KEY = "_translations";

/** Per-locale translation state for one entry (i18n M7 — translation-status overview). */
export interface LocaleTranslationMeta {
  /**
   * Whether this locale has meaningful content — a companion row with at least one non-blank
   * localized field, or a non-blank text in one of the document's top-level components' own
   * translation rows. Mirrors the read-time "blank = untranslated, falls back" rule (spec §8), so a
   * present-but-all-blank row reads as untranslated. The default locale is always `true` (it is the
   * fallback source and the entry itself exists in it).
   */
  translated: boolean;
  /**
   * The locale's draft/published state, from the companion `_status` column. Present only when the
   * collection has per-locale status (i18n M6) and a companion row exists for the locale.
   */
  status?: string;
  /**
   * Whether this language holds a saved change that has not been published.
   *
   * Separate from `status` deliberately: `status` says what the language is,
   * this says whether something is waiting. An overview that reported only the
   * status would show a document as fully published while an author's held work
   * sat inside it, visible only by opening that language — which with several
   * languages means it is not seen at all.
   *
   * Absent rather than `false` when there is nothing pending, matching how the
   * rest of this map omits what does not apply.
   */
  pendingChange?: boolean;
  /**
   * Whether the SOURCE language was written after this one was.
   *
   * 🔴 Separate from `translated` and from `status`, exactly as `pendingChange` is, and for the
   * same reason that field states: these are different facts about one language, and collapsing
   * them loses one. A stale translation is still translated, and still published if it was
   * published — so this is a qualifier the reader appends, never a state that replaces the one
   * the language is in. Reporting a live translation as "needs review" INSTEAD of "published"
   * would understate what the site is actually serving.
   *
   * Absent rather than `false` when nothing is known, matching how the rest of this map omits
   * what does not apply — and here the distinction carries weight, because "not stale" and "no
   * timestamps to compare" are different answers and only one of them is a claim about the
   * content. A row written before `_updated_at` existed is unknown, never up to date.
   *
   * Where the language's values have a recorded origin, it is decided by them instead
   * (`languageOutOfDateSql`): stale exactly when one of its fields is out of date (`fields`),
   * whatever the stamps say.
   */
  stale?: boolean;
  /**
   * Where each of this language's values came from, by field name, and whether its source changed
   * since (`outOfDate`). Absent where nothing is recorded for the language: values written before
   * origins were recorded, or a site whose table is not there yet.
   *
   * @experimental Until per-field provenance is complete.
   */
  fields?: Record<string, FieldProvenance>;
}

export interface TranslationStatusArgs {
  db: SelectableDb;
  companionTable: unknown;
  localizedFields: LocalizedFieldRef[];
  rows: Record<string, unknown>[];
  /** Every configured locale code to report on. */
  locales: string[];
  /** The default locale — always reported as translated (the fallback source). */
  defaultLocale: string;
  /** Whether the companion carries a per-locale `_status` column (i18n M6). */
  hasStatus: boolean;
  /**
   * What is needed to read `_updated_at`: the physical companion name and its dialect.
   * The column is deliberately not declared on the companion's runtime table — see
   * {@link readCompanionStamps} — so it is read through its own narrow handle instead.
   *
   * ONE optional object rather than two optional fields, because neither is usable without the
   * other and a caller that supplied only one would silently report every locale as UNKNOWN.
   * Omitting it entirely is legitimate and means exactly that: this caller cannot ask, so nothing
   * is known — never that everything is current.
   */
  staleness?: { companionTableName: string; dialect: SupportedDialect };
  /**
   * The collection or Single the rows are of, where its values' provenance is recorded (the table
   * is there): each language is then judged by its recorded values where it has any
   * (`languageOutOfDateSql`), and each one's fields are reported. Omitted, every language is
   * judged by its stamp alone.
   */
  provenance?: ProvenanceScope & { dialect: SupportedDialect };
  idKey?: string;
  /** See `readiness` on {@link PopulateCompanionArgs}. */
  readiness: CompanionReadiness | undefined;
  /** Row key to write the per-locale map under (default `_translations`). */
  outKey?: string;
  /**
   * Which languages hold a pending change, keyed by document id.
   *
   * Supplied by the caller rather than read here: this module owns the
   * companion join and holds no versions handle, and the lookup is one batched
   * query the caller already has an adapter for. Absent means report none,
   * which is the right answer for a collection with no draft lifecycle.
   */
  pendingChangeLocales?: Map<string, Set<string | null>>;
  /**
   * Per-locale status filter (i18n M6). When set (e.g. `"published"`), a companion row whose
   * `_status` differs is treated as absent, so a published read's overview never reports a
   * draft-only translation as present. Undefined = report every row (admin / no per-locale status).
   */
  statusValues?: readonly string[];
  /**
   * The documents a due release reveals to this read (`PopulateCompanionArgs.revealed`): public
   * in every language before the release's own rows are written, as the read already admits
   * them, so each of their languages is reported as the release will publish it.
   */
  revealed?: ReadonlySet<unknown>;
  /**
   * Each document's languages' text in its top-level components, by
   * {@link documentLanguageKey} (`readComponentLanguages`): a language whose only text is there
   * is translated, and is judged stale with the components' stamps beside its own row's. Absent
   * for an entity with no such component, whose languages are judged by their own rows alone.
   */
  componentLanguages?: ReadonlyMap<string, ComponentLanguage>;
}

/** One document's language in its top-level components (`readComponentLanguages`). */
export interface ComponentLanguage {
  /** Whether a component instance holds a non-blank translated value in the language. */
  content: boolean;
  /**
   * The latest `_updated_at` of the language's rows in the components' translation tables, in
   * epoch milliseconds; absent where no row has one or the stamps were not read.
   */
  updatedAt?: number;
}

/** A stamp as Drizzle reads it back, in epoch milliseconds, or undefined for none. */
function stampMillis(value: unknown): number | undefined {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? undefined : ms;
  }
  return undefined;
}

/** The later of two stamps, either of which may be unknown. */
function laterStamp(
  a: number | undefined,
  b: number | undefined
): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

/**
 * A component placed at an entity's top level whose text some language keeps its own of: its
 * instances are rows of `mainTable` (`_parent_id` / `_parent_table` / `_parent_field` naming the
 * document and the field), and each language's text of an instance a row of `companionTable`,
 * keyed `_parent` = the instance's id.
 */
interface PlacedComponentTranslations {
  /** The component's own table, whose rows are the documents' instances. */
  mainTable: string;
  /** The component's translation table, read only where it is there. */
  companionTable: string;
  /** The entity's field the component is placed on (`_parent_field`). */
  field: string;
  /** The translation table's localized columns (snake_case). */
  columns: string[];
  /** Those of `columns` that do not store text (`LocalizedFieldRef.nonText`). */
  nonTextColumns: string[];
  /**
   * Whether the translation table physically carries `_updated_at` (`resolveCompanionColumn`),
   * as `readComponentLanguages` asks before reading its stamps: resolved only where the list's
   * `stale` filter is asked. Absent reads as not, and the component's rows then weigh nothing in
   * a language's stamp.
   */
  stamped?: boolean;
}

/**
 * The components placed at the top level of an entity with `fields` whose text a language keeps
 * its own of, and whose translation table is there. One resolution for the overview
 * (`readComponentLanguages`) and the list's language filter
 * (`buildTranslationStatusCondition`'s `components`), so the two read a language's component
 * text from the same tables. Empty for an entity with no such component.
 */
export async function placedComponentTranslations(
  adapter: DrizzleAdapter,
  fields: readonly unknown[]
): Promise<PlacedComponentTranslations[]> {
  const out: PlacedComponentTranslations[] = [];
  const shapes = await componentFieldShapesOf(fields);
  if (shapes.size === 0) return out;
  // The shapes are read through a group with no name (`componentFieldShapesOf`), so the
  // definitions are looked up through it too: the placement it holds is stored where the group
  // sits, and is named in the flattened fields, never in the top-level ones.
  const addressable = addressableFields(fields);
  for (const field of shapes.keys()) {
    const def = addressable.find(
      (each): each is StructuredField & AddressableField =>
        typeof each === "object" &&
        each !== null &&
        (each as { name?: unknown }).name === field
    );
    if (def === undefined) continue;
    const { single, many } = extractFieldGroupReferences(def);
    const slugs = many ?? (single === undefined ? [] : [single]);
    for (const slug of slugs) {
      const meta = await getService(
        "fieldGroupRegistryService"
      ).getComponentBySlug(slug);
      if (meta === null) continue;
      const companion = buildCompanionSchema({
        slug: meta.slug,
        tableName: meta.tableName,
        fields: meta.fields as Parameters<
          typeof buildCompanionSchema
        >[0]["fields"],
        dialect: adapter.dialect,
        status: false,
      });
      if (companion === null) continue;
      const name = companion.companionTableName;
      const ready =
        cachedCompanionReadiness(adapter, name) === "ready" ||
        (await isCompanionReady(adapter, name));
      if (!ready) continue;
      out.push({
        mainTable: meta.tableName,
        companionTable: name,
        field,
        columns: companion.localizedFields.map(ref => ref.column),
        nonTextColumns: companion.localizedFields
          .filter(ref => ref.nonText === true)
          .map(ref => ref.column),
      });
    }
  }
  return out;
}

/**
 * Each page document's languages' text in its top-level components — a component placed at the
 * document's top level keeps its instances as rows of their own tables, and each language's text
 * of an instance on that component's translation table, keyed `_parent` = the instance's id —
 * by {@link documentLanguageKey}. Batched over the page: per placed component, one read of the
 * instances of every document (`_parent_id IN ids`), one of their translation rows, and, with
 * `stamps`, one of those rows' `_updated_at`. A component whose translation table is not there,
 * or whose text no language keeps its own of, is not read; an entity with no such component
 * reads nothing and gets an empty map.
 */
export async function readComponentLanguages(args: {
  adapter: DrizzleAdapter;
  /** The documents' own table, which each instance names. */
  parentTable: string;
  /** The entity's own fields, the component fields among them. */
  fields: readonly unknown[];
  ids: readonly (string | number)[];
  locales: readonly string[];
  /** Whether to read the rows' `_updated_at` too: false where staleness is not reported. */
  stamps: boolean;
  /** The entity's placed components, where the caller has resolved them already. */
  placed?: readonly PlacedComponentTranslations[];
}): Promise<Map<string, ComponentLanguage>> {
  const out = new Map<string, ComponentLanguage>();
  if (args.ids.length === 0 || args.locales.length === 0) return out;
  const placed =
    args.placed ??
    (await placedComponentTranslations(args.adapter, args.fields));
  if (placed.length === 0) return out;
  const parentIds = args.ids.map(String);
  const entryOf = (key: string): ComponentLanguage => {
    let entry = out.get(key);
    if (entry === undefined) {
      entry = { content: false };
      out.set(key, entry);
    }
    return entry;
  };
  for (const { mainTable, companionTable: name, field, columns } of placed) {
    const instances = await args.adapter.select<Record<string, unknown>>(
      mainTable,
      {
        columns: ["id", STORAGE_FORMAT.columns.parentId],
        where: {
          and: [
            {
              column: STORAGE_FORMAT.columns.parentId,
              op: "IN",
              value: parentIds,
            },
            {
              column: STORAGE_FORMAT.columns.parentTable,
              op: "=",
              value: args.parentTable,
            },
            {
              column: STORAGE_FORMAT.columns.parentField,
              op: "=",
              value: field,
            },
          ],
        },
      }
    );
    // Each instance's document, by the instance's id as its translation rows name it.
    const documentOf = new Map<string, string>();
    for (const instance of instances) {
      const id = instance.id;
      const parent = instance[STORAGE_FORMAT.columns.parentId];
      if (typeof id !== "string" && typeof id !== "number") continue;
      if (typeof parent !== "string" && typeof parent !== "number") continue;
      documentOf.set(String(id), String(parent));
    }
    if (documentOf.size === 0) continue;
    const instanceIds = instances
      .map(instance => instance.id)
      .filter(
        (id): id is string | number =>
          typeof id === "string" || typeof id === "number"
      );
    const rows = await args.adapter.select<Record<string, unknown>>(name, {
      columns: ["_parent", "_locale", ...columns],
      where: {
        and: [
          { column: "_parent", op: "IN", value: instanceIds },
          { column: "_locale", op: "IN", value: [...args.locales] },
        ],
      },
    });
    for (const row of rows) {
      const document = documentOf.get(String(row._parent));
      if (document === undefined) continue;
      const entry = entryOf(documentLanguageKey(document, String(row._locale)));
      if (columns.some(column => !isBlank(row[column]))) {
        entry.content = true;
      }
    }
    // The stamps through their own narrow handle, as the entity's are, and only where the
    // translation table physically carries the column: one that predates it has none to give,
    // and its languages are then judged by the entity's own rows alone.
    if (
      !args.stamps ||
      !(await resolveCompanionColumn(
        args.adapter,
        name,
        COMPANION_UPDATED_AT_COLUMN
      ))
    ) {
      continue;
    }
    const stamp = buildCompanionStampTable(name, args.adapter.dialect);
    const db = args.adapter.getDrizzle() as SelectableDb;
    const stamped = await db
      .select({
        _parent: stamp.parent,
        _locale: stamp.locale,
        updatedAt: stamp.updatedAt,
      })
      .from(stamp.table)
      .where(
        and(
          inArray(stamp.parent as never, instanceIds.map(String)),
          inArray(stamp.locale as never, [...args.locales])
        )
      );
    for (const row of stamped) {
      const document = documentOf.get(String(row._parent));
      if (document === undefined) continue;
      const entry = entryOf(documentLanguageKey(document, String(row._locale)));
      entry.updatedAt = laterStamp(entry.updatedAt, stampMillis(row.updatedAt));
    }
  }
  return out;
}

/**
 * Each page document's own translation rows' `_updated_at`, by {@link documentLanguageKey}, in
 * epoch milliseconds: read only where a document has component text to weigh them against.
 * Empty where the column is not there, as {@link readStaleLocales} reports nothing then.
 */
async function readEntityStamps(
  db: SelectableDb,
  companionTableName: string,
  dialect: SupportedDialect,
  ids: (string | number)[],
  locales: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const stamp = buildCompanionStampTable(companionTableName, dialect);
  let rows: Record<string, unknown>[];
  try {
    rows = await db
      .select({
        _parent: stamp.parent,
        _locale: stamp.locale,
        updatedAt: stamp.updatedAt,
      })
      .from(stamp.table)
      .where(
        and(
          inArray(stamp.parent as never, ids),
          inArray(stamp.locale as never, locales)
        )
      );
  } catch (error) {
    if (isMissingNamedColumnError(error, COMPANION_UPDATED_AT_COLUMN))
      return out;
    throw error;
  }
  for (const row of rows) {
    const ms = stampMillis(row.updatedAt);
    if (ms === undefined) continue;
    out.set(documentLanguageKey(String(row._parent), String(row._locale)), ms);
  }
  return out;
}

/**
 * Whether a document's language is stale once its top-level components' text is weighed beside
 * its own row: {@link readStaleLocales}' rule, with each language's stamp the latest of its own
 * row's and its component rows'. Where its values' provenance is recorded, those decide
 * (`languageOutOfDateSql`): stale when one of them is out of date, and by the stamps only where
 * none is recorded or one's source cannot be told; the stamps are compared with the source the
 * records claim (the greatest, as `stampSourceLocaleSql` takes it), else the default language.
 * Strict, and unknown (never stale) where either stamp is missing.
 */
function componentLanguageStale(args: {
  entryId: string;
  code: string;
  defaultLocale: string;
  provenance: boolean;
  fields: Record<string, FieldProvenance> | undefined;
  entityStamps: ReadonlyMap<string, number>;
  components: ReadonlyMap<string, ComponentLanguage>;
}): boolean {
  const records = Object.values(args.fields ?? {}).flatMap(field => [
    field,
    ...Object.values(field.texts ?? {}),
  ]);
  if (
    args.provenance &&
    Object.values(args.fields ?? {}).some(field => field.outOfDate === true)
  ) {
    return true;
  }
  const claimed = args.provenance
    ? records
        .map(record => record.sourceLocale)
        .filter((locale): locale is string => typeof locale === "string")
        .sort()
        .pop()
    : undefined;
  const source = claimed ?? args.defaultLocale;
  const stampOf = (locale: string): number | undefined => {
    const key = documentLanguageKey(args.entryId, locale);
    return laterStamp(
      args.entityStamps.get(key),
      args.components.get(key)?.updatedAt
    );
  };
  const target = stampOf(args.code);
  const from = stampOf(source);
  const byStamp = target !== undefined && from !== undefined && from > target;
  if (!byStamp) return false;
  if (!args.provenance || records.length === 0) return true;
  // A record whose source cannot be compared leaves the language to its stamp.
  return records.some(
    record => record.origin !== "original" && record.outOfDate === undefined
  );
}

/**
 * Mark the languages of one document that hold a saved, unpublished change.
 *
 * Carried separately from `status` on purpose: `status` answers what a language
 * IS, this answers whether something is waiting. Keeping them apart means a new
 * lifecycle state later does not have to be crossed with "has pending work".
 *
 * A pending change stored under no locale belongs to the default language: that
 * is the language a document is edited in when localization is configured but
 * the document itself is not localized. Under per-language storage it is the
 * document's shared draft instead, which no language owns and every language
 * is told of on its own (`_sharedChangesPending`), so it marks none.
 */
function markPendingChanges(
  meta: Record<string, LocaleTranslationMeta>,
  locales: string[],
  defaultLocale: string,
  pending: Set<string | null> | undefined
): void {
  if (!pending) return;
  for (const code of locales) {
    const entry = meta[code];
    if (!entry) continue;
    if (
      pending.has(code) ||
      (code === defaultLocale && pending.has(null) && !draftsKeptByPart())
    ) {
      entry.pendingChange = true;
    }
  }
}

/**
 * Translation-status overview (i18n M7): for each result row, set a per-locale map describing
 * which languages are translated and, when the collection has drafts, each language's status.
 * One batched query over the whole page (same cost profile as the other companion populates);
 * mutates `rows` in place. A companion that is not there yet (dev-before-migrate) is not queried,
 * so every row reports no translations rather than the read failing.
 *
 * Output shape (under `outKey`, default `_translations`):
 * `{ en: { translated: true, status: "published" }, de: { translated: false } }`
 */
/**
 * Per-locale `_updated_at` for a page of documents, or nothing when the companion cannot answer.
 *
 * 🔴 Read through its OWN narrow Drizzle handle rather than through the companion's main runtime
 * table, and that is an upgrade-path decision. The main table is registered for every localized
 * entity, including Schema Builder collections held in the registry — and the reconcile that adds
 * this column runs only over entities declared in configuration. Declaring the column there would
 * make the ordinary localized read's bare `select()` name a column those tables do not have, and
 * every localized read on them would fail after an upgrade. A staleness badge is not worth that.
 *
 * So the column is named in ONE place that is allowed to fail, and a companion that has not been
 * reconciled yields no stamps at all — which the caller reports as UNKNOWN, never as up to date.
 * That is the answer the whole feature already gives for a NULL.
 *
 * The catch is narrow on purpose: it swallows the case where the column is absent and rethrows
 * anything else, so a permission fault or a dropped connection still surfaces instead of being
 * reported as "this site has no staleness information".
 */
async function readStaleLocales(
  db: SelectableDb,
  companionTableName: string,
  dialect: SupportedDialect,
  ids: (string | number)[],
  locales: string[],
  defaultLocale: string,
  provenance?: ProvenanceScope
): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0 || locales.length === 0) return out;

  const stamp = buildCompanionStampTable(companionTableName, dialect);
  // The outer row, addressed by the table's own name: `.from()` emits it unaliased, so the
  // correlated subquery can reach it without the projection having to carry it.
  const target = sql.identifier(companionTableName);
  const source = sql.identifier("nx_stale_source");
  const parent = sql.identifier("_parent");
  const localeCol = sql.identifier("_locale");

  let rows: Record<string, unknown>[];
  try {
    rows = await db
      .select({ _parent: stamp.parent, _locale: stamp.locale })
      .from(stamp.table)
      .where(
        and(
          inArray(stamp.parent as never, ids),
          inArray(stamp.locale as never, locales),
          languageStale({
            byStamp: sql`EXISTS (
              SELECT 1 FROM ${target} ${source}
              WHERE ${source}.${parent} = ${target}.${parent}
              AND ${source}.${localeCol} = ${stampSourceOf({
                provenance,
                entryId: sql`${target}.${parent}`,
                locale: sql`${target}.${localeCol}`,
                defaultLocale,
              })}
              AND ${sourceMovedAfterTarget(source, target)}
            )`,
            entryId: sql`${target}.${parent}`,
            locale: sql`${target}.${localeCol}`,
            row: sql`${target}`,
            provenance,
          })
        )
      );
  } catch (error) {
    // A companion provisioned before the column exists. Reported as "nothing is KNOWN to be
    // stale", never as "nothing is stale" — the caller renders an absent entry as unknown.
    if (isMissingNamedColumnError(error, COMPANION_UPDATED_AT_COLUMN))
      return out;
    throw error;
  }

  for (const row of rows) {
    out.add(`${String(row._parent)}::${String(row._locale)}`);
  }
  return out;
}

/**
 * The language one document's language is behind by its language-level stamp, or `null` where it
 * is not: the stamp comparison {@link readStaleLocales} makes where no record can judge a value,
 * against the same source (`stampSourceOf`), for one language of one document.
 *
 * Read through `db`, a write's own transaction, before the write moves the stamp. A write that
 * stamps its language names the column itself, so it is not probed for here.
 */
export async function stampBehindOf(
  db: unknown,
  args: {
    companionTableName: string;
    dialect: SupportedDialect;
    entryId: string;
    locale: string;
    defaultLocale: string;
    /** The document's collection or Single, whose records may claim another source. */
    scope: Pick<ProvenanceScope, "scopeKind" | "scopeSlug">;
  }
): Promise<string | null> {
  const stamp = buildCompanionStampTable(args.companionTableName, args.dialect);
  const target = sql.identifier(args.companionTableName);
  const source = sql.identifier("nx_stale_source");
  const parent = sql.identifier("_parent");
  const localeCol = sql.identifier("_locale");
  const sourceLocale = stampSourceOf({
    // Only the document is read of it: which source its records claim.
    provenance: { ...args.scope, fields: [], nonTextFields: [] },
    entryId: sql`${target}.${parent}`,
    locale: sql`${target}.${localeCol}`,
    defaultLocale: args.defaultLocale,
  });
  const rows = await (db as SelectableDb)
    .select({ sourceLocale })
    .from(stamp.table)
    .where(
      and(
        eq(stamp.parent as never, args.entryId),
        eq(stamp.locale as never, args.locale),
        sql`EXISTS (
          SELECT 1 FROM ${target} ${source}
          WHERE ${source}.${parent} = ${target}.${parent}
          AND ${source}.${localeCol} = ${sourceLocale}
          AND ${sourceMovedAfterTarget(source, target)}
        )`
      )
    );
  const found = rows[0]?.sourceLocale;
  return typeof found === "string" ? found : null;
}

export async function populateTranslationStatus(
  args: TranslationStatusArgs
): Promise<void> {
  const {
    db,
    companionTable,
    localizedFields,
    rows,
    locales,
    defaultLocale,
    hasStatus,
  } = args;
  const idKey = args.idKey ?? "id";
  const outKey = args.outKey ?? TRANSLATION_OVERVIEW_KEY;
  if (args.readiness !== "ready") return;
  if (rows.length === 0 || locales.length === 0) return;

  const ids = rows
    .map(r => r[idKey])
    .filter((id): id is string | number => id !== null && id !== undefined);
  if (ids.length === 0) return;

  const table = companionTable as CompanionTable;
  const companionRows: Record<string, unknown>[] = await db
    .select()
    .from(companionTable)
    .where(
      and(
        inArray(table._parent as never, ids),
        inArray(table._locale as never, locales)
      )
    );

  const byParent = new Map<unknown, Record<string, Record<string, unknown>>>();
  for (const cr of companionRows) {
    let perLocale = byParent.get(cr._parent);
    if (!perLocale) {
      perLocale = {};
      byParent.set(cr._parent, perLocale);
    }
    perLocale[String(cr._locale)] = cr;
  }

  // One extra query for the whole page rather than one per row, and skipped entirely when the
  // caller supplies no reader.
  const staleKeys = args.staleness
    ? await readStaleLocales(
        db,
        args.staleness.companionTableName,
        args.staleness.dialect,
        ids,
        locales,
        defaultLocale,
        args.provenance
      )
    : new Set<string>();
  // Each language's fields' provenance, for the page in one read.
  const fieldProvenance = args.provenance
    ? await fieldProvenanceOf(
        db,
        args.provenance.dialect,
        args.provenance,
        ids.map(String)
      )
    : undefined;
  // The documents' own rows' stamps, to weigh beside their components': read only where a
  // component holds a row of the page in some language and staleness is reported at all.
  const components = args.componentLanguages;
  const entityStamps =
    args.staleness && components !== undefined && components.size > 0
      ? await readEntityStamps(
          db,
          args.staleness.companionTableName,
          args.staleness.dialect,
          ids,
          locales
        )
      : new Map<string, number>();

  writeTranslationOverview({
    rows,
    idKey,
    outKey,
    locales,
    defaultLocale,
    localizedFields,
    hasStatus,
    statusValues: args.statusValues,
    revealed: args.revealed,
    pendingChangeLocales: args.pendingChangeLocales,
    byParent,
    staleKeys,
    fieldProvenance,
    components,
    entityStamps,
    staleReported: args.staleness !== undefined,
    provenance: args.provenance !== undefined,
  });
}

/**
 * The translation-status overview of a page of documents of an entity with no translation table of
 * its own, whose only translatable text is in its top-level components (`placedComponentTranslations`):
 * each language's entry built by the one builder the companion path uses (`buildLocaleMeta`), from
 * the components' rows alone — translated where a component holds the language's text, stale by
 * the components' stamps (`componentLanguageStale`, with no stamps of the document's own), with its
 * fields' provenance and pending changes read as for an entity with a translation table, and no
 * per-language status, as there is no row to carry one. Batched over the page. Nothing for an
 * entity with no such component, as before.
 */
export async function populateComponentOnlyTranslationStatus(args: {
  adapter: DrizzleAdapter;
  /** The documents' own table, which each component instance names. */
  parentTable: string;
  /** The entity's own fields, the component fields among them. */
  fields: readonly unknown[];
  rows: Record<string, unknown>[];
  /** Every configured locale code to report on. */
  locales: string[];
  /** The default locale — always reported as translated. */
  defaultLocale: string;
  /** Whether staleness is reported: false on a read told nothing of work in progress. */
  staleness: boolean;
  /** See {@link TranslationStatusArgs.provenance}. */
  provenance?: ProvenanceScope & { dialect: SupportedDialect };
  /** See {@link TranslationStatusArgs.pendingChangeLocales}. */
  pendingChangeLocales?: Map<string, Set<string | null>>;
  /** See {@link TranslationStatusArgs.revealed}. */
  revealed?: ReadonlySet<unknown>;
  idKey?: string;
  outKey?: string;
}): Promise<void> {
  const idKey = args.idKey ?? "id";
  if (args.rows.length === 0 || args.locales.length === 0) return;
  const ids = args.rows
    .map(row => row[idKey])
    .filter(
      (id): id is string | number =>
        typeof id === "string" || typeof id === "number"
    );
  if (ids.length === 0) return;
  const placed = await placedComponentTranslations(args.adapter, args.fields);
  if (placed.length === 0) return;
  const components = await readComponentLanguages({
    adapter: args.adapter,
    parentTable: args.parentTable,
    fields: args.fields,
    ids,
    locales: args.locales,
    stamps: args.staleness,
    placed,
  });
  const db = args.adapter.getDrizzle() as SelectableDb;
  const fieldProvenance = args.provenance
    ? await fieldProvenanceOf(
        db,
        args.provenance.dialect,
        args.provenance,
        ids.map(String)
      )
    : undefined;
  writeTranslationOverview({
    rows: args.rows,
    idKey,
    outKey: args.outKey ?? TRANSLATION_OVERVIEW_KEY,
    locales: args.locales,
    defaultLocale: args.defaultLocale,
    localizedFields: [],
    hasStatus: false,
    statusValues: undefined,
    revealed: args.revealed,
    pendingChangeLocales: args.pendingChangeLocales,
    byParent: new Map(),
    staleKeys: new Set(),
    fieldProvenance,
    components,
    entityStamps: new Map(),
    staleReported: args.staleness,
    provenance: args.provenance !== undefined,
  });
}

/**
 * Each row's overview, from what was read for the whole page: one loop for the companion path
 * and the component-only one, so the two cannot report a language differently.
 */
function writeTranslationOverview(args: {
  rows: Record<string, unknown>[];
  idKey: string;
  outKey: string;
  locales: string[];
  defaultLocale: string;
  localizedFields: LocalizedFieldRef[];
  hasStatus: boolean;
  statusValues: readonly string[] | undefined;
  revealed: ReadonlySet<unknown> | undefined;
  pendingChangeLocales: Map<string, Set<string | null>> | undefined;
  /** Each document's own translation rows, by language; empty for an entity with none. */
  byParent: ReadonlyMap<unknown, Record<string, Record<string, unknown>>>;
  /** The `<id>::<locale>` keys the database reported stale (`readStaleLocales`). */
  staleKeys: ReadonlySet<string>;
  fieldProvenance:
    | ReadonlyMap<string, Record<string, FieldProvenance>>
    | undefined;
  components: ReadonlyMap<string, ComponentLanguage> | undefined;
  /** The documents' own rows' stamps (`readEntityStamps`); empty where there are none. */
  entityStamps: ReadonlyMap<string, number>;
  /** Whether staleness is reported at all. */
  staleReported: boolean;
  /** Whether provenance is recorded for the entity. */
  provenance: boolean;
}): void {
  const { idKey, locales, defaultLocale, components } = args;
  for (const row of args.rows) {
    const perLocaleRows = args.byParent.get(row[idKey]) ?? {};
    const revealed = args.revealed?.has(row[idKey]) === true;
    const entryId = String(row[idKey]);
    // Whether any of the document's languages has a row in its components at all: one that has
    // none is judged by its own rows alone, exactly as an entity with no component.
    const hasComponentRows =
      components !== undefined &&
      locales.some(code => components.has(documentLanguageKey(entryId, code)));
    const meta: Record<string, LocaleTranslationMeta> = {};
    for (const code of locales) {
      const fields = args.fieldProvenance?.get(
        documentLanguageKey(entryId, code)
      );
      meta[code] = buildLocaleMeta({
        componentContent:
          components?.get(documentLanguageKey(entryId, code))?.content === true,
        componentStale: () =>
          hasComponentRows &&
          args.staleReported &&
          componentLanguageStale({
            entryId,
            code,
            defaultLocale,
            provenance: args.provenance,
            fields,
            entityStamps: args.entityStamps,
            components: components ?? new Map(),
          }),
        code,
        perLocaleRows,
        localizedFields: args.localizedFields,
        defaultLocale,
        hasStatus: args.hasStatus,
        statusValues: args.statusValues,
        revealed,
        isStale: (locale: string) =>
          args.staleKeys.has(`${entryId}::${locale}`),
        fields,
      });
    }
    markPendingChanges(
      meta,
      locales,
      defaultLocale,
      args.pendingChangeLocales?.get(entryId)
    );
    row[args.outKey] = meta;
  }
}

/**
 * The companion row for one locale, or `undefined` when a status-scoped read must not see it.
 *
 * On a published read, a row whose `_status` differs is treated as ABSENT rather than as present-
 * but-draft. That is the rule the whole overview rests on: reporting a draft-only translation as
 * present would tell a reader the public site carries content it does not serve.
 */
/**
 * The `AND _status IN (...)` a per-locale subquery adds, or nothing when the read is unbounded.
 *
 * One helper for both subquery builders. They constrain the same column for the same reason —
 * an ordering or an EXISTS check that ignored the lifecycle leaks a draft translation's value
 * into a public read — and two copies of that predicate would agree until one of them was
 * widened, which is the edit this function exists to make impossible.
 *
 * A single state stays an equality: it is the shape every existing plan and test sees, and the
 * widening should be invisible to a workflow that names one public state.
 */
/**
 * Companion rows keyed parent -> locale, with the lifecycle filter applied.
 *
 * One implementation for both population paths. They index the same rows for
 * the same reason, and each carried its own copy of the `_status` test — which
 * agreed until one of them was widened. A draft translation surviving that
 * filter is not a display bug: it is unpublished text resolved onto a public
 * row, so the two copies must never be able to answer differently.
 *
 * A row whose state is outside the filter is DROPPED rather than kept and
 * marked, so the locale chain falls back to the published default exactly as it
 * would for a locale with no translation at all.
 */
function indexCompanionRowsByParent(
  companionRows: readonly Record<string, unknown>[],
  statusValues: readonly string[] | undefined,
  /** Parents a due release reveals: their rows are taken whatever their status. */
  revealed?: ReadonlySet<unknown>
): Map<unknown, Record<string, Record<string, unknown>>> {
  const byParent = new Map<unknown, Record<string, Record<string, unknown>>>();
  for (const cr of companionRows) {
    if (
      statusValues !== undefined &&
      !statusValues.includes(cr._status as string) &&
      revealed?.has(cr._parent) !== true
    ) {
      continue;
    }
    const parent = cr._parent;
    let perLocale = byParent.get(parent);
    if (!perLocale) {
      perLocale = {};
      byParent.set(parent, perLocale);
    }
    perLocale[String(cr._locale)] = cr;
  }
  return byParent;
}

function statusMembership(
  table: SQLWrapper,
  statusValues: readonly string[] | undefined
): SQL {
  if (statusValues === undefined) return sql``;
  const column = sql`${table}.${sql.identifier("_status")}`;
  /*
   * An EMPTY set is a read bounded to nothing, and it has to say so in SQL.
   * Rendered as written it becomes `_status IN ()`, which PostgreSQL and MySQL
   * reject as a syntax error — the whole query fails rather than returning the
   * no rows the caller asked for. It is reachable: a workflow whose every state
   * is public leaves the non-public set empty, and an explicit draft read of
   * that collection resolves to it.
   */
  if (statusValues.length === 0) return sql` AND 1 = 0`;
  if (statusValues.length === 1)
    return sql` AND ${column} = ${statusValues[0]}`;
  const list = sql.join(
    statusValues.map(value => sql`${value}`),
    sql`, `
  );
  return sql` AND ${column} IN (${list})`;
}

function rowInStatusScope(
  row: Record<string, unknown> | undefined,
  statusValues: readonly string[] | undefined
): Record<string, unknown> | undefined {
  if (row === undefined || statusValues === undefined) return row;
  return statusValues.includes(row._status as string) ? row : undefined;
}

/**
 * One locale's entry in a document's translation overview.
 *
 * Extracted from the loop above rather than inlined, because it answers three independent
 * questions about the same row — does this language have content, what lifecycle state is it in,
 * and has its source moved since — and reading them as one block invites the mistake of treating
 * them as one answer. They are not: a language can be published AND stale, and the whole
 * vocabulary decision behind `stale` is that it qualifies the state rather than replacing it.
 */
function buildLocaleMeta(args: {
  code: string;
  perLocaleRows: Record<string, Record<string, unknown>>;
  localizedFields: LocalizedFieldRef[];
  defaultLocale: string;
  hasStatus: boolean;
  statusValues: readonly string[] | undefined;
  /**
   * Whether a due release reveals the document: each language's row is then taken whatever its
   * status, and reported in the status the release publishes it in.
   */
  revealed: boolean;
  /**
   * Whether the database reported this locale as stale against the source.
   *
   * `false` covers both "the source has not moved" and "nothing is known", because the caller
   * cannot act on the difference: an absent entry is a locale the comparison could not be made
   * for, and the answer to both is the same — do not mark it.
   */
  isStale: (locale: string) => boolean;
  /** The language's fields' provenance, where recorded. */
  fields?: Record<string, FieldProvenance>;
  /**
   * Whether the language holds text in the document's top-level components, whose instances
   * keep it on their own translation tables: such a language is translated though its own row
   * holds nothing.
   */
  componentContent?: boolean;
  /**
   * Whether the language is stale once its components' stamps are weighed beside its own row's
   * (`componentLanguageStale`); asked only of a language with content, beside `isStale`.
   */
  componentStale?: () => boolean;
}): LocaleTranslationMeta {
  const { code, perLocaleRows, localizedFields, defaultLocale, hasStatus } =
    args;
  const companionRow = args.revealed
    ? perLocaleRows[code]
    : rowInStatusScope(perLocaleRows[code], args.statusValues);

  const hasContent =
    (!!companionRow &&
      localizedFields.some(f => !isBlank(companionRow[f.column]))) ||
    args.componentContent === true;
  const entry: LocaleTranslationMeta = {
    translated: code === defaultLocale ? true : hasContent,
  };

  const status =
    args.revealed && companionRow
      ? RELEASE_PUBLISHED_STATUS
      : companionRow?._status;
  if (hasStatus && typeof status === "string") entry.status = status;

  // Only ever set to `true`. Left absent when the comparison cannot answer, so a consumer reading
  // `stale === false` is reading a real "not stale" rather than an unknown wearing its clothes.
  //
  // 🔴 `code !== defaultLocale` is BELT-AND-BRACES and is kept deliberately, so it does not read
  // as load-bearing to the next person: the comparison joins the source row to itself for that
  // locale, and no row is written strictly after itself, so the database already answers false.
  // That redundancy rests on the comparison staying STRICT, though — relaxing it to `>=` to admit
  // same-second writes would make every source locale report itself stale — so the state the
  // guard asserts is spelled out rather than inferred. No test separates the two mechanisms, and
  // none can while both hold.
  // Only beside a row this read may see: a language's provenance tells what its values are, so a
  // row a status-scoped read hides (a draft on a published read) hides its provenance too.
  // Beside a row this read may see, as the provenance tells what its values
  // are, so a row a status-scoped read hides hides its provenance too. A read
  // that bounds no status shows a language's records whatever its row: one
  // whose only content is a top-level component's text has no companion row
  // of its own, and its records are the component's.
  if (
    args.fields !== undefined &&
    (companionRow || args.statusValues === undefined)
  ) {
    entry.fields = args.fields;
  }
  if (
    code !== defaultLocale &&
    hasContent &&
    (args.isStale(code) || args.componentStale?.() === true)
  ) {
    entry.stale = true;
  }
  return entry;
}
