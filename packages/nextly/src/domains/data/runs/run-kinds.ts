/**
 * Run kinds: what a kind of long data run declares, and looking one up.
 *
 * A run kind (a backup, an import, a data copy) is the code; a run is one
 * row in `nextly_data_runs` naming its kind, input and position. Keeping the
 * two apart is what lets one step runner take every kind's steps, on the
 * site's jobs runner or in the CLI's own process.
 *
 * ## The step contract
 *
 * A kind does its work in steps. Each step starts from the run's stored
 * position, does a bounded piece of work, and returns the next position. The
 * runner then commits, in ONE transaction, the step's database writes (its
 * `write`) and the new position. So:
 *
 * - A step that stops part-way (a timeout, a crash, a redeploy) committed
 *   nothing, and the next pass redoes it whole from the stored position.
 *   Nothing is skipped, and nothing it wrote to the database is written twice.
 * - Work outside the database (a file put in storage) is not in that
 *   transaction, so a kind keeps it safe to do again: the same bytes under
 *   the same key on every attempt (bytes worked out from the input and the
 *   position alone, or named by their content hash), so a redone step
 *   overwrites the same object rather than adding a second one; or, for
 *   bytes that can differ between attempts, a key unique to the attempt
 *   (`runnerId`) that the step's saved position names. A runner that went
 *   quiet part-way through a step can still finish it after another took the
 *   run over: the fence refuses its save, but only such keys keep its object
 *   from replacing the one the other runner's save names.
 * - A step should end by `stepDeadline`. The runner cannot interrupt a step;
 *   it only decides whether to start the next one, so a step that ignores the
 *   deadline can outlast the host's time limit and be cut off, and is then
 *   redone from its position on the next pass.
 *
 * Reads happen in the step itself; only `write` runs in the transaction, so
 * a step that spends seconds moving bytes holds no transaction while it does.
 *
 * @module domains/data/runs/run-kinds
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { JsonValue } from "../../../direct-api/types/jobs";
import { NextlyError } from "../../../errors";
import { MAX_PORTABLE_KEY_LENGTH } from "../../jobs/portable-key";

/**
 * A run's input, position or result: a JSON object, which the record stores
 * and gives back unchanged. Not a bare scalar, for the reason a job's input
 * is not: a string that happens to be JSON text would come back parsed.
 */
export type RunJson = { [key: string]: JsonValue };

/**
 * Done and total of each thing a run counts, by name (`entries`, `media`).
 *
 * The order of the names is not kept: PostgreSQL's `jsonb` and MySQL's JSON
 * hand an object's keys back in an order of their own, shorter first. Read
 * them through {@link countsByName}, so every dialect shows them alike.
 */
export type RunCounts = Record<string, { done: number; total: number | null }>;

/** A run's counts in name order: the same on every dialect. */
export function countsByName(
  counts: RunCounts
): Array<[name: string, count: RunCounts[string]]> {
  return Object.entries(counts).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
}

/** Where a new run starts, worked out from its input when it is created. */
export interface RunStart<TPosition extends RunJson> {
  position: TPosition;
  stage: string;
  counts: RunCounts;
}

/** What a step is told. */
export interface RunStepContext<
  TInput extends RunJson,
  TPosition extends RunJson,
> {
  runId: string;
  /**
   * Who takes this step: unique to this execution of it. Work outside the
   * database whose bytes can differ between attempts is keyed on it (see the
   * module note).
   */
  runnerId: string;
  input: TInput;
  /** Where this step starts: the position the last saved step returned. */
  position: TPosition;
  /** Steps saved before this one. */
  step: number;
  /** The instant by which this step should have ended its work. */
  stepDeadline: Date;
  now: Date;
}

/** What a step returns. */
export interface RunStepOutcome<TPosition extends RunJson> {
  /** Where the next step starts. */
  position: TPosition;
  stage: string;
  counts: RunCounts;
  /**
   * The step's database writes. Run in the same transaction that saves the
   * new position, so the two commit together or not at all.
   */
  write?: (tx: TransactionContext) => Promise<void>;
  /** Set on the last step: the run is done, with this result. */
  finished?: { result: RunJson };
}

/** A kind of long data run. */
export interface RunKind<
  TInput extends RunJson = RunJson,
  TPosition extends RunJson = RunJson,
> {
  kind: string;
  /** Where a run starts. Called once, when the run is created. */
  start(
    input: TInput,
    context: { runId: string; now: Date }
  ): Promise<RunStart<TPosition>>;
  /** One bounded piece of the work. See the module note. */
  step(
    context: RunStepContext<TInput, TPosition>
  ): Promise<RunStepOutcome<TPosition>>;
}

/**
 * Any run kind, whatever its input and position: what the registry holds.
 * `start` and `step` are methods, so a typed kind fits without a cast, as a
 * typed job fits a job list; only the runner calls them, with the input and
 * position stored for that kind.
 */
export interface AnyRunKind {
  kind: string;
  start(
    input: RunJson,
    context: { runId: string; now: Date }
  ): Promise<RunStart<RunJson>>;
  step(
    context: RunStepContext<RunJson, RunJson>
  ): Promise<RunStepOutcome<RunJson>>;
}

/**
 * The one place a kind name is checked: not blank, and short enough for the
 * MySQL column that stores it.
 */
function normalizeRunKindName(kind: string): string {
  const normalized = kind.trim();
  if (normalized.length === 0) {
    throw NextlyError.invalidInput({
      message: "A data run kind needs a non-empty name.",
    });
  }
  if (normalized.length > MAX_PORTABLE_KEY_LENGTH) {
    throw NextlyError.invalidInput({
      message: `A data run kind's name may be at most ${MAX_PORTABLE_KEY_LENGTH} characters.`,
      logContext: { kind: normalized, length: normalized.length },
    });
  }
  return normalized;
}

/**
 * The same kind under its checked name. The methods are called on the
 * definition itself rather than copied, so a kind written as a class keeps
 * its prototype's methods and its `this`.
 */
function named<TInput extends RunJson, TPosition extends RunJson>(
  definition: RunKind<TInput, TPosition>
): RunKind<TInput, TPosition> {
  const kind = normalizeRunKindName(definition.kind);
  return {
    kind,
    start: (input, context) => definition.start(input, context),
    step: context => definition.step(context),
  };
}

/** Declare a kind of long data run. */
export function defineRunKind<
  TInput extends RunJson,
  TPosition extends RunJson,
>(definition: RunKind<TInput, TPosition>): RunKind<TInput, TPosition> {
  return named(definition);
}

/**
 * The run kinds this instance can run.
 *
 * A second kind under a taken name is refused rather than replacing the
 * first, so which code runs a stored run never depends on load order.
 */
export class RunKindRegistry {
  private readonly kinds = new Map<string, AnyRunKind>();

  register(definition: AnyRunKind): void {
    const checked = named(definition);
    if (this.kinds.has(checked.kind)) {
      throw NextlyError.invalidInput({
        message: `A data run kind is already registered as "${checked.kind}".`,
        logContext: { kind: checked.kind },
      });
    }
    this.kinds.set(checked.kind, checked);
  }

  get(kind: string): AnyRunKind | undefined {
    return this.kinds.get(kind);
  }
}
