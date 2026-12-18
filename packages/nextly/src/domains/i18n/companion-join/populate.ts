/**
 * The batch populate: one query reads the companion rows for a page of
 * results, then each row's localized fields are filled in, for one language
 * or for all of them.
 */

import { and, inArray, sql } from "drizzle-orm";

import { batches } from "../../../auth/access/retired-manage-permissions";
import { DOCUMENT_REVISION_COLUMN } from "../../versions/document-revision";
import { isBlank } from "../blank-value";
import type { CompanionReadiness } from "../runtime/companion-readiness";
import { withComponentShapes } from "../runtime/component-shapes";
import { assembleStoredValue, splitStoredValue } from "../shared-structure";

import {
  SOURCE_LOCALES_KEY,
  inLocaleChain,
  resolveLocalizedSource,
} from "./refs";
import type { CompanionTable, LocalizedFieldRef, SelectableDb } from "./refs";

interface PopulateCompanionArgs {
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

interface PopulateCompanionAllArgs {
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
