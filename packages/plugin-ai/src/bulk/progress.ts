import type { BudgetNamed } from "../pipeline/errors";

import type { FailedEntries, JobPosition, PutBack, RowEntry } from "./job";
import type { RunTally } from "./ledger";
import { TOO_LONG } from "./words";

/** How many failures alike in a row pause a job, their entries put back. */
export const FAILURES_IN_A_ROW = 5;

/** What came of one entry, for the job's count. */
export type EntrySettled =
  | { readonly end: "done"; readonly cached: boolean }
  | {
      readonly end: "failed";
      readonly code: string;
      /**
       * Whether it may be no fault of the entry's, so that several in a row
       * say something of what they all met: the provider, or a budget's end.
       */
      readonly inARow: boolean;
      /** Whether a model answered all the same, so the provider is there. */
      readonly answered: boolean;
      /** Whether that answer's cost is known to nobody. */
      readonly unpriced: boolean;
    };

/** The job's ledger as it now stands. */
interface Spent {
  readonly tally: RunTally;
  readonly costMicroUsd: number;
}

/**
 * The entry whose turn it is, by its place in the list, or null once none is
 * left: the first not begun, then those put back, so that entries which fail
 * every time never keep the others from their turn.
 */
export function entryNow(position: JobPosition, total: number): number | null {
  return position.next < total
    ? position.next
    : (position.again[0]?.index ?? null);
}

/** The entry `index`, whose turn it is, as it is put back: with how it failed before. */
function turnOf({ next, again }: JobPosition, index: number): PutBack {
  return (index === next ? undefined : again[0]) ?? { index, failed: null };
}

/** How many entries failed, of every kind. */
export function failedCount({ failed }: Pick<JobPosition, "failed">): number {
  return Object.values(failed).reduce((sum, each) => sum + each.entries, 0);
}

/** `failed` with `entry` in it, or taken out of it (`by` -1); a code with none left goes. */
function withFailed(
  failed: FailedEntries,
  { code, costMicroUsd, unpriced }: Omit<RowEntry, "index">,
  by: 1 | -1
): FailedEntries {
  const held = failed[code] ?? { entries: 0, costMicroUsd: 0, unpriced: 0 };
  const { [code]: _was, ...others } = failed;
  const now = {
    entries: held.entries + by,
    costMicroUsd: held.costMicroUsd + by * costMicroUsd,
    unpriced: held.unpriced + by * unpriced,
  };
  return now.entries > 0 ? { ...others, [code]: now } : others;
}

/** The position once the entry `index`, whose turn it was, is taken off what is to come. */
function past(position: JobPosition, index: number, spent: Spent): JobPosition {
  const taken =
    index === position.next
      ? { next: index + 1 }
      : { again: position.again.slice(1) };
  return { ...position, ...taken, ...spent };
}

/** Whether two failures are of what both met: the provider, or a budget's end. */
const alike = (a: string, b: string): boolean =>
  (a === TOO_LONG) === (b === TOO_LONG);

/**
 * The position once the entry `index` came to `settled`, with the job's
 * ledger as it now stands (`spent`). What the entry cost is what the ledger
 * gained since the last save, so money a lost step spent is counted too.
 *
 * Failures that may be no fault of their entries are kept aside while they
 * come in a row, all of the provider or all of a budget near its end. Fewer
 * than {@link FAILURES_IN_A_ROW} are failures of their entries. That many
 * pause the job: `pause` is true, and those entries are put back behind the
 * others, since nothing need be wrong with them. One that then fails alike a
 * second time is a failure of its own, and joins no row. A saved answer, or a
 * refusal before the provider was asked, says nothing of either and leaves the
 * row as it is.
 */
export function afterEntry(
  position: JobPosition,
  index: number,
  settled: EntrySettled,
  spent: Spent
): { readonly position: JobPosition; readonly pause: boolean } {
  const at = past(position, index, spent);
  if (settled.end === "done") {
    return {
      position: {
        ...at,
        done: at.done + 1,
        cached: at.cached + (settled.cached ? 1 : 0),
        row: settled.cached ? at.row : [],
      },
      pause: false,
    };
  }
  const { code, inARow, answered, unpriced } = settled;
  const entry: RowEntry = {
    index,
    code,
    costMicroUsd: Math.max(0, spent.costMicroUsd - position.costMicroUsd),
    unpriced: unpriced ? 1 : 0,
  };
  const failed = withFailed(at.failed, entry, 1);
  const { failed: before } = turnOf(position, index);
  if (!inARow || (before !== null && alike(before, code))) {
    return {
      position: { ...at, failed, row: answered ? [] : at.row },
      pause: false,
    };
  }
  const row = [...at.row.filter(each => alike(each.code, code)), entry];
  if (row.length < FAILURES_IN_A_ROW) {
    return { position: { ...at, failed, row }, pause: false };
  }
  return {
    position: {
      ...at,
      failed: row.reduce((rest, each) => withFailed(rest, each, -1), failed),
      again: [
        ...at.again,
        ...row.map(each => ({ index: each.index, failed: each.code })),
      ],
      row: [],
    },
    pause: true,
  };
}

/**
 * The position once the entry `index` was passed over because `budget` has no
 * room: those after it may have a saved answer, which costs nothing. It is
 * neither done nor failed, and is still to do.
 */
export function heldBack(
  position: JobPosition,
  index: number,
  budget: BudgetNamed,
  spent: Spent
): JobPosition {
  return {
    ...past(position, index, spent),
    held: [...position.held, turnOf(position, index)],
    heldFor: budget,
  };
}

/** The position with the entries passed over to be run again. */
export function heldPutBack(position: JobPosition): JobPosition {
  return {
    ...position,
    again: [...position.again, ...position.held],
    held: [],
    heldFor: null,
  };
}
