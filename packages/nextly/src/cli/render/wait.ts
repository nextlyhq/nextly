/**
 * What a person reads while the command line waits for a background run, and how they stop
 * waiting.
 *
 * Progress goes to standard error, one line each time the run moves, so standard output keeps
 * only the result (or the one JSON document). Ctrl+C stops the wait and never the run: the command
 * prints the two commands that check and cancel it and ends with 130, the status of a command
 * interrupted by Ctrl+C. Cancelling is always its own command.
 *
 * @module cli/render/wait
 * @experimental
 */
import {
  countsByName,
  type RunCounts,
} from "../../domains/data/runs/run-kinds";
import type { DataRunRow } from "../../domains/data/runs/runs-repository";

/** The exit code of a wait the person stopped with Ctrl+C: 128 + SIGINT. */
export const DETACHED_EXIT_CODE = 130;

function formatCounts(counts: RunCounts | null): string {
  if (counts === null) return "";
  const number = (n: number) => n.toLocaleString("en-US");
  // In name order: the stored order differs between dialects.
  return countsByName(counts)
    .map(([name, { done, total }]) =>
      total === null
        ? `${name} ${number(done)}`
        : `${name} ${number(done)} of ${number(total)}`
    )
    .join(", ");
}

/** One line of progress: the stage, then each count as done of total. */
export function progressLine(
  run: Pick<DataRunRow, "stage" | "state" | "counts">
): string {
  const counts = formatCounts(run.counts);
  return counts === ""
    ? (run.stage ?? run.state)
    : `${run.stage ?? run.state}: ${counts}`;
}

/**
 * What a person reads once they stop waiting for the run `id`: that it goes on, and the two
 * commands that check and cancel it.
 */
export function detachedLines(id: string): string[] {
  return [
    `Stopped waiting. Run ${id} goes on in the background.`,
    `  Check it:  nextly jobs get ${id}`,
    `  Cancel it: nextly jobs cancel ${id}`,
  ];
}

/**
 * What a person reads of a background run started and not waited for: its ID, and how to follow
 * it, on the saved site `site` where it was started there. For a single run and for each command
 * of a plan that started one.
 *
 * @experimental
 */
export function startedLines(id: string, site: string | undefined): string[] {
  const where = site === undefined ? "" : ` --site ${site}`;
  return [
    `Runs in the background as ${id}.`,
    `  Check it:  nextly jobs get ${id}${where}`,
    `  Cancel it: nextly jobs cancel ${id}${where}`,
  ];
}

/** A wait the person can stop with Ctrl+C: its signal, and how to stop listening. */
export interface InterruptibleWait {
  readonly signal: AbortSignal;
  /** Stops listening for Ctrl+C, giving the process its own handling back. */
  release(): void;
}

/**
 * Listens for Ctrl+C (`SIGINT`) on `process` while a run is waited for, turning it into an abort
 * of the returned signal rather than the end of the process, so the command can say how to follow
 * the run before it ends. A second Ctrl+C is taken the same way: the first has already asked.
 */
export function interruptibleWait(
  target: Pick<NodeJS.Process, "on" | "off"> = process
): InterruptibleWait {
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  target.on("SIGINT", onInterrupt);
  return {
    signal: controller.signal,
    release: () => {
      target.off("SIGINT", onInterrupt);
    },
  };
}
