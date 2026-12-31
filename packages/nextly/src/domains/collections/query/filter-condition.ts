/**
 * A filter over one collection's entries, as an SQL condition.
 *
 * Built in two steps so the condition can be asked for where no I/O may run:
 * {@link prepareFilterCondition} loads what the filter needs to know about the
 * collection — its fields, the component tables its component paths reach and
 * their discriminator columns — and the condition it returns is then built
 * from that alone. A read builds it on the pool; a write builds it inside its
 * own transaction, on that transaction's Drizzle, under the row lock it holds.
 *
 * Every filter over a collection's entries goes through here: a caller's own
 * `where`, and a rule's filter wherever it is applied, so one filter means the
 * same rows wherever it is read.
 *
 * @module domains/collections/query/filter-condition
 */
import { caseInsensitiveContains } from "@nextlyhq/adapter-drizzle/text-match";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import {
  FILTER_NAMES_A_COMPONENT_FIELD,
  FILTER_NAMES_A_STRUCTURED_FIELD,
  reportRuleFilterMisuse,
  type RuleFilter,
} from "../../../auth/access/rule-answer";
import { NextlyError } from "../../../errors/nextly-error";
import { toSnakeCase } from "../../../lib/case-conversion";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import type { CompanionSchema } from "../../../services/collection-file-manager";
import {
  buildDrizzleCondition,
  buildLocalizedWhereExists,
  type LocalizedQueryContext,
} from "../../../services/collections/drizzle-condition";
import {
  buildWhereClause,
  extractComponentFieldConditions,
  type ComponentFieldFilter,
  type WhereFilter,
} from "../../../services/collections/query-operators";
import type { Logger } from "../../../services/shared";
import {
  fieldsQueriedBy,
  type NamedField,
} from "../../../shared/lib/password-fields";
import { componentFieldHasColumn } from "../../field-groups/services/field-group-utils";
import {
  resolveTypeColumns,
  type CatalogReadAdapter,
} from "../../field-groups/storage/resolve-storage-names";
import { activeExtensionSchema } from "../../schema/extension/active-schema";
import { resolveComponentTableName } from "../../schema/utils/resolve-table-name";
import { hasLifecycle } from "../../versions/recorded-status";
import {
  collectionTableName,
  isJsonFieldType,
} from "../services/collection-utils";

import { refuseFilterProblems, unknownFieldProblem } from "./filter-shape";
import { referenceListFields } from "./reference-list-membership";

/** A collection's runtime table: its columns, by field name. */
export type DynamicSchema = Record<string, SQLWrapper | undefined>;

/** Where a filter's facts about its collection are read. */
export interface FilterConditionSources {
  /** The collection's stored record, carrying its fields. */
  getCollection(collectionName: string): Promise<unknown>;
  /** The physical table name of a component, where the registry knows it. */
  getComponentTableName?(slug: string): Promise<string | null | undefined>;
  /** The declared fields of a component, where the registry knows it. */
  getComponentFields?(
    slug: string
  ): Promise<readonly NamedField[] | null | undefined>;
  /**
   * Where the catalog naming a component table's discriminator is read: the
   * adapter, or one bound to the transaction a write already holds, so the
   * read takes no second connection.
   */
  adapter: CatalogReadAdapter;
}

/** A filter whose facts are loaded, ready to be built as SQL with no I/O. */
export interface PreparedFilterCondition {
  /** The component tables the filter's component paths reach, by slug. */
  readonly componentTables: Map<string, string>;
  /** The discriminator column of each component table it reaches. */
  readonly componentTypeColumns: Map<string, string>;
  /** Whether the filter names a field inside a component. */
  readonly namesComponentFields: boolean;
  /**
   * Whether the filter names a field stored as serialized JSON
   * (`isJsonFieldType`), whose column an operator would compare as the
   * document's text.
   */
  readonly namesStructuredFields: boolean;
  /**
   * The filter as one SQL condition over `schema`, or `undefined` for a
   * filter that constrains nothing. Pure: it reads nothing, so it may be
   * called inside a transaction or with any Drizzle the schema belongs to.
   */
  condition(
    schema: DynamicSchema,
    localizedCtx: LocalizedQueryContext | null
  ): SQLWrapper | undefined;
}

/**
 * Load what `filter` needs to know about `collectionName`.
 *
 * `filter` arrives with its language and geo keys already taken out, by the
 * machinery that can express them. Component tables and discriminator columns
 * a caller resolved already, such as a list handing its own to its count, are
 * reused rather than looked up again.
 */
export async function prepareFilterCondition(
  params: {
    collectionName: string;
    filter: WhereFilter | undefined;
    resolvedComponentTables?: Map<string, string>;
    resolvedComponentTypeColumns?: Map<string, string>;
    /**
     * The filter is a rule's, which may name no field inside a component. One that does is prepared
     * with `namesComponentFields` set, whether or not a component holds the field, and never built.
     */
    ofRule?: boolean;
  },
  sources: FilterConditionSources
): Promise<PreparedFilterCondition> {
  if (!params.filter) {
    return {
      componentTables: params.resolvedComponentTables ?? new Map(),
      componentTypeColumns: params.resolvedComponentTypeColumns ?? new Map(),
      namesComponentFields: false,
      namesStructuredFields: false,
      condition: () => undefined,
    };
  }

  const collection = await sources.getCollection(params.collectionName);
  const { componentFilters, cleanedWhere } = extractComponentFieldConditions(
    params.filter,
    declaredFields(collection)
  );
  const componentTables =
    params.resolvedComponentTables ??
    (await componentTableNamesFor(componentSlugsOf(componentFilters), sources));
  const componentTypeColumns =
    params.resolvedComponentTypeColumns ??
    (await componentTypeColumnsFor(
      componentFilters,
      componentTables.values(),
      sources.adapter
    ));
  const reachingFilters = params.ofRule
    ? componentFilters
    : await overComponentsHolding(componentFilters, componentTables, sources);
  // Components record their parent under the physical table the write
  // resolved, so the filter must name the same one for a `dbName` collection
  // or it matches no component row.
  const parentTable = collectionTableName(collection, params.collectionName);
  // The dialect the condition runs on, which decides how a match that ignores case folds it.
  const { dialect } = sources.adapter;
  // The fields keeping a list of related entries' ids, which a filter matches by membership.
  const referenceLists = referenceListFields(declaredFields(collection));
  const lifecycle = hasLifecycle(collection);

  return {
    componentTables,
    componentTypeColumns,
    namesComponentFields: componentFilters.length > 0,
    namesStructuredFields: namesStructuredField(params.filter, collection),
    condition(schema, localizedCtx) {
      const parts: SQLWrapper[] = [];
      const componentCondition = componentFieldCondition(
        reachingFilters,
        parentTable,
        schema.id,
        componentTables,
        componentTypeColumns,
        dialect
      );
      if (componentCondition) parts.push(componentCondition);
      // What remains once the component keys are taken by the EXISTS
      // subqueries above, which the generic builder has no way to express.
      if (cleanedWhere) {
        const whereCondition = buildDrizzleCondition(
          buildWhereClause(cleanedWhere),
          schema,
          dialect,
          localizedCtx,
          buildLocalizedWhereExists,
          referenceLists,
          lifecycle
        );
        if (whereCondition) parts.push(whereCondition);
      }
      if (parts.length === 0) return undefined;
      return parts.length === 1 ? parts[0] : and(...parts);
    },
  };
}

/**
 * A rule's filter over `collectionName`, its facts loaded, ready to be built
 * as SQL with no I/O: a read builds it on the pool, a write inside its own
 * transaction under the row lock it holds. A filter that cannot be built
 * against the collection as it stands, one naming a field it no longer has,
 * matches no entry: a read by id then answers as a missing entry does, a list
 * finds nothing, a relationship withholds every row, and a write changes
 * nothing. The rule's own error is logged for whoever maintains the rule, by
 * its code alone, and never handed to the caller, to whom it would describe
 * the rule.
 *
 * Every read and write that applies a rule's filter prepares it here, so a
 * filter matches the same entries whichever applies it.
 */
export async function prepareRuleFilter(
  params: {
    collectionName: string;
    filter: RuleFilter;
    /** The rule's action, named when its filter is reported. */
    action?: string;
  },
  sources: FilterConditionSources,
  logger: Pick<Logger, "error">
): Promise<{
  /** The filter as SQL over `schema`; never throws. */
  condition(
    schema: DynamicSchema,
    localizedCtx: LocalizedQueryContext | null
  ): SQLWrapper | undefined;
}> {
  const { collectionName, action = "read" } = params;
  const unbuildable = (error: unknown): SQLWrapper => {
    // Only the builder's own refusal of the filter, a validation error
    // naming what the collection lacks, is a filter that cannot be built.
    // Anything else, a lookup the build needs failing as a lost connection
    // does, fails the read as it would any other.
    if (!NextlyError.isValidation(error)) throw error;
    logger.error(`A ${action} rule's filter could not be built`, {
      collectionName,
      code: error.code,
    });
    return sql`1 = 0`;
  };
  let prepared: PreparedFilterCondition;
  try {
    prepared = await prepareFilterCondition(
      { collectionName, filter: params.filter, ofRule: true },
      sources
    );
  } catch (error) {
    const none = unbuildable(error);
    return { condition: () => none };
  }
  // A field inside a component cannot be used in a rule's filter yet: it is
  // refused as a filter that is not well formed, reported once and raised
  // in development, and matches no entry. Asked before any condition is
  // built, so no query runs on a component path the component may not have.
  if (prepared.namesComponentFields) {
    reportRuleFilterMisuse(
      collectionName,
      action,
      "collection",
      FILTER_NAMES_A_COMPONENT_FIELD
    );
    return { condition: () => sql`1 = 0` };
  }
  // A field stored as serialized JSON, a list or a reference to several
  // collections, is refused the same way, for a read's rule and a write's:
  // compared with one value, its column's text would match entries the rule
  // meant to refuse.
  if (prepared.namesStructuredFields) {
    reportRuleFilterMisuse(
      collectionName,
      action,
      "collection",
      FILTER_NAMES_A_STRUCTURED_FIELD
    );
    return { condition: () => sql`1 = 0` };
  }
  return {
    condition(schema, localizedCtx) {
      try {
        return prepared.condition(schema, localizedCtx);
      } catch (error) {
        return unbuildable(error);
      }
    },
  };
}

/**
 * The condition a read rule's filter adds to a read of `collectionName`,
 * prepared and built in one step: see {@link prepareRuleFilter}.
 */
export async function ruleFilterCondition(
  params: {
    collectionName: string;
    filter: RuleFilter;
    schema: DynamicSchema;
    localizedCtx: LocalizedQueryContext | null;
  },
  sources: FilterConditionSources,
  logger: Pick<Logger, "error">
): Promise<SQLWrapper | undefined> {
  const prepared = await prepareRuleFilter(
    { collectionName: params.collectionName, filter: params.filter },
    sources,
    logger
  );
  return prepared.condition(params.schema, asReadOf(params.localizedCtx));
}

/**
 * The language a read judges a rule's filter in: a localized field the read
 * shows from a fallback language is judged on that language's value too, so
 * the read shows nothing the rule refuses. Every answer to "may the caller
 * read this entry" builds its filter in this context.
 */
export function asReadOf(
  localizedCtx: LocalizedQueryContext | null
): LocalizedQueryContext | null {
  return localizedCtx
    ? { ...localizedCtx, inEveryFallbackLanguage: true }
    : null;
}

/**
 * Whether a row matches `condition`, as a column of the row: `1` where it
 * does, `0` where it does not, read as a number on every dialect. A filter
 * that constrains nothing (`undefined`) matches every row. Selecting the
 * match beside the row, rather than filtering the row out, is what tells an
 * entry the filter withholds from one that does not exist, in one query.
 */
export function matchColumn(condition: SQLWrapper | undefined): SQL<number> {
  if (!condition) return sql<number>`1`.mapWith(Number);
  return sql<number>`case when ${condition} then 1 else 0 end`.mapWith(Number);
}

/**
 * What a filter on a localized field reads: the companion table's rows in the
 * read's language, the head of `localeChain`. A container keeping one structure
 * is no such field: it is filtered on its structure, on the main table. `null` for a collection with no
 * companion or a read with no language. `statusFilterValues` is the read's
 * Draft/Published filter, resolved before this is built, so a per-locale
 * check constrains by the same status (a public read never matches a draft).
 */
export function localizedFilterContext(
  companion: CompanionSchema | null,
  localeChain: readonly string[] | null,
  schema: DynamicSchema,
  statusFilterValues?: readonly string[] | null
): LocalizedQueryContext | null {
  if (!companion || !localeChain || localeChain.length === 0) return null;
  return {
    companionTableName: companion.companionTableName,
    // A repeater or group keeping one structure is filtered and sorted on its
    // structure, the main table's column, which every language reads: its
    // translations column holds a language's text alone, keyed by row id, so
    // judged there a document whose rows hold no text would read as having no
    // rows, and a whole value would never equal it.
    localizedFields: companion.localizedFields.filter(
      field => field.sharedStructure === undefined
    ),
    mainIdColumn: schema.id,
    locale: localeChain[0],
    localeChain,
    // A comparison's value is converted as the companion column stores it, so
    // a localized date matches as the instant it names on every dialect.
    companionTable: companion.table,
    // Only constrain by status when the collection has per-locale status and the
    // read resolved to a single status; otherwise leave it unfiltered.
    statusValues:
      companion.hasStatus && statusFilterValues
        ? statusFilterValues
        : undefined,
  };
}

/**
 * A collection's declared top-level fields: under `schemaDefinition.fields`
 * for a Builder collection, `fields` for a code-first one.
 */
function declaredFields(collection: unknown): Array<{
  name: string;
  type: string;
  component?: string;
  components?: string[];
  hasMany?: boolean;
  relationTo?: unknown;
}> {
  const record = (collection ?? {}) as Record<string, unknown>;
  const definition = record.schemaDefinition as
    | Record<string, unknown>
    | undefined;
  return (definition?.fields || record.fields || []) as Array<{
    name: string;
    type: string;
    component?: string;
    components?: string[];
    hasMany?: boolean;
    relationTo?: unknown;
  }>;
}

/**
 * Whether `filter` names, by its exact name, a declared field of
 * `collection` stored as serialized JSON. Its keys are read through `and`
 * and `or` at every depth. A dotted path into a field is not that field's
 * own name, so it is left to the builder.
 */
function namesStructuredField(
  filter: WhereFilter,
  collection: unknown
): boolean {
  const structured = new Set(
    declaredFields(collection)
      .filter(field => isJsonFieldType(field.type, field))
      .map(field => field.name)
  );
  if (structured.size === 0) return false;
  const names = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(names);
    if (node === null || typeof node !== "object") return false;
    return Object.entries(node).some(([key, value]) =>
      key === "and" || key === "or" ? names(value) : structured.has(key)
    );
  };
  return names(filter);
}

/**
 * The component slugs whose tables `filters` reach. A `_componentType` filter
 * pinned to one type reaches only that table, so resolving the whole zone
 * would cost a round trip per unused component choice.
 */
function componentSlugsOf(filters: readonly ComponentFieldFilter[]): string[] {
  return filters.flatMap(filter =>
    filter.isComponentTypeFilter && typeof filter.value === "string"
      ? [filter.value]
      : filter.componentSlugs
  );
}

/**
 * The physical table name of each component slug the registry knows; a slug
 * it does not know is left out, for the caller's canonical fallback.
 */
export async function componentTableNamesFor(
  slugs: Iterable<string>,
  sources: Pick<FilterConditionSources, "getComponentTableName">
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const lookup = sources.getComponentTableName;
  if (!lookup) return resolved;
  // Resolved together rather than in sequence: these are independent point
  // lookups, and this runs on every request carrying a component filter.
  const lookups = await Promise.all(
    [...new Set(slugs)].map(async slug => ({
      slug,
      tableName: await lookup(slug),
    }))
  );
  for (const { slug, tableName } of lookups) {
    if (tableName) resolved.set(slug, tableName);
  }
  return resolved;
}

/**
 * The physical discriminator column each named component table carries.
 *
 * The component predicate is built as raw SQL rather than through the table
 * object, so it emits the column name it is handed: a `_componentType` filter
 * must be given the name the table actually has, or it addresses a column the
 * storage migration has moved and the query fails instead of matching.
 */
async function componentTypeColumnsFor(
  filters: readonly ComponentFieldFilter[],
  tableNames: Iterable<string>,
  adapter: CatalogReadAdapter
): Promise<Map<string, string>> {
  // Only a `_componentType` filter addresses the discriminator. Every other
  // component filter names a user column, so introspecting here would spend
  // per-table catalog queries on a value nothing goes on to read.
  if (!filters.some(filter => filter.isComponentTypeFilter)) return new Map();
  const tables = [...new Set(tableNames)];
  if (tables.length === 0) return new Map();
  return resolveTypeColumns(adapter, tables);
}

/** The columns every component row has beside its fields, which a filter may compare. */
const COMPONENT_ROW_COLUMNS: ReadonlySet<string> = new Set([
  "id",
  "created_at",
  "updated_at",
]);

/**
 * Each filter over the components of its field that hold what it names, by what each one declares:
 * a component without it has nothing to compare. A name none of them holds is refused as one the
 * collection cannot be filtered on. A component whose fields are not known is left in.
 */
async function overComponentsHolding(
  filters: readonly ComponentFieldFilter[],
  tables: ReadonlyMap<string, string>,
  sources: Pick<FilterConditionSources, "getComponentFields">
): Promise<ComponentFieldFilter[]> {
  const holds = async (slug: string, path: string): Promise<boolean> => {
    const column = toSnakeCase(path);
    const table = tables.get(slug) ?? resolveComponentTableName(slug);
    const contributed = activeExtensionSchema()?.entityColumns.get(table) ?? [];
    if (
      COMPONENT_ROW_COLUMNS.has(column) ||
      contributed.some(({ name }) => name === column)
    ) {
      return true;
    }
    const fields = await sources.getComponentFields?.(slug);
    return (
      !fields || fieldsQueriedBy(fields, path).some(componentFieldHasColumn)
    );
  };
  return Promise.all(
    filters.map(async filter => {
      if (filter.isComponentTypeFilter) return filter;
      const { fieldName, componentFieldPath: path, componentSlugs } = filter;
      const holding = await Promise.all(
        componentSlugs.map(slug => holds(slug, path))
      );
      if (!holding.includes(true)) {
        const key = `${fieldName}.${path}`;
        refuseFilterProblems([unknownFieldProblem(`where.${key}`, key)]);
      }
      return {
        ...filter,
        componentSlugs: componentSlugs.filter((_, at) => holding[at]),
      };
    })
  );
}

/**
 * The component-field predicates as EXISTS subqueries against the component
 * tables, ANDed: an entry matches when each predicate finds a matching
 * component row in one of the tables its field may store in.
 */
function componentFieldCondition(
  componentFilters: readonly ComponentFieldFilter[],
  parentTableName: string,
  parentIdColumn: SQLWrapper | undefined,
  componentTableNames: Map<string, string>,
  componentTypeColumns: Map<string, string>,
  dialect: SupportedDialect
): SQL | undefined {
  const existsConditions: SQL[] = [];
  for (const filter of componentFilters) {
    const condition = anyComponentTableMatches(filter, {
      parentTableName,
      parentIdColumn,
      componentTableNames,
      componentTypeColumns,
      dialect,
    });
    if (condition) existsConditions.push(condition);
  }
  if (existsConditions.length === 0) return undefined;
  return existsConditions.length === 1
    ? existsConditions[0]
    : and(...existsConditions);
}

/** Where a component predicate's EXISTS subqueries look, per table. */
interface ComponentTables {
  parentTableName: string;
  parentIdColumn: SQLWrapper | undefined;
  componentTableNames: Map<string, string>;
  componentTypeColumns: Map<string, string>;
  /** The dialect the subqueries run on, which decides how a match that ignores case folds it. */
  dialect: SupportedDialect;
}

/**
 * One component predicate: an entry matches when any table its field may
 * store in holds a matching row. A `_componentType` filter names the one type
 * it looks for, so only that component's table is queried.
 */
function anyComponentTableMatches(
  filter: ComponentFieldFilter,
  tables: ComponentTables
): SQL | undefined {
  const slugsToQuery =
    filter.isComponentTypeFilter && typeof filter.value === "string"
      ? [filter.value]
      : filter.componentSlugs;
  const perTable = slugsToQuery
    .map(slug => componentTableMatches(filter, slug, tables))
    .filter((condition): condition is SQL => condition !== undefined);
  if (perTable.length <= 1) return perTable[0];
  return or(...perTable);
}

/**
 * Whether the component table of `slug` holds a row of this entry matching
 * `filter`, as an EXISTS subquery; `undefined` for an operator with nothing to
 * match there.
 */
function componentTableMatches(
  filter: ComponentFieldFilter,
  slug: string,
  tables: ComponentTables
): SQL | undefined {
  // The registry records the physical name, which is the only source for a
  // component with a custom dbName; canonical resolution is the fallback.
  const componentTableName =
    tables.componentTableNames.get(slug) ?? resolveComponentTableName(slug);
  // The discriminator's physical name is resolved PER TABLE: the storage
  // migration may have moved it on some tables and not others.
  const dbColumnName = filter.isComponentTypeFilter
    ? (tables.componentTypeColumns.get(componentTableName) ??
      STORAGE_FORMAT.columns.type)
    : toSnakeCase(filter.componentFieldPath);
  // An operator with nothing to match — an empty `in` list, or one this
  // builder does not implement — contributes no condition for this table.
  // The column is written with its table.
  const valueCondition = componentValueCondition(
    filter,
    sql`${sql.identifier(componentTableName)}.${sql.identifier(dbColumnName)}`,
    tables.dialect
  );
  if (valueCondition === undefined) return undefined;
  return sql`
    EXISTS (
      SELECT 1 FROM ${sql.identifier(componentTableName)}
      WHERE ${sql.identifier(STORAGE_FORMAT.columns.parentId)} = ${tables.parentIdColumn}
      AND ${sql.identifier(STORAGE_FORMAT.columns.parentTable)} = ${tables.parentTableName}
      AND ${sql.identifier(STORAGE_FORMAT.columns.parentField)} = ${filter.fieldName}
      AND ${valueCondition}
    )
  `;
}

/** The comparison each comparing operator writes, from a fixed list. */
const COMPARISONS: Readonly<Record<string, string>> = {
  equals: "=",
  not_equals: "!=",
  greater_than: ">",
  greater_than_equal: ">=",
  less_than: "<",
  less_than_equal: "<=",
};

/**
 * One component-field predicate, as raw SQL against a named column. Built once
 * per component TABLE rather than once per filter, since the column it names
 * can differ between tables.
 */
function componentValueCondition(
  filter: ComponentFieldFilter,
  column: SQL,
  dialect: SupportedDialect
): SQL | undefined {
  const comparison = COMPARISONS[filter.operator];
  // The operator is one of the fixed comparisons above, never caller text.
  if (comparison) return sql`${column} ${sql.raw(comparison)} ${filter.value}`;
  switch (filter.operator) {
    case "like":
      return sql`${column} LIKE ${`%${String(filter.value)}%`}`;
    case "contains":
    case "search":
      // The same rule as every other case-insensitive search: whatever the
      // collation, and with the text matched as typed.
      return caseInsensitiveContains(dialect, column, String(filter.value));
    case "in":
    case "not_in":
      return listCondition(column, filter);
    case "exists":
      return filter.value === true || filter.value === "true"
        ? sql`${column} IS NOT NULL`
        : sql`${column} IS NULL`;
    default:
      // An operator this builder does not implement contributes no condition.
      return undefined;
  }
}

/** An `in` or `not_in` predicate; an empty list has nothing to match. */
function listCondition(
  column: SQL,
  filter: ComponentFieldFilter
): SQL | undefined {
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  if (values.length === 0) return undefined;
  const list = sql.join(
    values.map(value => sql`${value}`),
    sql`, `
  );
  return filter.operator === "in"
    ? sql`${column} IN (${list})`
    : sql`${column} NOT IN (${list})`;
}
