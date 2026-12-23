/**
 * Each language's translation status for a page of results: read, then
 * written onto each row as its translation overview.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, eq, inArray, sql } from "drizzle-orm";

import { isMissingNamedColumnError } from "../../../database/missing-column";
import { RELEASE_PUBLISHED_STATUS } from "../../releases/release-scope";
import { draftsKeptByPart } from "../../versions/part-drafts";
import { isBlank } from "../blank-value";
import { COMPANION_UPDATED_AT_COLUMN } from "../companion-columns";
import {
  documentLanguageKey,
  fieldProvenanceOf,
  type FieldProvenance,
  type ProvenanceScope,
} from "../provenance/field-status";
import type { CompanionReadiness } from "../runtime/companion-readiness";
import { buildCompanionStampTable } from "../runtime/companion-stamp-table";

import {
  componentLanguageStale,
  placedComponentTranslations,
  readComponentLanguages,
  stampMillis,
} from "./component-languages";
import type { ComponentLanguage } from "./component-languages";
import type { CompanionTable, LocalizedFieldRef, SelectableDb } from "./refs";
import {
  languageStale,
  sourceMovedAfterTarget,
  stampSourceOf,
} from "./stale-sql";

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

interface TranslationStatusArgs {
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

/**
 * Each page document's own translation rows' `_updated_at`, by {@link documentLanguageKey}, in
 * epoch milliseconds: read only where a document has component text to weigh them against.
 * Empty where the column is not there, as {@link readStaleLocales} reports nothing then. A
 * write's pin reads them through its transaction (`languageBehindWithFieldGroups`), on a table
 * whose column the write has already found there.
 */
export async function readEntityStamps(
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
  const db = args.adapter.getDrizzle<SelectableDb>();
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
