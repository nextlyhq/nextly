import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { and, asc, eq, gt } from "@nextlyhq/plugin-sdk/db";
import type { InferRow, PluginTransaction } from "@nextlyhq/plugin-sdk/schema";

import { usageMonthlyTable, usageTable } from "./tables";

/**
 * What a month's spend is read for: the whole site, one person, or one task
 * (its owner and name).
 */
export type SpendScope =
  | { readonly kind: "site" }
  | { readonly kind: "person"; readonly personId: string }
  | { readonly kind: "task"; readonly owner: string; readonly name: string };

/** A ledger row, as read. */
export type LedgerRowRead = InferRow<typeof usageTable>;
/** A monthly total, as read. */
export type MonthlyRowRead = InferRow<typeof usageMonthlyTable>;

/** Rows read at a time: a page small enough for any server's memory. */
const PAGE = 1_000;

/**
 * A whole number from a database's answer. PostgreSQL hands a `bigint`
 * column back as text, so each is read through this; null is zero, as an
 * unpriced run's cost counts.
 */
export function wholeNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint" || typeof value === "string") {
    return Number(value);
  }
  return 0;
}

/** A condition, as the plugin's database takes one in `where`. */
export type Condition = ReturnType<typeof eq>;

/** A column, as the plugin's database hands one from `table`. */
type Column = ReturnType<PluginTransaction["table"]>[string];

/** Every one of `conditions`: the first alone when it is the only one. */
export function allOf(first: Condition, ...rest: Condition[]): Condition {
  return and(first, ...rest) ?? first;
}

/** The conditions a scope narrows one of the two tables' rows to, in `month`. */
function scopeWhere(
  table: Record<"month" | "personId" | "taskOwner" | "taskName", Column>,
  month: string,
  scope: SpendScope
): Condition {
  switch (scope.kind) {
    case "site":
      return eq(table.month, month);
    case "person":
      return allOf(eq(table.month, month), eq(table.personId, scope.personId));
    case "task":
      return allOf(
        eq(table.month, month),
        eq(table.taskOwner, scope.owner),
        eq(table.taskName, scope.name)
      );
  }
}

/** What one month's read hands each row to: a ledger row, or a monthly total. */
export interface MonthVisitor {
  readonly row: (row: LedgerRowRead) => void;
  readonly total: (row: MonthlyRowRead) => void;
}

/**
 * Every ledger row and every monthly total of `month` in `scope`, in pages by
 * id, handed to `visit`. Both tables are read, inside one read-only snapshot,
 * so a month the clean-up is rolling into its totals reads the same whole
 * whichever of its rows have moved: a row is in the ledger or in a total,
 * never both and never neither.
 *
 * The one read of a month's usage: the usage route's totals, its CSV and
 * the spend counters' rebuild are each made from what it hands over. Sums
 * are made here, a page at a time, as the plugin's database offers counts
 * but no sums; a budget's spend is read from the counters instead.
 */
export async function readMonth(
  db: PluginContext["db"],
  month: string,
  scope: SpendScope,
  visit: MonthVisitor
): Promise<void> {
  await db.transaction(
    async tx => {
      await readMonthIn(tx, month, scope, visit);
    },
    { isolation: "snapshot" }
  );
}

/**
 * Each row `read` answers, a page at a time by id, handed to `visit`; `read`
 * is asked for the page after the last row's id, until a page comes back
 * short.
 */
async function eachPage<TRow extends { readonly id: string }>(
  read: (after: string | null) => Promise<TRow[]>,
  visit: (row: TRow) => void
): Promise<void> {
  for (let after: string | null = null; ; ) {
    const page = await read(after);
    for (const row of page) visit(row);
    if (!pageIsFull(page)) return;
    after = page[page.length - 1]?.id ?? null;
  }
}

/** What a page is read through: the plugin's database, or a transaction on it. */
type Reader = Pick<PluginTransaction, "select" | "table">;

/** One page of `month`'s ledger rows in `scope`, by id, after the row `after`. */
export function rowsPage(
  reader: Reader,
  month: string,
  scope: SpendScope,
  after: string | null
): Promise<LedgerRowRead[]> {
  const rows = reader.table(usageTable);
  const where = scopeWhere(rows, month, scope);
  return reader
    .select(usageTable)
    .where(after === null ? where : allOf(where, gt(rows.id, after)))
    .orderBy(asc(rows.id))
    .limit(PAGE)
    .all();
}

/** One page of `month`'s monthly totals in `scope`, by id, after the total `after`. */
export function totalsPage(
  reader: Reader,
  month: string,
  scope: SpendScope,
  after: string | null
): Promise<MonthlyRowRead[]> {
  const totals = reader.table(usageMonthlyTable);
  const where = scopeWhere(totals, month, scope);
  return reader
    .select(usageMonthlyTable)
    .where(after === null ? where : allOf(where, gt(totals.id, after)))
    .orderBy(asc(totals.id))
    .limit(PAGE)
    .all();
}

/** Whether a page came back full, so another may follow it. */
export function pageIsFull(page: readonly unknown[]): boolean {
  return page.length >= PAGE;
}

/**
 * {@link readMonth}'s reads, on a transaction the caller holds: its
 * snapshot's, or the counters' rebuild's, which must read the ledger after
 * locking the counters it sets.
 */
export async function readMonthIn(
  tx: PluginTransaction,
  month: string,
  scope: SpendScope,
  visit: MonthVisitor
): Promise<void> {
  await eachPage(after => rowsPage(tx, month, scope, after), visit.row);
  await eachPage(after => totalsPage(tx, month, scope, after), visit.total);
}

/** What a set of runs used and cost. Every cost is an estimate. */
export interface UsageTotals {
  runs: number;
  tokensIn: number;
  tokensOut: number;
  /** Micro-dollars; an unpriced run counts as nothing. */
  estimatedCostMicroUsd: number;
}

/** A breakdown's line: what its key's runs used. */
export type BreakdownLine<TKey> = TKey & UsageTotals;

/** One month's usage: its whole, and broken down four ways. */
export interface MonthTotals {
  readonly total: UsageTotals;
  readonly byTask: BreakdownLine<{ taskOwner: string; taskName: string }>[];
  readonly byPerson: BreakdownLine<{ personId: string | null }>[];
  readonly byModel: BreakdownLine<{
    provider: string | null;
    model: string | null;
  }>[];
  readonly byProvider: BreakdownLine<{ provider: string | null }>[];
}

/** A running breakdown, keyed by its key's JSON. */
class Breakdown<TKey extends object> {
  private readonly lines = new Map<string, BreakdownLine<TKey>>();

  add(key: TKey, used: UsageTotals): void {
    const id = JSON.stringify(key);
    const line = this.lines.get(id) ?? {
      ...key,
      runs: 0,
      tokensIn: 0,
      tokensOut: 0,
      estimatedCostMicroUsd: 0,
    };
    addTo(line, used);
    this.lines.set(id, line);
  }

  /** The lines, dearest first, then by key, so the order is stable. */
  list(): BreakdownLine<TKey>[] {
    return [...this.lines.entries()]
      .sort(
        ([a, left], [b, right]) =>
          right.estimatedCostMicroUsd - left.estimatedCostMicroUsd ||
          (a < b ? -1 : a > b ? 1 : 0)
      )
      .map(([, line]) => line);
  }
}

function addTo(into: UsageTotals, used: UsageTotals): void {
  into.runs += used.runs;
  into.tokensIn += used.tokensIn;
  into.tokensOut += used.tokensOut;
  into.estimatedCostMicroUsd += used.estimatedCostMicroUsd;
}

/** One row's group and what it used: a ledger row is one run. */
interface Grouped {
  readonly personId: string | null;
  readonly taskOwner: string;
  readonly taskName: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly used: UsageTotals;
}

/**
 * `month`'s usage, whole and by task, person, model and provider, from its
 * ledger rows and the monthly totals rows older than the months kept rolled
 * into. Every amount is an estimate.
 */
export async function monthTotals(
  db: PluginContext["db"],
  month: string
): Promise<MonthTotals> {
  const total: UsageTotals = {
    runs: 0,
    tokensIn: 0,
    tokensOut: 0,
    estimatedCostMicroUsd: 0,
  };
  const byTask = new Breakdown<{ taskOwner: string; taskName: string }>();
  const byPerson = new Breakdown<{ personId: string | null }>();
  const byModel = new Breakdown<{
    provider: string | null;
    model: string | null;
  }>();
  const byProvider = new Breakdown<{ provider: string | null }>();
  const add = (group: Grouped) => {
    addTo(total, group.used);
    byTask.add(
      { taskOwner: group.taskOwner, taskName: group.taskName },
      group.used
    );
    byPerson.add({ personId: group.personId }, group.used);
    byModel.add({ provider: group.provider, model: group.model }, group.used);
    byProvider.add({ provider: group.provider }, group.used);
  };
  await readMonth(
    db,
    month,
    { kind: "site" },
    {
      row: row =>
        add({
          ...row,
          used: {
            runs: 1,
            tokensIn: wholeNumber(row.tokensIn),
            tokensOut: wholeNumber(row.tokensOut),
            estimatedCostMicroUsd: wholeNumber(row.costMicroUsd),
          },
        }),
      total: row =>
        add({
          ...row,
          used: {
            runs: wholeNumber(row.runs),
            tokensIn: wholeNumber(row.tokensIn),
            tokensOut: wholeNumber(row.tokensOut),
            estimatedCostMicroUsd: wholeNumber(row.costMicroUsd),
          },
        }),
    }
  );
  return {
    total,
    byTask: byTask.list(),
    byPerson: byPerson.list(),
    byModel: byModel.list(),
    byProvider: byProvider.list(),
  };
}
