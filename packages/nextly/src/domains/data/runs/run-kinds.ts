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
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { holdsKnownCredential } from "../../audit/attribution";
import { MAX_PORTABLE_KEY_LENGTH } from "../../jobs/portable-key";

import type { RunView } from "./run-view";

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
  /**
   * @experimental Who this step acts as, for a kind that declares `runAs`:
   * the person who started the run, or the API key they started it on,
   * rebuilt from the run's record and found still standing just before this
   * step (see `run-as`). Pass it to a checked read as its caller. Absent for
   * a kind that declares no `runAs`, whose steps act as nobody.
   */
  runAs?: RunAsCaller;
}

/**
 * @experimental The caller a step of a kind that declares `runAs` acts as: as
 * an enforced read takes it (`user`, and for a key its own `authenticatedScope`),
 * with the key's id where the run was started on one.
 */
export type RunAsCaller = ReadCaller & { readonly apiKeyId?: string };

/**
 * @experimental Why a step paused its run: a short code a program can match
 * (`budget_used_up`), and a line of plain text a person reads. Never an
 * error's body or anything secret: it is shown wherever the run is.
 */
export interface RunPauseReason {
  code: string;
  text: string;
}

/** A pause reason's code: lowercase letters, digits and underscores, starting with a letter. */
const PAUSE_CODE = /^[a-z][a-z0-9_]{0,39}$/;

/** The most a pause reason's text may hold, in characters. */
export const RUN_PAUSE_TEXT_MOST = 200;

/**
 * @experimental The furthest ahead a step may put off its run's next pass
 * (`retryAt`): 24 hours. A later time is brought forward to it, so a step can
 * never park a run for good.
 */
export const RUN_RETRY_AT_MOST_MS = 24 * 60 * 60 * 1000;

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
  /**
   * @experimental Pause the run once this step is saved, with why: it waits,
   * at the position this step returns, until someone resumes it. The reason
   * is kept as the run's stage, `<code>: <text>`. Not with `finished` or
   * `retryAt`.
   */
  pause?: { reason: RunPauseReason };
  /**
   * @experimental Put the run's next pass off until this time, once this
   * step is saved: the run waits rather than taking its next step now. At
   * most {@link RUN_RETRY_AT_MOST_MS} ahead, a later time brought forward to
   * it; a time already past is now. Not with `finished` or `pause`.
   */
  retryAt?: Date;
}

/**
 * @experimental Who asks to steer a run (cancel or resume it), or to read
 * what it made, through `nextly jobs`: the person, and whether they hold a
 * permission, spelled as stored (`read-posts`).
 */
export interface RunSteerer {
  id: string;
  /**
   * The API key they ask on, by its id: absent for somebody who asks
   * themselves. A kind whose runs are started on a key can tell one of a
   * person's keys from another, and from the person.
   */
  apiKeyId?: string;
  holds(permission: string): Promise<boolean>;
}

/** What a kind that runs as its starter needs of them, asked before every step. */
export interface RunAsNeeds {
  /**
   * The permissions, spelled as stored (`read-posts`), the starter (or the
   * key they started on) must still hold for each step to run.
   */
  permissions: readonly string[];
  /**
   * Take a starter whose sign-in carries claims of its own, such as a tenant
   * or a plan. The run keeps none, so its steps act as them without: a rule
   * that decides on a claim finds it missing. Left out, such a person can't
   * start the run.
   */
  withoutClaims?: true;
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
  /**
   * @experimental Run every step as the person who started the run (or the
   * API key they started it on), holding these permissions. A run of such a
   * kind is started with a caller, and before each step core checks they
   * still stand: the account active, the key not revoked or expired, every
   * permission still held, and no more than the key's own scope. A caller
   * who no longer stands fails the run before the step, with
   * `RUN_STARTER_NO_LONGER_STANDS`.
   */
  runAs?: RunAsNeeds;
  /**
   * @experimental Who may steer a run of this kind from the command line, ON
   * TOP of who may follow it: `nextly jobs cancel` and `nextly jobs resume`
   * ask it after the follow rule, and refuse when it answers false or
   * throws. It can only narrow; a kind that declares none is steered as any
   * run is.
   */
  maySteer?(steerer: RunSteerer, run: RunView): Promise<boolean>;
  /**
   * @experimental Who may read what a run of this kind made, through the
   * site's doors: whoever may follow runs sees its state and how far it got,
   * and its result and the names of what it counts only where this answers
   * true. A kind that declares none shows them to nobody there, nor does one
   * whose check throws. On the person's own machine they are shown.
   */
  mayRead?(reader: RunSteerer, run: RunView): Promise<boolean>;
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
  runAs?: RunAsNeeds;
  maySteer?(steerer: RunSteerer, run: RunView): Promise<boolean>;
  mayRead?(reader: RunSteerer, run: RunView): Promise<boolean>;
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
 * What a kind that runs as its starter needs, checked and copied once: at
 * least one permission, each a non-blank stored slug. A kind running as its
 * starter that names no permission would run on standing alone, which is
 * rarely what was meant, so it is refused rather than guessed at.
 */
function checkedRunAs(
  kind: string,
  runAs: RunAsNeeds | undefined
): RunAsNeeds | undefined {
  if (runAs === undefined) return undefined;
  const permissions = Array.isArray(runAs.permissions)
    ? runAs.permissions.map(slug =>
        typeof slug === "string" ? slug.trim() : ""
      )
    : [];
  if (permissions.length === 0 || permissions.some(slug => slug === "")) {
    throw NextlyError.invalidInput({
      message: `The data run kind "${kind}" runs as its starter, so its runAs names the permissions they must hold, each spelled as stored.`,
      logContext: { kind },
    });
  }
  return Object.freeze({
    permissions: Object.freeze([...new Set(permissions)]),
    ...(runAs.withoutClaims === true ? { withoutClaims: true as const } : {}),
  });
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
  const runAs = checkedRunAs(kind, definition.runAs);
  const { maySteer, mayRead } = definition;
  return {
    kind,
    start: (input, context) => definition.start(input, context),
    step: context => definition.step(context),
    ...(runAs === undefined ? {} : { runAs }),
    ...(maySteer === undefined
      ? {}
      : {
          maySteer: (steerer: RunSteerer, run: RunView) =>
            maySteer.call(definition, steerer, run),
        }),
    ...(mayRead === undefined
      ? {}
      : {
          mayRead: (reader: RunSteerer, run: RunView) =>
            mayRead.call(definition, reader, run),
        }),
  };
}

/**
 * Whether a step's pause reason is one a run may keep as its stage: a short
 * code, and one line of plain text of at most {@link RUN_PAUSE_TEXT_MOST}
 * characters that holds no credential of a known shape. A step handing
 * anything else (an error's body, a stack, a multi-line dump, a key) fails its
 * run instead, so such text is never shown.
 */
export function checkedPauseReason(reason: unknown): RunPauseReason {
  const given = (reason ?? {}) as Partial<RunPauseReason>;
  const code = typeof given.code === "string" ? given.code : "";
  const text = typeof given.text === "string" ? given.text.trim() : "";
  if (
    !PAUSE_CODE.test(code) ||
    text.length === 0 ||
    text.length > RUN_PAUSE_TEXT_MOST ||
    !isOnePlainLine(text) ||
    holdsKnownCredential(text)
  ) {
    throw NextlyError.invalidInput({
      message: `A data run step paused its run with a reason that is not a short code and one line of plain text of at most ${RUN_PAUSE_TEXT_MOST} characters, with no key or token in it.`,
      logContext: { codeLength: code.length, textLength: text.length },
    });
  }
  return { code, text };
}

/**
 * Whether `text` is one line of plain text: no control character of either
 * set (a newline, or one that starts a terminal's own sequence, as U+009B
 * does), and neither of the separators that break a line (U+2028, U+2029).
 */
function isOnePlainLine(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
    if (code === 0x2028 || code === 0x2029) return false;
  }
  return true;
}

/** A pause reason as the run keeps it: its stage. */
export function pauseStage(reason: RunPauseReason): string {
  return `${reason.code}: ${reason.text}`;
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
  /** The plugin that declared each kind; core's own kinds have none. */
  private readonly plugins = new Map<string, string>();

  /**
   * Register a kind, recording the plugin that declared it where one did:
   * the one record of which plugin may start and steer its runs.
   */
  register(definition: AnyRunKind, options?: { plugin?: string }): void {
    const checked = named(definition);
    if (this.kinds.has(checked.kind)) {
      throw NextlyError.invalidInput({
        message: `A data run kind is already registered as "${checked.kind}".`,
        logContext: { kind: checked.kind },
      });
    }
    this.kinds.set(checked.kind, checked);
    if (options?.plugin !== undefined) {
      this.plugins.set(checked.kind, options.plugin);
    }
  }

  get(kind: string): AnyRunKind | undefined {
    return this.kinds.get(kind);
  }

  /** The plugin that declared `kind`, or undefined for core's or an unknown one. */
  pluginOf(kind: string): string | undefined {
    return this.plugins.get(kind);
  }

  /** The kinds `plugin` declared. */
  kindsOf(plugin: string): string[] {
    return [...this.plugins]
      .filter(([, owner]) => owner === plugin)
      .map(([kind]) => kind);
  }
}
