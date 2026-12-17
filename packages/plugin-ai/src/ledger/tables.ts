import { NextlyError } from "@nextlyhq/plugin-sdk";
import type {
  ColumnBuilder,
  TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

import { AI_TABLES } from "../schema/tables";

/**
 * The ledger's two tables, typed, from the package's own definitions in
 * `AI_TABLES`: the ledger reads and writes the very tables a migration made,
 * and the types it writes them with are the shapes declared below. Each
 * shape is checked against the table's definition when this module loads
 * (every column's key, kind and whether it may be empty), so a table changed
 * without its shape here stops the package at its start, rather than the
 * ledger writing a row the table no longer takes.
 */

/** A column's kind and whether it may be empty, as the definition resolves it. */
type ColumnShape = readonly [
  kind: "varchar" | "timestamp" | "integer" | "bigint",
  nullable: boolean,
];

/** What a column of `kind` holds, as `ctx.db` reads and writes it. */
type ValueOfKind<TKind> = TKind extends "timestamp"
  ? Date
  : TKind extends "integer" | "bigint"
    ? number
    : string;

/**
 * A table's columns as the SDK types them, from its shape: each a column of
 * its kind's value, empty where the shape says so, and `id` the generated
 * UUIDv7 key `ctx.db` fills on insert.
 */
type ColumnsOf<TShape extends Record<string, ColumnShape>> = {
  readonly [K in keyof TShape]: K extends "id"
    ? ColumnBuilder<string, false, false> & { readonly generated: "uuidv7" }
    : ColumnBuilder<ValueOfKind<TShape[K][0]>, TShape[K][1], false>;
};

/** The ledger's columns: one row per run, for cost and attribution only. */
type UsageShape = {
  readonly id: readonly ["varchar", false];
  readonly at: readonly ["timestamp", false];
  readonly month: readonly ["varchar", false];
  readonly taskOwner: readonly ["varchar", false];
  readonly taskName: readonly ["varchar", false];
  readonly taskVersion: readonly ["integer", true];
  readonly provider: readonly ["varchar", true];
  readonly model: readonly ["varchar", true];
  readonly role: readonly ["varchar", false];
  readonly tokensIn: readonly ["integer", false];
  readonly tokensOut: readonly ["integer", false];
  readonly costMicroUsd: readonly ["bigint", true];
  readonly personId: readonly ["varchar", true];
  readonly agentId: readonly ["varchar", true];
  readonly startedBy: readonly ["varchar", false];
  readonly jobId: readonly ["varchar", true];
  readonly result: readonly ["varchar", false];
};

// The same shape as a value, checked against the table at load; its type
// makes the two say the same.
const USAGE_SHAPE: UsageShape = {
  id: ["varchar", false],
  at: ["timestamp", false],
  month: ["varchar", false],
  taskOwner: ["varchar", false],
  taskName: ["varchar", false],
  taskVersion: ["integer", true],
  provider: ["varchar", true],
  model: ["varchar", true],
  role: ["varchar", false],
  tokensIn: ["integer", false],
  tokensOut: ["integer", false],
  costMicroUsd: ["bigint", true],
  personId: ["varchar", true],
  agentId: ["varchar", true],
  startedBy: ["varchar", false],
  jobId: ["varchar", true],
  result: ["varchar", false],
};

/** The monthly totals' columns: one row per month, person, task, provider and model. */
type UsageMonthlyShape = {
  readonly id: readonly ["varchar", false];
  readonly month: readonly ["varchar", false];
  readonly personId: readonly ["varchar", true];
  readonly taskOwner: readonly ["varchar", false];
  readonly taskName: readonly ["varchar", false];
  readonly provider: readonly ["varchar", true];
  readonly model: readonly ["varchar", true];
  readonly runs: readonly ["integer", false];
  readonly tokensIn: readonly ["bigint", false];
  readonly tokensOut: readonly ["bigint", false];
  readonly costMicroUsd: readonly ["bigint", false];
};

// The same shape as a value, checked against the table at load; its type
// makes the two say the same.
const USAGE_MONTHLY_SHAPE: UsageMonthlyShape = {
  id: ["varchar", false],
  month: ["varchar", false],
  personId: ["varchar", true],
  taskOwner: ["varchar", false],
  taskName: ["varchar", false],
  provider: ["varchar", true],
  model: ["varchar", true],
  runs: ["integer", false],
  tokensIn: ["bigint", false],
  tokensOut: ["bigint", false],
  costMicroUsd: ["bigint", false],
};

/** The ledger table's columns, typed. */
export type UsageColumns = ColumnsOf<UsageShape>;
/** The monthly totals table's columns, typed. */
export type UsageMonthlyColumns = ColumnsOf<UsageMonthlyShape>;

/** Whether `table` has exactly the columns `shape` declares. */
function hasShape(
  table: TableDefinition,
  shape: Record<string, ColumnShape>
): boolean {
  const declared = Object.entries(shape);
  return (
    table.columns.length === declared.length &&
    declared.every(([key, [kind, nullable]]) =>
      table.columns.some(
        column =>
          column.key === key &&
          column.kind === kind &&
          column.nullable === nullable
      )
    )
  );
}

/** Whether `table` is the package's table `name`, with the columns `shape` declares. */
function isTable<
  TName extends string,
  TShape extends Record<string, ColumnShape>,
>(
  table: TableDefinition,
  name: TName,
  shape: TShape
): table is TableDefinition<TName, ColumnsOf<TShape>> {
  return table.name === name && hasShape(table, shape);
}

/**
 * The package's table `name`, typed by `shape`; refused when the package has
 * no such table or its columns differ from the shape.
 */
function tableNamed<
  TName extends string,
  TShape extends Record<string, ColumnShape>,
>(name: TName, shape: TShape): TableDefinition<TName, ColumnsOf<TShape>> {
  for (const table of AI_TABLES) {
    if (isTable(table, name, shape)) return table;
  }
  throw NextlyError.internal({
    logContext: { reason: "ai-ledger-table-shape-differs", table: name },
  });
}

/** The ledger: one row per run that spent or could have spent. */
export const usageTable: TableDefinition<"usage", UsageColumns> = tableNamed(
  "usage",
  USAGE_SHAPE
);

/** The ledger's monthly totals, which rows older than the months kept roll into. */
export const usageMonthlyTable: TableDefinition<
  "usage_monthly",
  UsageMonthlyColumns
> = tableNamed("usage_monthly", USAGE_MONTHLY_SHAPE);
