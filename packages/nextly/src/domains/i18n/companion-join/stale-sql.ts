/**
 * Whether a language is out of date, in SQL: the source and target
 * stamps of a document and of the components placed in it.
 */

import { sql, type SQL } from "drizzle-orm";

import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { COMPANION_UPDATED_AT_COLUMN } from "../companion-columns";
import { nonBlankColumnSql } from "../non-blank-sql";
import {
  languageOutOfDateSql,
  stampSourceLocaleSql,
  type ProvenanceScope,
} from "../provenance/field-status";

import type { PlacedComponentTranslations } from "./component-languages";
import type { CompanionTableRef } from "./refs";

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
export function componentTextExists(args: {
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
export function componentStaleCondition(args: {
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
export function buildStaleCondition(args: {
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
export function languageStale(args: {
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
export function stampSourceOf(args: {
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
export function sourceMovedAfterTarget(
  source: TableAlias,
  target: TableAlias
): SQL {
  const stamp = sql.identifier(COMPANION_UPDATED_AT_COLUMN);
  return sql`${source}.${stamp} > ${target}.${stamp}`;
}
