/**
 * `ctx.services.runs` as a plugin sees it: start, read and steer runs of the
 * kinds it declared in `contributes.runKinds`, and drive a pass of one now.
 *
 * ## Only the plugin's own kinds
 *
 * The context is handed to the plugin's code, and nothing else stands between
 * that code and this service. So every method first asks the run kind
 * registry, the one record of which plugin declared which kind (filled at
 * boot by `registerPluginRunKinds`), whether the run's kind is this plugin's.
 * A run of another plugin's kind or of core's reads as one that does not
 * exist: `get` answers `null`, `list` leaves it out, and `cancel`, `resume`
 * and `driveNow` refuse it as `NOT_FOUND`, so a plugin can't even learn it
 * is there. Starting a kind not its own is refused as `FORBIDDEN`, as running
 * a sweep not its own is.
 *
 * ## Which installation
 *
 * The run record, the job registry and the database come from the plugin
 * context's own service resolver, as its other services do, so a context
 * left from an earlier registration runs on its own installation.
 *
 * ## Driving a pass now
 *
 * A run moves when something drains the jobs queue. `driveNow` runs the
 * pass its run waits on from the request that asked, the way `runSweepNow`
 * runs a sweep: bounded by the jobs route's own budget, as nobody, and only
 * when no runner holds the pass already. A pass put off until later (a
 * step's `retryAt`) is not due, so it is not run early.
 *
 * @module plugins/runs/plugin-runs
 */

import { isMadeByAuthentication } from "../../auth/authenticated-caller";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { passJobOf } from "../../domains/data/runs/data-run-job";
import type { DataRuns } from "../../domains/data/runs/data-runs";
import type {
  RunJson,
  RunKindRegistry,
} from "../../domains/data/runs/run-kinds";
import { runViewOf, type RunView } from "../../domains/data/runs/run-view";
import type { JobRegistry } from "../../domains/jobs/job-registry";
import type { JobsPassDatabase } from "../../domains/jobs/jobs-runner";
import { NextlyError } from "../../errors/nextly-error";
import { runWithRequestScope } from "../../hooks/request-scope";
import type { DataRunState } from "../../schemas/data-runs/types";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { PLUGIN_SWEEP_NOW_MAX_MS } from "../jobs/plugin-jobs";
import type { createPluginContext } from "../plugin-context";

/**
 * @experimental The most a pass driven now may spend starting steps: the
 * jobs route's budget for one triggered pass, as a sweep run now has.
 */
export const PLUGIN_RUN_DRIVE_NOW_MAX_MS = PLUGIN_SWEEP_NOW_MAX_MS;

/** The most runs one `list` answers, and how many it answers unless told. */
const LIST_MOST = 100;
const LIST_DEFAULT = 20;

/** @experimental What starting one of the plugin's runs takes. */
export interface PluginStartRun {
  /** One of the kinds this plugin declares in `contributes.runKinds`. */
  kind: string;
  /** The run's input: a JSON object, stored as given. */
  input: RunJson;
  /**
   * Who starts it, as an enforced read takes them: a route's
   * `await ctx.caller.identity()`. Required for a kind that declares
   * `runAs`, whose every step acts as them, and then it is that very answer:
   * one written by hand or copied is refused, since a run goes on after its
   * request, for somebody who was signed in when it began. The run keeps only
   * the person's id and, for a caller on an API key, the key's id. Optional
   * otherwise, where it only says who started the run.
   */
  as?: ReadCaller;
  /**
   * What this start is known by, 1 to 200 characters of the plugin's own, such
   * as a token a form was given: asked for again by the same person, at the
   * same instant too, it starts nothing and answers the run it started.
   */
  once?: string;
}

/** The most a start's `once` may hold, in characters. */
const ONCE_MOST = 200;

/** Refuses a `once` that says nothing, or too much. */
function assertOnce(once: unknown): void {
  if (
    once !== undefined &&
    (typeof once !== "string" || once === "" || once.length > ONCE_MOST)
  ) {
    throw NextlyError.invalidInput({
      message: `A run's "once" is 1 to ${ONCE_MOST} characters.`,
    });
  }
}

/** @experimental Which of the plugin's runs a `list` answers. */
export interface PluginListRuns {
  /** Only runs of this kind, one of the plugin's own. */
  kind?: string;
  /** Only runs in these states. */
  states?: readonly DataRunState[];
  /** How many, newest first: 20 unless told, at most 100. */
  limit?: number;
  /** Only runs after the one a page before ended on. */
  after?: { queuedAt: Date; id: string };
}

/**
 * @experimental A plugin's long-running work: runs of the kinds it declared
 * in `contributes.runKinds`, and no others.
 */
export interface PluginRunsService {
  /**
   * Start a run of one of the plugin's kinds, queued for the site's jobs
   * runner. Refused (`FORBIDDEN`) for a kind the plugin does not declare,
   * and for a kind that runs as its starter when the caller does not stand
   * now or lacks what it needs.
   */
  start(request: PluginStartRun): Promise<RunView>;
  /** One of the plugin's runs, or `null`: also for another plugin's or core's. */
  get(id: string): Promise<RunView | null>;
  /** The plugin's runs, newest first. */
  list(options?: PluginListRuns): Promise<RunView[]>;
  /**
   * Cancel one of the plugin's runs: at once where no step is under way,
   * otherwise at the end of the current step, keeping what it did.
   * `NOT_FOUND` for another plugin's or core's.
   */
  cancel(id: string): Promise<RunView>;
  /**
   * Resume one of the plugin's runs that paused, failed or whose runner
   * stopped, from where it stopped. `NOT_FOUND` for another's. With `step`, a
   * run's own as it was read, `CONFLICT` where the run went on since: whoever
   * agrees to what a pause asked agrees to nothing a later one asks.
   */
  resume(id: string, options?: { step?: number }): Promise<RunView>;
  /**
   * Run the pass one of the plugin's runs waits on now, from the request
   * that asked, starting steps for at most `maxDurationMs` (capped at
   * {@link PLUGIN_RUN_DRIVE_NOW_MAX_MS}); a step under way is not cut off, so
   * the call can take as much longer as that step does. `ran` is false when
   * no pass is due (the run is paused, over, or put off until later) or
   * another runner holds it. Runs as nobody, never as the request's caller; a
   * kind that runs as its starter acts as them in its steps. `NOT_FOUND` for
   * another's.
   */
  driveNow(
    id: string,
    options?: { maxDurationMs?: number }
  ): Promise<{ ran: boolean }>;
}

/**
 * What the service needs from the installation: its run record, and running
 * one pass's job now. Injected so the ownership rule is testable alone.
 */
export interface PluginRunsHost {
  record(): Pick<
    DataRuns,
    "start" | "get" | "list" | "cancel" | "resume" | "kindOf"
  >;
  /** The installation's run kinds: the record of which plugin declared each. */
  kinds(): RunKindRegistry;
  runPass(jobId: string, maxDurationMs: number): Promise<{ claimed: number }>;
}

/**
 * The host a plugin context offers: the run record, the job registry and the
 * database its own resolver answers. A pass is run outside the request's
 * caller scope, as a sweep run now is.
 */
function contextRunsHost(services: {
  record: () => DataRuns;
  kinds: () => RunKindRegistry;
  registry: () => JobRegistry;
  database: () => JobsPassDatabase;
}): PluginRunsHost {
  return {
    record: services.record,
    kinds: services.kinds,
    runPass: async (jobId, maxDurationMs) => {
      // Imported when a pass is driven, as `runSweepNow` is: the runner
      // reaches the Direct API, which most contexts never need.
      const { runJobNow } = await import("../../domains/jobs/jobs-runner");
      const database = services.database();
      const registry = services.registry();
      return runDetachedFromRequest(() =>
        runWithRequestScope(undefined, () =>
          runJobNow(database, registry, jobId, { maxDurationMs })
        )
      );
    },
  };
}

/**
 * How long a pass driven now may spend: the one asked for, held to
 * {@link PLUGIN_RUN_DRIVE_NOW_MAX_MS}. Not a number of milliseconds is
 * refused rather than clamped, as `runSweepNow`'s budget is.
 */
function driveBudget(asked: number | undefined): number {
  if (asked === undefined) return PLUGIN_RUN_DRIVE_NOW_MAX_MS;
  if (typeof asked !== "number" || Number.isNaN(asked) || asked < 0) {
    throw NextlyError.invalidInput({
      message:
        "driveNow's maxDurationMs must be a number of milliseconds, 0 or more.",
      logContext: { maxDurationMs: String(asked) },
    });
  }
  return Math.min(asked, PLUGIN_RUN_DRIVE_NOW_MAX_MS);
}

/** How many runs a `list` answers: 20 unless told, at most 100. */
function listLimit(asked: number | undefined): number {
  if (asked === undefined) return LIST_DEFAULT;
  if (!Number.isInteger(asked) || asked < 1) {
    throw NextlyError.invalidInput({
      message: "A runs list's limit must be a whole number, 1 or more.",
    });
  }
  return Math.min(asked, LIST_MOST);
}

/** Whether `input` is a JSON object, as a run's input must be. */
function isJsonObject(input: unknown): input is RunJson {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function pluginRunsService(
  pluginName: string | undefined,
  host: PluginRunsHost
): PluginRunsService {
  /** Whether `kind` is one this plugin declared, as the registry records it. */
  const owns = (kind: string | null): boolean =>
    kind !== null &&
    pluginName !== undefined &&
    host.kinds().pluginOf(kind) === pluginName;

  /**
   * The precondition of every method that names a run: it is there, and of
   * one of this plugin's kinds. Anything else reads as not there.
   */
  const ownRun = async (id: string): Promise<void> => {
    const kind =
      typeof id === "string" && id !== ""
        ? await host.record().kindOf(id)
        : null;
    if (!owns(kind)) {
      throw NextlyError.notFound({
        logContext: { reason: "plugin-run-not-found", plugin: pluginName },
      });
    }
  };

  return {
    async start(request) {
      const kind = typeof request?.kind === "string" ? request.kind.trim() : "";
      // The precondition, before anything is recorded.
      if (!owns(kind)) {
        throw NextlyError.forbidden({
          logContext: {
            reason: "not-the-plugin's-own-run-kind",
            plugin: pluginName,
            kind,
          },
        });
      }
      assertOnce(request.once);
      if (!isJsonObject(request.input)) {
        throw NextlyError.invalidInput({
          message: "A run's input is a JSON object.",
        });
      }
      if (
        host.kinds().get(kind)?.runAs !== undefined &&
        request.as !== undefined &&
        !isMadeByAuthentication(request.as)
      ) {
        throw NextlyError.invalidInput({
          message:
            "A run that acts as the person who starts it is started with the route's own `await ctx.caller.identity()`, as it was answered.",
          logContext: {
            reason: "run-starter-not-authenticated",
            plugin: pluginName,
            kind,
          },
        });
      }
      const run = await host.record().start({
        kind,
        input: request.input,
        runsIn: "jobs",
        ...(request.once === undefined ? {} : { once: request.once }),
        ...(request.as === undefined ? {} : { as: request.as }),
      });
      return runViewOf(run);
    },

    async get(id) {
      if (typeof id !== "string" || id === "") return null;
      const run = await host.record().get(id);
      return run !== null && owns(run.kind) ? runViewOf(run) : null;
    },

    async list(options = {}) {
      if (pluginName === undefined) return [];
      const limit = listLimit(options.limit);
      const own = host.kinds().kindsOf(pluginName);
      // A kind not its own matches nothing, as if no run of it existed.
      const kinds =
        options.kind === undefined
          ? own
          : own.filter(kind => kind === options.kind);
      const runs = await host.record().list({
        limit,
        kinds,
        ...(options.states === undefined ? {} : { states: options.states }),
        ...(options.after === undefined ? {} : { after: options.after }),
      });
      return runs.map(runViewOf);
    },

    async cancel(id) {
      await ownRun(id);
      return runViewOf(await host.record().cancel(id));
    },

    async resume(id, { step } = {}) {
      await ownRun(id);
      return runViewOf(await host.record().resume(id, { step }));
    },

    async driveNow(id, options) {
      await ownRun(id);
      const budget = driveBudget(options?.maxDurationMs);
      const run = await host.record().get(id);
      // Only a run waiting on a pass of the jobs runner has one to drive.
      const waits =
        run !== null &&
        run.runsIn === "jobs" &&
        (run.state === "queued" || run.state === "running");
      // The pass it was handed to, or the one whose execution holds it: the
      // jobs runner claims that job only where no runner holds its lease.
      const job = waits ? passJobOf(run.runnerId) : null;
      if (job === null) return { ran: false };
      const result = await host.runPass(job, budget);
      return { ran: result.claimed > 0 };
    },
  };
}

/**
 * `ctx.services.runs` for the plugin a context is built for, on the
 * installation its own resolver answers: none of its kinds for a context
 * built for no plugin.
 */
export function contextRunsService(
  plugin: { name: string } | undefined,
  resolve: Parameters<typeof createPluginContext>[0]
): PluginRunsService {
  return pluginRunsService(
    plugin?.name,
    contextRunsHost({
      record: () => resolve("dataRuns"),
      kinds: () => resolve("dataRunKinds"),
      registry: () => resolve("jobRegistry"),
      database: () => resolve("jobsDatabase"),
    })
  );
}
