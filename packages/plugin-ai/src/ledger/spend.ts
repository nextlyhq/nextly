import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, desc, eq, increment, inArray } from "@nextlyhq/plugin-sdk/db";
import type { PluginTransaction } from "@nextlyhq/plugin-sdk/schema";

import { shiftMonth } from "./month";
import { spendTable, usageMonthlyTable, usageTable } from "./tables";
import {
  allOf,
  readMonth,
  readMonthIn,
  wholeNumber,
  type MonthVisitor,
  type SpendScope,
} from "./totals";

/**
 * Each month's running spend, by scope: what a budget check and the Inbox's
 * budget alerts read, in place of adding up the month's ledger. A counter is
 * kept with every ledger row, in the row's own transaction, under the row's
 * own `month`, so the two never disagree on which month a run belongs to;
 * the roll-up moves rows into monthly totals without changing a month's sum,
 * so it leaves the counters alone. They are worked out from the ledger, and
 * can be made again from it ({@link rebuildSpend}).
 */

type Db = PluginContext["db"];

/** A counter's scope as stored: `site`, `person:<id>` or `task:<owner>/<name>`. */
export function scopeKey(scope: SpendScope): string {
  switch (scope.kind) {
    case "site":
      return "site";
    case "person":
      return `person:${scope.personId}`;
    case "task":
      return `task:${scope.owner}/${scope.name}`;
  }
}

/**
 * The counters a run counts towards: the site's, its person's when it ran for
 * one (trusted server code runs for no one), and its task's.
 */
export function counterKeysOf(run: {
  readonly personId?: string | null;
  readonly taskOwner: string;
  readonly taskName: string;
}): string[] {
  const scopes: SpendScope[] = [
    { kind: "site" },
    ...(run.personId === null || run.personId === undefined
      ? []
      : [{ kind: "person" as const, personId: run.personId }]),
    { kind: "task", owner: run.taskOwner, name: run.taskName },
  ];
  return scopes.map(scopeKey);
}

/** Whether `month` has a counter for each of `keys`: the ones it has. */
async function countersPresent(
  db: Db,
  month: string,
  keys: readonly string[]
): Promise<Set<string>> {
  const table = db.table(spendTable);
  const rows = await db
    .select(spendTable)
    .where(allOf(eq(table.month, month), inArray(table.scope, [...keys])))
    .all();
  return new Set(rows.map(row => row.scope));
}

/**
 * Makes sure `month` has a counter, at zero, for each of `keys`, before the
 * transaction that adds to them. Two first runs of a month and scope both
 * try to add one; the unique key on month and scope keeps one, and the run
 * whose insert lost reads the winner's row and goes on. Done outside the
 * run's transaction because on PostgreSQL a failed insert ends the
 * transaction it is in. A counter added for a run that then fails stays at
 * zero, which counts nothing.
 */
export async function ensureCounters(
  db: Db,
  month: string,
  keys: readonly string[]
): Promise<void> {
  const present = await countersPresent(db, month, keys);
  for (const scope of keys.filter(key => !present.has(key))) {
    try {
      await db.insert(spendTable, {
        month,
        scope,
        runs: 0,
        costMicroUsd: 0,
      });
    } catch (insertFailed) {
      // Another run's insert took the unique key first: its row is the one.
      if (!(await countersPresent(db, month, [scope])).has(scope)) {
        throw insertFailed;
      }
    }
  }
}

/**
 * Adds one run costing `costMicroUsd` to each of `keys`' counters for
 * `month`, inside the transaction that writes the run's ledger row, each in
 * one statement so runs at once each count. Every counter is there
 * ({@link ensureCounters}), so each update changes one row; one that changes
 * none is refused, rolling the row back with it, rather than a run counted
 * nowhere.
 */
export async function addToCounters(
  tx: PluginTransaction,
  month: string,
  keys: readonly string[],
  costMicroUsd: number
): Promise<void> {
  const table = tx.table(spendTable);
  for (const scope of keys) {
    const changed = await tx
      .update(spendTable, {
        runs: increment(1),
        costMicroUsd: increment(costMicroUsd),
      })
      .where(allOf(eq(table.month, month), eq(table.scope, scope)));
    if (changed !== 1) {
      throw NextlyError.internal({
        logContext: { reason: "ai-spend-counter-missing", month },
      });
    }
  }
}

/**
 * This month's estimated spend for each of `scopes`, in micro-dollars, in
 * their order, from the counters: one read of at most as many rows as there
 * are scopes. A scope with no counter has spent nothing this month. The one
 * answer to "how much of a budget is used": the budget check, the Inbox's
 * budget alerts and the usage route's budgets all ask it here.
 */
export async function monthSpends(
  db: Db,
  month: string,
  scopes: readonly SpendScope[]
): Promise<number[]> {
  if (scopes.length === 0) return [];
  const keys = scopes.map(scopeKey);
  const table = db.table(spendTable);
  const rows = await db
    .select(spendTable)
    .where(allOf(eq(table.month, month), inArray(table.scope, keys)))
    .all();
  const spent = new Map(
    rows.map(row => [row.scope, wholeNumber(row.costMicroUsd)])
  );
  return keys.map(key => spent.get(key) ?? 0);
}

/** A counter's value: runs, and their estimated cost in micro-dollars. */
interface CounterValue {
  runs: number;
  costMicroUsd: number;
}

/**
 * A visitor adding each of a month's ledger rows and monthly totals into
 * `sums`, by counter: a run's unpriced cost counts as nothing, as it does in
 * the counters.
 */
function sumsInto(sums: Map<string, CounterValue>): MonthVisitor {
  const add = (
    run: {
      readonly personId: string | null;
      readonly taskOwner: string;
      readonly taskName: string;
    },
    runs: number,
    cost: unknown
  ) => {
    for (const key of counterKeysOf(run)) {
      const value = sums.get(key) ?? { runs: 0, costMicroUsd: 0 };
      value.runs += runs;
      value.costMicroUsd += wholeNumber(cost);
      sums.set(key, value);
    }
  };
  return {
    row: row => add(row, 1, row.costMicroUsd),
    total: row => add(row, wholeNumber(row.runs), row.costMicroUsd),
  };
}

/**
 * Makes `month`'s counters again from its ledger rows and the monthly
 * totals older rows were rolled into. The counters to set are made first,
 * then, in one transaction, locked and set from a read of the ledger made
 * after the lock: a run that commits before the lock is in the read, and
 * one still writing waits for the lock and adds to the value set. A counter
 * no run of the month counts towards any more is set to zero.
 */
async function rebuildMonthSpend(db: Db, month: string): Promise<void> {
  const seen = new Map<string, CounterValue>();
  await readMonth(db, month, { kind: "site" }, sumsInto(seen));
  await ensureCounters(db, month, [...seen.keys()]);
  await db.transaction(async tx => {
    const table = tx.table(spendTable);
    const counters = await tx
      .select(spendTable)
      .where(eq(table.month, month))
      .lock("update")
      .all();
    const sums = new Map<string, CounterValue>();
    await readMonthIn(tx, month, { kind: "site" }, sumsInto(sums));
    for (const counter of counters) {
      const value = sums.get(counter.scope) ?? { runs: 0, costMicroUsd: 0 };
      await tx
        .update(spendTable, {
          runs: value.runs,
          costMicroUsd: value.costMicroUsd,
        })
        .where(eq(table.id, counter.id));
    }
  });
}

/** The earliest and latest month any of the ledger's tables holds, or null when none holds one. */
async function monthsHeld(
  db: Db
): Promise<{ first: string; last: string } | null> {
  const months: string[] = [];
  for (const table of [usageTable, usageMonthlyTable, spendTable]) {
    const columns = db.table(table);
    for (const order of [asc, desc]) {
      const row = await db
        .select(table)
        .orderBy(order(columns.month))
        .limit(1)
        .first();
      if (row !== null) months.push(row.month);
    }
  }
  if (months.length === 0) return null;
  months.sort();
  return { first: months[0] ?? "", last: months[months.length - 1] ?? "" };
}

/**
 * Makes the spend counters again from the ledger: for `month`, or for every
 * month the ledger's tables hold. For when they may no longer agree with it:
 * after a site's data is imported or restored, which writes no run through
 * the ledger, or by hand.
 */
export async function rebuildSpend(db: Db, month?: string): Promise<void> {
  if (month !== undefined) {
    await rebuildMonthSpend(db, month);
    return;
  }
  const held = await monthsHeld(db);
  if (held === null) return;
  for (let each = held.first; each <= held.last; each = shiftMonth(each, 1)) {
    await rebuildMonthSpend(db, each);
  }
}
