import { createHash } from "node:crypto";

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  asc,
  desc,
  eq,
  increment,
  inArray,
  like,
} from "@nextlyhq/plugin-sdk/db";
import type { PluginTransaction } from "@nextlyhq/plugin-sdk/schema";

import { shiftMonth } from "./month";
import { oldestKeptMonth } from "./rollup";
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

/** What a person's counter's scope starts with, before the person's id. */
const PERSON = "person:";

/**
 * A counter's scope as stored: `site`, `person:<id>`, or `task:` and a
 * SHA-256 of the task's owner and name as a JSON pair. Hashed, so a name
 * holding a "/" (or anything else) can't spell another task's scope, and
 * every task's scope has one length, which the column fits.
 */
export function scopeKey(scope: SpendScope): string {
  switch (scope.kind) {
    case "site":
      return "site";
    case "person":
      return `${PERSON}${scope.personId}`;
    case "task":
      return `task:${createHash("sha256")
        .update(JSON.stringify([scope.owner, scope.name]))
        .digest("hex")}`;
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

/** Of `keys`, the ones `month` has a counter for, read through `reader`. */
async function countersPresent(
  reader: Pick<PluginTransaction, "select" | "table">,
  month: string,
  keys: readonly string[]
): Promise<Set<string>> {
  const table = reader.table(spendTable);
  const rows = await reader
    .select(spendTable)
    .where(allOf(eq(table.month, month), inArray(table.scope, [...keys])))
    .all();
  return new Set(rows.map(row => row.scope));
}

/**
 * Makes sure `month` has a counter, at zero, for each of `keys`, before the
 * transaction that adds to them: read in a transaction, and each missing
 * one added in a transaction of its own. In transactions, because on
 * SQLite's one connection a statement made outside one while another flow's
 * is open runs inside that one, and is undone if it rolls back; a
 * transaction waits its turn behind it instead. Not the run's, because on
 * PostgreSQL a failed insert ends the transaction it is in.
 *
 * One counter to a transaction, so two first runs of a month race for one
 * key at a time: the unique key on month and scope keeps one row, and the
 * run whose insert lost tries once more, finding the winner's committed row.
 * A counter added for a run that then fails stays at zero, which counts
 * nothing.
 */
export async function ensureCounters(
  db: Db,
  month: string,
  keys: readonly string[]
): Promise<void> {
  const present = await db.transaction(tx => countersPresent(tx, month, keys));
  for (const scope of keys.filter(key => !present.has(key))) {
    const add = () =>
      db.transaction(async tx => {
        if ((await countersPresent(tx, month, [scope])).has(scope)) return;
        await tx.insert(spendTable, {
          month,
          scope,
          runs: 0,
          costMicroUsd: 0,
        });
      });
    try {
      await add();
    } catch {
      // Another run's insert took the unique key first: its row is the
      // one, and the second try reads it. Any other failure fails it too.
      await add();
    }
  }
}

/**
 * The order every transaction that locks more than one of a month's counters
 * takes them in: a run's add and a rebuild alike, so two transactions never
 * each hold a counter the other waits for. Their scopes sorted here, in the
 * code, never by the database: a locking read's ORDER BY sorts the rows it
 * has already locked, in whatever order it read them, and a collation can
 * order two scopes otherwise.
 */
function inLockOrder(scopes: Iterable<string>): string[] {
  return [...scopes].sort();
}

/**
 * Adds one run costing `costMicroUsd` to each of `keys`' counters for
 * `month`, inside the transaction that writes the run's ledger row, each in
 * one statement so runs at once each count. Every counter is there
 * ({@link ensureCounters}), so each update changes one row; one that changes
 * none is refused, rolling the row back with it, rather than a run counted
 * nowhere.
 *
 * The counters are taken {@link inLockOrder}, the order the rebuild locks
 * them in too. Answers each counter's cost after this run's add, read under
 * the lock the add took: runs at once see one another's adds in turn, so
 * exactly one of them sees a mark crossed.
 */
export async function addToCounters(
  tx: PluginTransaction,
  month: string,
  keys: readonly string[],
  costMicroUsd: number
): Promise<Map<string, number>> {
  const table = tx.table(spendTable);
  const after = new Map<string, number>();
  for (const scope of inLockOrder(keys)) {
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
    const held = await tx
      .select(spendTable)
      .where(allOf(eq(table.month, month), eq(table.scope, scope)))
      .lock("update")
      .first();
    after.set(scope, wholeNumber(held?.costMicroUsd));
  }
  return after;
}

/**
 * The people with a counter in `month`, by id, read from the person
 * counters: who a per-person budget can have alerts for that month.
 */
export async function personIdsOf(db: Db, month: string): Promise<string[]> {
  const table = db.table(spendTable);
  const rows = await db
    .select(spendTable)
    .where(allOf(eq(table.month, month), like(table.scope, `${PERSON}%`)))
    .all();
  return rows.map(row => row.scope.slice(PERSON.length));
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
 * Sets every counter of `month` held, in one transaction, to what `sums`
 * answers for it, read with the locks held; a counter no run of the month
 * counts towards any more is set to zero.
 *
 * Each counter is locked by a statement of its own, {@link inLockOrder}, as
 * a run's add takes them. One locking read of the whole month takes its
 * locks in the order the database reads the rows, which its ORDER BY does
 * not decide: on MySQL, once a month holds about ten counters, or after rows
 * were deleted, that read goes through the table by id, so by when each
 * counter was made. A rebuild then held `site` and waited for `person:…`
 * while a run held `person:…` and waited for `site`, and InnoDB ended the
 * rebuild as a deadlock. A run's lock is one statement on one scope, so a
 * rebuild's is too: then the code alone decides the order.
 *
 * The scopes are listed first, by a read of its own transaction: inside the
 * locking one, on MySQL, a plain read fixes the snapshot every later plain
 * read sees, so the ledger would be read from before the locks and a run
 * committed while the rebuild waited for its counter would be overwritten
 * uncounted. A scope listed whose counter is gone by its turn is passed
 * over. A counter made after the list is left as it is: a run made it at zero
 * and adds to it, and the rebuild's own {@link ensureCounters} has already
 * made every counter the ledger's rows count towards.
 */
async function setCounters(
  db: Db,
  month: string,
  sums: (tx: PluginTransaction) => Promise<Map<string, CounterValue>>
): Promise<void> {
  const listed = await db.transaction(tx =>
    tx
      .select(spendTable)
      .where(eq(tx.table(spendTable).month, month))
      .all()
  );
  await db.transaction(async tx => {
    const table = tx.table(spendTable);
    const counters: (typeof listed)[number][] = [];
    for (const scope of inLockOrder(listed.map(row => row.scope))) {
      const counter = await tx
        .select(spendTable)
        .where(allOf(eq(table.month, month), eq(table.scope, scope)))
        .lock("update")
        .first();
      if (counter !== null) counters.push(counter);
    }
    const values = await sums(tx);
    for (const counter of counters) {
      const value = values.get(counter.scope) ?? { runs: 0, costMicroUsd: 0 };
      await tx
        .update(spendTable, {
          runs: value.runs,
          costMicroUsd: value.costMicroUsd,
        })
        .where(eq(table.id, counter.id));
    }
  });
}

/**
 * Makes `month`'s counters again from its ledger rows and the monthly
 * totals older rows were rolled into; `now` says which months are kept.
 *
 * A month still kept is one runs write to and the roll-up never touches: its
 * counters are locked, then the ledger read after the lock, in the same
 * transaction, so a run that committed before the lock is in the read and
 * one still writing waits for the lock and adds to the value set. A month
 * older than the months kept is one no run writes to, and the roll-up may be
 * moving its rows into totals: it is read in one snapshot, rows and totals
 * together, so a row is counted once whether it has moved or not, and then
 * set.
 */
async function rebuildMonthSpend(
  db: Db,
  month: string,
  now: Date
): Promise<void> {
  const snapshot = new Map<string, CounterValue>();
  await readMonth(db, month, sumsInto(snapshot));
  await ensureCounters(db, month, [...snapshot.keys()]);
  if (month < oldestKeptMonth(now)) {
    await setCounters(db, month, () => Promise.resolve(snapshot));
    return;
  }
  await setCounters(db, month, async tx => {
    const sums = new Map<string, CounterValue>();
    await readMonthIn(tx, month, sumsInto(sums));
    return sums;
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
export async function rebuildSpend(
  db: Db,
  month?: string,
  now: Date = new Date()
): Promise<void> {
  if (month !== undefined) {
    await rebuildMonthSpend(db, month, now);
    return;
  }
  const held = await monthsHeld(db);
  if (held === null) return;
  for (let each = held.first; each <= held.last; each = shiftMonth(each, 1)) {
    await rebuildMonthSpend(db, each, now);
  }
}
