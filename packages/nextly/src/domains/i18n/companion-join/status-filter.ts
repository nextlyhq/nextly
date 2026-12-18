/**
 * Filtering by translation status in SQL, and by a field missing in a
 * language.
 */

import { sql, type SQL } from "drizzle-orm";

import { nonBlankColumnSql } from "../non-blank-sql";
import type { ProvenanceScope } from "../provenance/field-status";
import type { TranslationFilterState } from "../translation-filter-states";

import type { PlacedComponentTranslations } from "./component-languages";
import type { CompanionTableRef } from "./refs";
import {
  buildStaleCondition,
  componentStaleCondition,
  componentTextExists,
} from "./stale-sql";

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
