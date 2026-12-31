/**
 * How the run path and the jobs operations reach the site's long-run record.
 *
 * A long operation's run is a row of the data platform's run record (`DataRuns`), the one record
 * every kind of long run keeps; nothing here stores a run of its own. A door that can start or
 * steer runs hands the run path this dependency, built from the site's one `dataRuns` service and
 * the door's own operation list, which says which long operation each run's kind is.
 *
 * @module operations/long/runs
 * @experimental
 */
import type { DataRuns, DataRunView } from "../../domains/data/runs/data-runs";
import type { ListedOperation } from "../list";

/**
 * The run record, as much of it as the run path and the jobs operations use.
 *
 * @experimental
 */
export type OperationRunRecord = Pick<
  DataRuns,
  | "start"
  | "get"
  | "list"
  | "cancel"
  | "resume"
  | "kindOf"
  | "maySteer"
  | "mayRead"
>;

/**
 * What a door hands the run path for long runs: the site's run record, and the operations of the
 * door's list, among which the long operation each run's kind names.
 *
 * @experimental
 */
export interface OperationRunsDependency {
  readonly record: OperationRunRecord;
  readonly operations: readonly ListedOperation[];
}

/**
 * What deciding who may follow a run reads of a door's runs: one run's kind, and the door's
 * operations. A door hands it before the site's services start, where the whole record is not
 * there yet.
 *
 * @experimental
 */
export interface OperationRunReads {
  /**
   * A run's kind, and, once the site's services have started, whether a
   * person may steer a run by its kind's own check: before they start no
   * kind is known, and the run asks it again with the whole record.
   */
  readonly record: Pick<OperationRunRecord, "kindOf"> &
    Partial<Pick<OperationRunRecord, "maySteer">>;
  readonly operations: readonly ListedOperation[];
}

/**
 * Which runs a person may follow: every run, or the runs of these kinds (the IDs of the long
 * operations they may run).
 *
 * @experimental
 */
export type FollowedRuns = "all" | readonly string[];

/**
 * What the run path gives the code of an operation that reads or steers runs: the record, the
 * long operation a run's kind names, the runs this person may follow, decided at the access step,
 * and whether they may read what one of a kind of its own made.
 *
 * @experimental
 */
export interface OperationRunsContext {
  readonly record: Pick<
    OperationRunRecord,
    "get" | "list" | "cancel" | "resume"
  >;
  /** The long operation whose ID is `kind`, where the door's list has one. */
  longOperation(kind: string): ListedOperation | undefined;
  /** Whether the person asking may read what `run` made, by its kind's own check. */
  mayRead(run: DataRunView): Promise<boolean>;
  readonly follows: FollowedRuns;
}

/** The long operation of `operations` whose ID is `kind`, or undefined where none is. */
export function longOperationOf(
  operations: readonly ListedOperation[],
  kind: string
): ListedOperation | undefined {
  return operations.find(op => op.long && op.id === kind);
}
