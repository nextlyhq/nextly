/**
 * Data runs: start one, read them, cancel one, resume one.
 *
 * The internal API the run's readers and steerers build on (`nextly jobs`,
 * the run page, long operations through the doors, `data copy`, bulk jobs).
 * Kept small on purpose: a run is started from a registered kind and an
 * input, read by id or listed, cancelled, or resumed. Everything else about a
 * run is its row, and two things worked out on read (`DataRunView`).
 *
 * ## "No runner is set up"
 *
 * A run waiting on the site's jobs runner says so when the site's scheduled
 * work is late or not running, by the one rule every reader of that question
 * asks (`domains/health/scheduled-work-state`): no pass started in the last
 * 15 minutes and work due for longer, quiet for a new site's first hour and
 * under `next dev`. It is worked out whenever runs are read, because on a site
 * with no runner nothing else ever runs, and nothing is stored: the run stays
 * `queued` (or `running`, between passes), and once a runner is set up it
 * goes on by itself and stops saying so.
 *
 * @module domains/data/runs/data-runs
 */

import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { carriesClaims } from "../../../auth/authenticated-caller";
import { NextlyError } from "../../../errors";
import type { DataRunRunner } from "../../../schemas/data-runs/types";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import type { ScheduledWorkLevel } from "../../health/health-types";
import { SCHEDULED_WORK_DOCS } from "../../health/scheduled-work-health";
import { enqueueInTransaction } from "../../jobs/jobs-repository";

import { DATA_RUN_JOB_SLUG, handedToPass } from "./data-run-job";
import {
  liveRunAsReads,
  runAsResolver,
  starterOf,
  type RunAsResolver,
} from "./run-as";
import type { RunCredential, RunStarter } from "./run-credential";
import type { RunHeldEffects } from "./run-held-effects";
import { runnerStopped } from "./run-hold";
import type { RunJson, RunKindRegistry, RunSteerer } from "./run-kinds";
import { assertRunMove, CANCEL_AT_ONCE_STATES } from "./run-states";
import { runViewOf } from "./run-view";
import {
  RunsRepository,
  type DataRunRow,
  type RunFence,
} from "./runs-repository";
import { endedCredentialMessage } from "./starter-fell";

/** Why a run waiting on the jobs runner is not moving, and where to read how to fix it. */
export interface NoRunner {
  /** The site's scheduled-work level: late (a warning) or not running. */
  level: Exclude<ScheduledWorkLevel, "none">;
  /** The page that says how to set a runner up on each host. */
  docs: string;
}

/** A run as its readers are given it: its row, and what is worked out on read. */
export interface DataRunView extends DataRunRow {
  /** Set while the run waits on a jobs runner that is not running; see above. */
  noRunner: NoRunner | null;
  /**
   * A running run whose runner stopped part-way (`run-hold`): no step is in
   * flight, and it can be cancelled at once or resumed from where it stopped.
   */
  runnerStopped: boolean;
  /**
   * Whether a cancel stops it now, no step being in flight, rather than at
   * the end of its current step: see {@link cancelStopsAtOnce}.
   */
  cancelsAtOnce: boolean;
}

export interface DataRunsDeps {
  /** The site's database: the runs, and what the scheduled-work rule reads. */
  adapter: DrizzleAdapter;
  kinds: RunKindRegistry;
  heldEffects: RunHeldEffects;
  /**
   * Judges the starter of a run of a kind that runs as them, before it is
   * recorded. Absent, the site's own (`run-as`).
   */
  runAs?: RunAsResolver;
  now?: () => Date;
}

/** What starting a run takes. */
export interface StartDataRun {
  kind: string;
  input: RunJson;
  /** `jobs` (the default) queues it for the jobs runner; `local` is the CLI. */
  runsIn?: DataRunRunner;
  /** The person who starts it, by id, with `startedWith`. */
  startedBy?: string | null;
  /**
   * The credential that person starts it with, as the door that took it
   * resolved it: required beside `startedBy`, since every pass holds the run
   * to it.
   */
  startedWith?: RunCredential;
  /**
   * The rights the run goes on needing, spelled as stored (a long operation's
   * own permission): held at every pass, beside those its kind names.
   */
  needs?: readonly string[];
  /**
   * Set where the person asked earlier than now, as an approved request's
   * did: they, and what they asked with, are judged before anything is
   * recorded, as every pass judges them.
   */
  askedEarlier?: boolean;
  onBehalfOf?: string | null;
  siteRole?: string | null;
  planDigest?: string | null;
  backupId?: string | null;
  /**
   * Record it waiting for a person's approval of what it will do: no pass
   * is queued until `resume` lets it go on, and a cancel ends it at once.
   */
  waitForApproval?: boolean;
  /**
   * Who starts it, as the caller of an authenticated request: the run records
   * the person and what they came with, an API key's id or their session's
   * epoch, and nothing else of them. Not with `startedBy`.
   */
  as?: ReadCaller;
  /**
   * What this start is known by, so asked for again it starts nothing: the
   * run's id is made of it, its kind and its starter, and the database holds
   * one run by an id. A start asked for twice, at the same instant too, answers
   * the one run, however far it has got.
   *
   * What the person asks with is no part of it: asked for again on another
   * credential it still starts nothing, and the run stays held to the one that
   * started it. A run is never moved to a later credential, so no revocation
   * can be got round by asking again; and a second run of the same start could
   * do, and pay for, the same work twice.
   */
  once?: string;
}

/** The id of the one run `startedBy` starts of `kind` by `once`, spelled as every run's is. */
function idOnce(kind: string, startedBy: string | null, once: string): string {
  const hex = createHash("sha256")
    .update(JSON.stringify([kind, startedBy, once]))
    .digest("hex");
  // Version 8 of RFC 9562: a UUID whose bits its maker worked out.
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/**
 * Whether a cancel stops `run` now rather than at the end of a step: it is
 * waiting (queued, paused, waiting for approval), its runner stopped, or it
 * is between passes, handed to one that has not taken it up. None of these
 * has a step in flight, and the cancel is fenced on the run as read, so a
 * runner taking it up meanwhile defeats the mark and sees the request.
 */
function cancelStopsAtOnce(run: DataRunRow, now: Date): boolean {
  return (
    CANCEL_AT_ONCE_STATES.includes(run.state) ||
    runnerStopped(run, now) ||
    (run.state === "running" &&
      run.runsIn === "jobs" &&
      handedToPass(run.runnerId))
  );
}

export class DataRuns {
  private readonly now: () => Date;
  private readonly repo: RunsRepository;

  private readonly runAs: RunAsResolver;

  constructor(private readonly deps: DataRunsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.repo = new RunsRepository(deps.adapter);
    this.runAs = deps.runAs ?? runAsResolver(liveRunAsReads(deps.adapter));
  }

  /**
   * Record a new run, queued (or waiting for approval, when asked), at the
   * position its kind starts from. A queued run
   * for the jobs runner has its first pass queued in the same transaction,
   * and is handed to it, so there is never a queued run with no pass coming,
   * or a pass with no run, and a first pass that never comes (its job
   * cancelled) lets the hand-over's hold lapse, as any later pass's does.
   */
  async start(request: StartDataRun): Promise<DataRunView> {
    const kind = this.deps.kinds.get(request.kind);
    if (kind === undefined) {
      throw NextlyError.invalidInput({
        message: `No data run kind is registered as "${request.kind}".`,
      });
    }
    const starter = await this.starter(kind, request);
    const startedBy = starter?.startedBy ?? null;
    const { once } = request;
    const id =
      once === undefined
        ? crypto.randomUUID()
        : idOnce(kind.kind, startedBy, once);
    if (once !== undefined) {
      const held = await this.get(id);
      if (held !== null) return held;
    }
    const now = this.now();
    const begin = await kind.start(request.input, { runId: id, now });
    const runsIn = request.runsIn ?? "jobs";
    const waits = request.waitForApproval === true;

    const record = this.deps.adapter.transaction(async tx => {
      // A run that waits for approval gets its first pass when it is let go.
      const pass =
        runsIn === "jobs" && !waits ? await queuePass(tx, id, now) : null;
      await this.repo.create(tx, {
        id,
        kind: kind.kind,
        input: request.input,
        position: begin.position,
        stage: begin.stage,
        counts: begin.counts,
        runsIn,
        planDigest: request.planDigest ?? null,
        startedBy,
        startedWith:
          starter === null
            ? null
            : {
                credential: starter.credential,
                needs: [...new Set(request.needs ?? [])],
                actsAs: kind.runAs !== undefined,
              },
        onBehalfOf: request.onBehalfOf ?? null,
        siteRole: request.siteRole ?? null,
        backupId: request.backupId ?? null,
        handedTo: pass?.id ?? null,
        ...(waits ? { state: "waiting_for_approval" as const } : {}),
        now,
      });
    });
    try {
      await record;
    } catch (error) {
      // The same start made at the same moment took the id first: nothing of
      // this one was kept, its pass included, and that run is the answer.
      const held = once === undefined ? null : await this.get(id);
      if (held === null) throw error;
      return held;
    }
    return this.read(id);
  }

  /**
   * Who a run is started by, and with what, or null where nobody starts it.
   * An AI app starts none. For a kind that runs as its starter, and for a
   * start asked for earlier, they must stand now, holding what the run needs:
   * a precondition, judged before anything is recorded, as every pass after
   * judges them again.
   */
  private async starter(
    kind: NonNullable<ReturnType<RunKindRegistry["get"]>>,
    request: StartDataRun
  ): Promise<RunStarter | null> {
    const starter = startedAs(request);
    // An AI app only looks and reads: whatever door or plugin took its call,
    // it leaves no work behind that goes on by itself.
    if (starter?.credential.kind === "ai-app-pass") {
      throw NextlyError.forbidden({
        logContext: { reason: "ai-app-starts-no-run", kind: kind.kind },
      });
    }
    if (kind.runAs === undefined) {
      if (starter !== null && request.askedEarlier === true) {
        await this.assertStands(request, starter, request.needs ?? []);
      }
      return starter;
    }
    if (starter === null) {
      throw NextlyError.invalidInput({
        message: `A run of "${kind.kind}" runs as the person who starts it, so it is started with them.`,
      });
    }
    // Said rather than dropped: a rule that decides on a claim would judge
    // the run's steps by somebody the sign-in never described.
    if (
      request.as !== undefined &&
      kind.runAs.withoutClaims !== true &&
      carriesClaims(request.as)
    ) {
      throw NextlyError.invalidInput({
        message: `A run of "${kind.kind}" can't be started by someone whose sign-in carries claims of its own: the run keeps none, so its steps would act without them.`,
        logContext: { reason: "run-starter-carries-claims", kind: kind.kind },
      });
    }
    await this.assertStands(request, starter, [
      ...(request.needs ?? []),
      ...kind.runAs.permissions,
    ]);
    return starter;
  }

  /**
   * Refuses a start whose starter doesn't stand now, by the one judge every
   * pass asks: saying what to do where they asked earlier, and only what they
   * asked with has ended.
   */
  private async assertStands(
    { kind, askedEarlier }: Pick<StartDataRun, "kind" | "askedEarlier">,
    starter: RunStarter,
    permissions: readonly string[]
  ): Promise<void> {
    const answer = await this.runAs.resolve(starter, { permissions });
    if (answer.stands) return;
    const { cause } = answer;
    const logContext = { reason: "run-starter-does-not-stand", cause, kind };
    const message =
      askedEarlier === true
        ? endedCredentialMessage(starter.credential.kind, cause)
        : undefined;
    throw message === undefined
      ? NextlyError.forbidden({ logContext })
      : NextlyError.conflict({ reason: "state", message, logContext });
  }

  /**
   * Whether `steerer` may steer (cancel or resume) the run `id`, by its
   * kind's own steer check, asked on top of whoever may follow the run: a
   * kind that declares none, or a kind this instance does not know, answers
   * yes, as runs were steered before kinds could narrow it. A check that
   * throws answers no. A run that is not there answers yes, and its steer
   * then finds no run.
   */
  async maySteer(id: string, steerer: RunSteerer): Promise<boolean> {
    const run = await this.get(id);
    if (run === null) return true;
    const kind = this.deps.kinds.get(run.kind);
    if (kind?.maySteer === undefined) return true;
    try {
      return (await kind.maySteer(steerer, runViewOf(run))) === true;
    } catch {
      return false;
    }
  }

  /**
   * Whether `reader` may read what `run` made, its result and the names of
   * what it counts, by its kind's own check: no for a kind that declares
   * none, a kind this instance does not know, and a check that throws or
   * answers anything but true.
   */
  async mayRead(run: DataRunView, reader: RunSteerer): Promise<boolean> {
    const kind = this.deps.kinds.get(run.kind);
    if (kind?.mayRead === undefined) return false;
    try {
      return (await kind.mayRead(reader, runViewOf(run))) === true;
    } catch {
      return false;
    }
  }

  /** One run, or `null` when there is no such run. */
  async get(id: string): Promise<DataRunView | null> {
    const run = await this.repo.get(id);
    return run === null ? null : (await this.views([run]))[0];
  }

  /** Runs, newest first; see `RunsRepository.list` for the filters and the cursor. */
  async list(
    input: Parameters<RunsRepository["list"]>[0]
  ): Promise<DataRunView[]> {
    return this.views(await this.repo.list(input));
  }

  /**
   * A run's kind, or `null` when there is no such run. Reads that one column
   * and works nothing out, for a caller that only asks who may read the run.
   */
  kindOf(id: string): Promise<string | null> {
    return this.repo.kindOf(id);
  }

  /**
   * Cancel a run. One with no step in flight stops now: one waiting (queued,
   * paused, waiting for approval), or a running one whose runner stopped. A
   * running one is otherwise asked, and its runner stops it at the end of
   * the current step, keeping what was done.
   */
  async cancel(id: string): Promise<DataRunView> {
    assertRunMove((await this.row(id)).state, "cancelled");
    const now = this.now();
    await this.repo.requestCancel(id, now);
    // Read again once the request is recorded: a step that ended in between
    // may have left the run paused or waiting, where no runner comes to see
    // the request. One that ends after it sees the request itself.
    const run = await this.row(id);
    if (cancelStopsAtOnce(run, now)) {
      // Fenced on the run as read: if a runner took it up or saved a step
      // in the meantime, this matches nothing and releases nothing, and that
      // runner sees the request at the end of its step instead.
      await this.repo.markCancelled(asRead(run), now, tx =>
        this.deps.heldEffects.endEarly(id, tx)
      );
    }
    return this.read(id);
  }

  /**
   * Resume a paused or failed run from its stored position, let one that
   * waited for approval go on, or take up again one whose runner stopped: a
   * running run, or a queued one handed to a pass that never came. A run for
   * the jobs runner gets its next pass queued with it; a local run is taken
   * up again by the CLI.
   *
   * With `step`, only a run that still stands at that step: whoever decided on
   * the resume decided on what the run said there, and one that went on and
   * paused anew says something else. The write is fenced on the run as read
   * here, so the two are of one moment.
   */
  async resume(
    id: string,
    { step }: { step?: number } = {}
  ): Promise<DataRunView> {
    const run = await this.row(id);
    if (step !== undefined && run.step !== step) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "The run went on since it was read, so it wasn't resumed. Look at it again, then resume it.",
        logContext: { runId: id, asked: step, stands: run.step },
      });
    }
    const now = this.now();
    const stopped = runnerStopped(run, now);
    // A precondition, before any write: a run its runner still holds is
    // being run, and a second runner would take the same steps.
    if (run.state === "running" && !stopped) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "The data run is still running. It can be resumed once its runner has stopped.",
        logContext: { runId: id, heldUntil: run.heldUntil },
      });
    }
    // A queued run handed to a pass that never came is queued again with a
    // new pass; any other run moves only as the state table allows.
    if (!stopped) assertRunMove(run.state, "queued");
    await this.deps.adapter.transaction(async tx => {
      const pass = run.runsIn === "jobs" ? await queuePass(tx, id, now) : null;
      // Thrown inside, so the pass queued above rolls back with it.
      if (!(await this.repo.requeue(tx, asRead(run), pass?.id ?? null, now))) {
        throw NextlyError.conflict({
          reason: "state",
          message:
            "The data run changed while it was being resumed. Read it again.",
          logContext: { runId: id },
        });
      }
    });
    return this.read(id);
  }

  /**
   * Runs as their readers are given them. The scheduled-work rule is read
   * once, and only when a run waits on the jobs runner.
   */
  private async views(runs: DataRunRow[]): Promise<DataRunView[]> {
    const now = this.now();
    const level = runs.some(waitsOnJobsRunner)
      ? await scheduledWorkLevel(this.deps.adapter, now)
      : "none";
    return runs.map(run => ({
      ...run,
      noRunner:
        level !== "none" && waitsOnJobsRunner(run)
          ? { level, docs: SCHEDULED_WORK_DOCS }
          : null,
      runnerStopped: runnerStopped(run, now),
      cancelsAtOnce: cancelStopsAtOnce(run, now),
    }));
  }

  private async read(id: string): Promise<DataRunView> {
    return (await this.views([await this.row(id)]))[0];
  }

  private async row(id: string): Promise<DataRunRow> {
    const run = await this.repo.get(id);
    if (run === null) {
      throw NextlyError.notFound({ logContext: { runId: id } });
    }
    return run;
  }
}

/**
 * Who `request` says starts the run, and with what: its caller, or the person
 * and the credential a door resolved. A person with no credential is refused:
 * no pass could hold the run to one, so it would never take a step.
 */
function startedAs(request: StartDataRun): RunStarter | null {
  const { as, startedBy, startedWith } = request;
  const named = startedBy !== undefined && startedBy !== null;
  if (as !== undefined) {
    if (named) {
      throw NextlyError.invalidInput({
        message:
          "A data run is started either as a caller or with startedBy, not both.",
      });
    }
    return starterOf(as);
  }
  if (!named) return null;
  if (startedWith === undefined) {
    throw NextlyError.invalidInput({
      message:
        "A data run a person starts says what they started it with (startedWith): every pass holds the run to it.",
    });
  }
  return { startedBy, credential: startedWith };
}

/**
 * Whether a run is waiting on the site's jobs runner for its next step:
 * queued, or running between passes. A run in the CLI's own process waits
 * on no runner.
 */
function waitsOnJobsRunner(run: DataRunRow): boolean {
  return (
    run.runsIn === "jobs" && (run.state === "queued" || run.state === "running")
  );
}

/**
 * The site's scheduled-work level now. Loaded when asked, as the rule brings
 * the jobs and releases repositories with it. A read that fails is thrown:
 * no answer is not "a runner is set up".
 */
async function scheduledWorkLevel(
  adapter: DrizzleAdapter,
  now: Date
): Promise<ScheduledWorkLevel> {
  const { readScheduledWorkState } = await import(
    "../../health/read-scheduled-work-state"
  );
  return (await readScheduledWorkState(adapter, { now })).level;
}

/**
 * The fence a cancel or a resume writes on: the run as it was read, at its
 * step, in its state, and held by the runner (or handed to the pass) that
 * held it then.
 */
function asRead(run: DataRunRow): RunFence {
  return {
    id: run.id,
    step: run.step,
    states: [run.state],
    holder: run.runnerId,
  };
}

/**
 * Queue a pass of the jobs runner for a run, in the caller's transaction,
 * and give back its job's id: the pass the run is handed to.
 */
async function queuePass(
  tx: Parameters<typeof enqueueInTransaction>[0],
  runId: string,
  now: Date
): Promise<{ id: string }> {
  return enqueueInTransaction(tx, {
    slug: DATA_RUN_JOB_SLUG,
    input: { runId },
    runAt: null,
    // The pass itself acts as nobody. A step of a kind that runs as its
    // starter acts as them, judged again before it (`run-as`).
    runAsUserId: null,
    now,
  });
}
