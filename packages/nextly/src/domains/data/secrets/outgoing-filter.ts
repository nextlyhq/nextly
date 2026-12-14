/**
 * What of a row may leave the site, decided by its labels.
 *
 * An export, a backup and a pull each hand every row they are about to write
 * through `createOutgoingFilter(...).row(table, row)` and write what comes
 * back: the row with only the columns whose label lets them go, or `null`
 * when nothing of the row may go. The labels come from `core-labels.ts` for
 * core tables, and from the writer for the rest: a plugin's own tables, and
 * the columns a plugin added to a core table, as the plugin labels them.
 * An entry of a collection or Single goes through `entry(...)`, by field
 * name, with the labels its plugin gave it; an entity nobody labelled, an
 * app's own included, travels as content.
 *
 * It fails closed:
 *
 * - a table nobody labelled stays home whole, and a column a plugin added
 *   without a label stays home, each with a warning the writer shows in its
 *   plan and result, so a plugin that has not labelled its data loses that
 *   data from the copy rather than leaking it;
 * - a row whose keys are not that table's column names is refused. Rows read
 *   through Drizzle are keyed by property (`tokenHash`), and a filter that
 *   looked `token_hash` up against them would find no label and say nothing.
 *
 * @module domains/data/secrets/outgoing-filter
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import { getCoreSchema } from "../../../schemas/core-schema";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { EXTENDABLE_CORE_TABLES } from "../../schema/extension/extension-columns";

import {
  CORE_LABELS,
  labelOfColumn,
  type EntityLabels,
  type RowLabel,
  type TableLabels,
} from "./core-labels";
import { labelLeaves, type DataLabel, type OutgoingProfile } from "./labels";
import {
  pluginSettingsTableLabels,
  type PluginSettingsLabels,
} from "./plugin-settings-labels";

/** A row keyed by column name, as it is about to be written out. */
export type OutgoingRow = Readonly<Record<string, unknown>>;

/** A table outside core: its labels, and every column it has. */
export interface OtherTable {
  readonly labels: TableLabels;
  /** Every column name, so a row keyed any other way is refused. */
  readonly columns: readonly string[];
}

/** A column a plugin added to a core table, and its label if it gave one. */
export interface ContributedColumn {
  readonly name: string;
  readonly label?: DataLabel;
}

/** Something the filter kept home because nobody labelled it. */
export type UnlabelledWarning =
  | {
      readonly table: string;
      /** The column, when only a column stayed home. */
      readonly column?: string;
      /** The row, when a row rule labelled none of it, as the rule names it. */
      readonly row?: string;
    }
  | { readonly collection: string; readonly field: string }
  | { readonly single: string; readonly field: string };

/** A collection or a Single, by its slug on this site. */
export type OutgoingEntity =
  | { readonly kind: "collection"; readonly slug: string }
  | { readonly kind: "single"; readonly slug: string };

export interface OutgoingFilterOptions {
  /** The dialect the rows were read from, which decides each core table's columns. */
  readonly dialect: SupportedDialect;
  /** Where the rows are going. */
  readonly profile: OutgoingProfile;
  /**
   * The name this database gives the field-group registry, when it is not the
   * default one. The same table under either name gets the same labels.
   */
  readonly fieldGroupRegistryTable?: string;
  /** Tables outside core, as their plugins label them. */
  readonly otherTables?: Readonly<Record<string, OtherTable>>;
  /**
   * Columns plugins added to the core tables that take them (`users`,
   * `media` and the others extensions may widen), by core table.
   */
  readonly contributedColumns?: Readonly<
    Record<string, readonly ContributedColumn[]>
  >;
  /**
   * The collections and Singles plugins label, by slug on this site. One
   * not named here travels as content.
   */
  readonly entities?: {
    readonly collections?: Readonly<Record<string, EntityLabels>>;
    readonly singles?: Readonly<Record<string, EntityLabels>>;
  };
  /**
   * The plugins' own settings keys' labels, by plugin name and then key. A
   * plugin settings row not secret whose key its plugin labels nothing,
   * every row when this is absent, stays home with a warning.
   */
  readonly pluginSettings?: PluginSettingsLabels;
}

export interface OutgoingFilter {
  /** Where the rows are going, as the filter was built for. */
  readonly profile: OutgoingProfile;
  /** The row with only what may leave, or `null` when nothing of it may. */
  row(table: string, row: OutgoingRow): Record<string, unknown> | null;
  /** Every row that may leave, each with only what may leave. */
  rows(table: string, rows: Iterable<OutgoingRow>): Record<string, unknown>[];
  /**
   * An entry of a collection or Single, keyed by field name, with only what
   * may leave, or `null` when nothing of it may.
   */
  entry(
    entity: OutgoingEntity,
    values: OutgoingRow
  ): Record<string, unknown> | null;
  /**
   * Whether an entry of the collection or Single leaves at all: what its own
   * values (its id, dates, status, maker) take, the entity's label or content
   * where it has none. Judged by that label alone, never a field's, so a
   * field named like one of those values cannot hold the entry back.
   */
  entryLeaves(entity: OutgoingEntity): boolean;
  /** Each table, column, row and field kept home for want of a label, once each. */
  warnings(): UnlabelledWarning[];
}

function refuse(
  reason: string,
  logContext: Record<string, unknown>
): NextlyError {
  // Generic in public: the detail names tables and columns, which belong in
  // the log, and a writer calling this is server code that reads the log.
  return NextlyError.internal({ logContext: { reason, ...logContext } });
}

/** Each core table's column names on this dialect, by table name. */
function coreColumns(options: OutgoingFilterOptions): Map<string, Set<string>> {
  const snapshot = getCoreSchema(options.dialect, {
    fieldGroupRegistryTable: options.fieldGroupRegistryTable,
  });
  const byTable = new Map<string, Set<string>>();
  for (const table of snapshot.tables) {
    byTable.set(table.name, new Set(table.columns.map(column => column.name)));
  }
  return byTable;
}

/** The columns a table's labels name, which the table must have. */
function namedColumns(labels: TableLabels): string[] {
  return [
    ...Object.keys(labels.columns ?? {}),
    ...(labels.rows ? [labels.rows.decidedBy] : []),
  ];
}

/** Refuse a registry name that would make another core table answer as it. */
function assertRegistryName(registry: string | undefined): void {
  if (registry === undefined || registry === STORAGE_FORMAT.registryTable) {
    return;
  }
  if (Object.hasOwn(CORE_LABELS, registry)) {
    throw refuse("registry-name-is-a-core-table", { table: registry });
  }
}

/**
 * Add each plugin-contributed column to its core table's known columns, and
 * return the contributions by table. Refuses a contribution to a table
 * extensions cannot widen, and one that reuses a core column's name.
 */
function addContributions(
  known: Map<string, Set<string>>,
  contributions: OutgoingFilterOptions["contributedColumns"]
): Map<string, readonly ContributedColumn[]> {
  const byTable = new Map<string, readonly ContributedColumn[]>();
  for (const [table, added] of Object.entries(contributions ?? {})) {
    const columns = known.get(table);
    if (columns === undefined || !EXTENDABLE_CORE_TABLES.has(table)) {
      throw refuse("contribution-to-a-table-that-takes-none", { table });
    }
    for (const column of added) {
      if (columns.has(column.name)) {
        throw refuse("contribution-reuses-a-core-column", {
          table,
          column: column.name,
        });
      }
      columns.add(column.name);
    }
    byTable.set(table, added);
  }
  return byTable;
}

/** Add each table outside core to the known columns, refusing a core name. */
function addOtherTables(
  known: Map<string, Set<string>>,
  others: Readonly<Record<string, OtherTable>>
): void {
  for (const [table, other] of Object.entries(others)) {
    if (known.has(table) || Object.hasOwn(CORE_LABELS, table)) {
      throw refuse("labels-for-a-core-table", { table });
    }
    const columns = new Set(other.columns);
    const unknown = namedColumns(other.labels).filter(c => !columns.has(c));
    if (unknown.length > 0) {
      throw refuse("labels-name-a-column-the-table-lacks", {
        table,
        columns: unknown,
      });
    }
    known.set(table, columns);
  }
}

/** Refuse a row keyed by anything but its table's column names. */
function assertColumnNames(
  table: string,
  input: OutgoingRow,
  known: ReadonlySet<string>
): void {
  const strange = Object.keys(input).filter(key => !known.has(key));
  if (strange.length > 0) {
    throw refuse("row-keys-are-not-column-names", { table, keys: strange });
  }
}

/**
 * The label a whole row carries, when its table decides by one of its
 * columns (a plugin setting marked secret, a meta key naming a key). That
 * label then stands for every column of the row, in place of the columns'
 * own. A row that does not carry the deciding column cannot be told apart, so
 * it is refused rather than guessed at.
 */
function rowLabel(
  table: string,
  input: OutgoingRow,
  labels: TableLabels
): RowLabel | null | undefined {
  const rule = labels.rows;
  if (rule === undefined) return undefined;
  if (!Object.hasOwn(input, rule.decidedBy)) {
    throw refuse("row-without-deciding-column", {
      table,
      column: rule.decidedBy,
    });
  }
  return rule.labelFor(input[rule.decidedBy], input);
}

/** What a warning calls a row its table's rule left unlabelled. */
function rowName(input: OutgoingRow, labels: TableLabels): string {
  const rule = labels.rows;
  if (rule?.nameOf !== undefined) return rule.nameOf(input);
  return String(rule === undefined ? "" : input[rule.decidedBy]);
}

/**
 * Whether a row label lets the row go under this profile: the label alone,
 * with the table's `keptInBackups`, or a runtime row a backup carries.
 */
function rowLabelLeaves(
  label: RowLabel,
  profile: OutgoingProfile,
  labels: TableLabels
): boolean {
  return typeof label === "string"
    ? labelLeaves(label, profile, labels.keptInBackups === true)
    : labelLeaves(label.label, profile, label.keptInBackups);
}

/**
 * The label of one value of an entry: the field's own, else the entity's,
 * else content for a value the entity's owner does not declare (core's own,
 * or a field another owner adds). A declared field with neither has none.
 */
function entryValueLabel(
  labels: EntityLabels,
  key: string
): DataLabel | undefined {
  const fields = labels.fields;
  if (fields !== undefined && Object.hasOwn(fields, key)) return fields[key];
  if (labels.label !== undefined) return labels.label;
  return labels.declared.includes(key) ? undefined : "content";
}

/** Build the filter for one dialect and one profile, once per write. */
export function createOutgoingFilter(
  options: OutgoingFilterOptions
): OutgoingFilter {
  const registry = options.fieldGroupRegistryTable;
  assertRegistryName(registry);
  const known = coreColumns(options);
  const core = new Set(known.keys());
  const contributed = addContributions(known, options.contributedColumns);
  const others = options.otherTables ?? {};
  addOtherTables(known, others);
  const { profile } = options;
  // Built once: the settings table's labels with the plugins' keys in them.
  const settingsLabels = pluginSettingsTableLabels(
    options.pluginSettings ?? {}
  );
  const warned = new Map<string, UnlabelledWarning>();

  function warn(table: string, column?: string): void {
    const key = column === undefined ? table : `${table}.${column}`;
    if (!warned.has(key)) warned.set(key, { table, column });
  }

  /** Warn once of a row its table's rule labelled none of. */
  function warnRow(table: string, row: string): void {
    const key = `${table}#${row}`;
    if (!warned.has(key)) warned.set(key, { table, row });
  }

  /** Warn once of an entity's field nobody labelled. */
  function warnField(entity: OutgoingEntity, field: string): void {
    const key = `${entity.kind}:${entity.slug}.${field}`;
    if (warned.has(key)) return;
    warned.set(
      key,
      entity.kind === "collection"
        ? { collection: entity.slug, field }
        : { single: entity.slug, field }
    );
  }

  function labelsFor(table: string): TableLabels | undefined {
    if (core.has(table)) {
      const name =
        registry !== undefined && table === registry
          ? STORAGE_FORMAT.registryTable
          : table;
      // The plugins' settings table, as the plugins label their keys.
      if (name === "nextly_plugin_settings") return settingsLabels;
      return CORE_LABELS[name];
    }
    return Object.hasOwn(others, table) ? others[table].labels : undefined;
  }

  /**
   * A column's label: a plugin's own for a column it added, else the
   * table's. A column with none stays home, and the writer is told.
   */
  function columnLabel(
    table: string,
    column: string,
    labels: TableLabels
  ): DataLabel | undefined {
    const extra = contributed.get(table)?.find(each => each.name === column);
    const label =
      extra === undefined ? labelOfColumn(labels, column) : extra.label;
    if (label === undefined) warn(table, column);
    return label;
  }

  /** Whether a column describes this site, and so never goes to another. */
  function staysWithThisSite(
    column: string,
    labels: Pick<TableLabels, "siteSpecific">
  ): boolean {
    return (
      profile.kind === "export" &&
      labels.siteSpecific?.includes(column) === true
    );
  }

  /** Whether one column of a row goes, under this profile. */
  function columnGoes(
    table: string,
    column: string,
    labels: TableLabels
  ): boolean {
    // What describes this site (its address, its admin) never goes to another.
    if (staysWithThisSite(column, labels)) return false;
    const label = columnLabel(table, column, labels);
    return (
      label !== undefined &&
      labelLeaves(label, profile, labels.keptInBackups === true)
    );
  }

  function row(
    table: string,
    input: OutgoingRow
  ): Record<string, unknown> | null {
    const labels = labelsFor(table);
    if (labels === undefined) {
      // A table nobody labelled: its rows stay home, and the writer says so.
      warn(table);
      return null;
    }
    assertColumnNames(table, input, known.get(table) ?? new Set());
    const whole = rowLabel(table, input, labels);
    if (whole === null) {
      // A row its rule labels none of: it stays home, and the writer says so.
      warnRow(table, rowName(input, labels));
      return null;
    }
    if (whole !== undefined) {
      // The row's label stands for its columns, but never sends what
      // describes this site to another one.
      if (!rowLabelLeaves(whole, profile, labels)) return null;
      return Object.fromEntries(
        Object.entries(input).filter(
          ([column]) => !staysWithThisSite(column, labels)
        )
      );
    }
    const out: Record<string, unknown> = {};
    for (const [column, value] of Object.entries(input)) {
      if (columnGoes(table, column, labels)) out[column] = value;
    }
    return Object.keys(out).length === 0 ? null : out;
  }

  /** The labels of a collection or Single, when its plugin gave any. */
  function entityLabels(entity: OutgoingEntity): EntityLabels | undefined {
    const byKind =
      entity.kind === "collection"
        ? options.entities?.collections
        : options.entities?.singles;
    return byKind !== undefined && Object.hasOwn(byKind, entity.slug)
      ? byKind[entity.slug]
      : undefined;
  }

  function entry(
    entity: OutgoingEntity,
    values: OutgoingRow
  ): Record<string, unknown> | null {
    const labels = entityLabels(entity);
    // An entity nobody labelled is content, as an app's own collections are.
    if (labels === undefined) return { ...values };
    const kept: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(values)) {
      // What describes this site never goes to another, whatever its label.
      if (staysWithThisSite(key, labels)) continue;
      const label = entryValueLabel(labels, key);
      if (label === undefined) {
        warnField(entity, key);
        continue;
      }
      if (labelLeaves(label, profile, labels.keptInBackups === true)) {
        kept.push([key, value]);
      }
    }
    // Built from pairs, so a value keyed `__proto__` stays a value.
    return kept.length === 0 ? null : Object.fromEntries(kept);
  }

  function entryLeaves(entity: OutgoingEntity): boolean {
    const labels = entityLabels(entity);
    if (labels === undefined) return true;
    return labelLeaves(
      labels.label ?? "content",
      profile,
      labels.keptInBackups === true
    );
  }

  return {
    profile,
    row,
    entry,
    entryLeaves,
    rows(table, input) {
      const out: Record<string, unknown>[] = [];
      for (const each of input) {
        const kept = row(table, each);
        if (kept !== null) out.push(kept);
      }
      return out;
    },
    warnings: () => [...warned.values()],
  };
}
