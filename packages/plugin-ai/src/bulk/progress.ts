import type { FailedEntries, JobPosition } from "./job";

/** How many failures of the provider in a row pause a job. */
export const OUTAGE_FAILURES = 5;

/** What came of one entry, for the job's count. */
export type EntrySettled =
  | { readonly end: "done"; readonly cached: boolean }
  | {
      readonly end: "failed";
      readonly code: string;
      /** Whether the provider failed, rather than anything about the entry. */
      readonly byProvider: boolean;
      /** Whether a model answered all the same, so the provider is there. */
      readonly answered: boolean;
    };

/** The entry whose turn it is, by its place in the list, or null once none is left. */
export function entryNow(position: JobPosition, total: number): number | null {
  const index = position.again[0] ?? position.next;
  return index < total ? index : null;
}

/** How many entries failed, of every kind. */
export function failedCount({ failed }: Pick<JobPosition, "failed">): number {
  return Object.values(failed).reduce((sum, each) => sum + each.entries, 0);
}

/** `failed` with `entries` more (or fewer) under `code`; a code with none left goes. */
function withFailed(
  failed: FailedEntries,
  code: string,
  entries: number,
  costMicroUsd: number
): FailedEntries {
  const held = failed[code] ?? { entries: 0, costMicroUsd: 0 };
  const { [code]: _was, ...others } = failed;
  const now = {
    entries: held.entries + entries,
    costMicroUsd: held.costMicroUsd + costMicroUsd,
  };
  return now.entries > 0 ? { ...others, [code]: now } : others;
}

/**
 * The position once the entry `index` came to `settled`, with the job's
 * ledger as it now stands (`spent`). What the entry cost is what the ledger
 * gained since the last save, so money a lost step spent is counted too.
 *
 * Failures of the provider are kept aside while they come in a row. Fewer
 * than {@link OUTAGE_FAILURES} are failures of their entries. That many are an
 * outage: `outage` is true, and those entries are put back to be run again,
 * since nothing was wrong with them. A saved answer, or a refusal before the
 * provider was asked, says nothing of the provider and leaves the row as it is.
 */
export function afterEntry(
  position: JobPosition,
  index: number,
  settled: EntrySettled,
  spent: { readonly runs: number; readonly costMicroUsd: number }
): { readonly position: JobPosition; readonly outage: boolean } {
  const taken =
    position.again.length > 0
      ? { again: position.again.slice(1) }
      : { next: position.next + 1 };
  const at: JobPosition = { ...position, ...taken, ...spent };
  const costMicroUsd = Math.max(0, spent.costMicroUsd - position.costMicroUsd);
  if (settled.end === "done") {
    return {
      position: {
        ...at,
        done: at.done + 1,
        cached: at.cached + (settled.cached ? 1 : 0),
        outage: settled.cached ? at.outage : [],
      },
      outage: false,
    };
  }
  const { code, byProvider, answered } = settled;
  const failed = withFailed(at.failed, code, 1, costMicroUsd);
  if (!byProvider) {
    return {
      position: { ...at, failed, outage: answered ? [] : at.outage },
      outage: false,
    };
  }
  const outage = [...at.outage, { index, code, costMicroUsd }];
  if (outage.length < OUTAGE_FAILURES) {
    return { position: { ...at, failed, outage }, outage: false };
  }
  return {
    position: {
      ...at,
      failed: outage.reduce(
        (left, each) => withFailed(left, each.code, -1, -each.costMicroUsd),
        failed
      ),
      again: [...outage.map(each => each.index), ...at.again],
      outage: [],
    },
    outage: true,
  };
}
