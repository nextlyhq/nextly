import type { Tracer } from "@opentelemetry/api";
import type { AIProviderRunRequest } from "nextly/ai-contract";

import { meteredEmbed } from "../ledger/embedding";
import { noteRunStart } from "../ledger/started-by";
import { embedAnswered, pipelinePendingRunner } from "../provider";
import type { AIRunner, AIRuntime } from "../runtime";

import { CALL_LIMITS, callModel, type CallLimits } from "./call";
import { checkWithCore } from "./check";
import { checkTarget, gatherData } from "./data";
import { callerNotRecheckable, taskNotDescribed } from "./errors";
import { buildRequest } from "./request";
import { probePipeline, runPipeline } from "./run";
import type { PipelineSite } from "./site";
import { siteTracer } from "./spans";
import { checkBudget, checkRequestBudget } from "./steps/budget";
import { keepInCache, lookInCache } from "./steps/cache";
import type { StepDeps } from "./steps/deps";
import { siteInstructions } from "./steps/instructions";
import { checkAbilities, checkResultTarget, handResult } from "./steps/result";
import { recordUsage } from "./steps/usage";
import type { PipelineSteps, PipelineTask } from "./types";

/** What the pipeline runs with besides the package's runtime. */
export interface PipelineSources {
  /** The site runs read from. */
  readonly site: PipelineSite;
  /** The tracer spans go to; the site's own when not given. */
  readonly tracer?: Tracer;
  /** The call's limits, each defaulting to {@link CALL_LIMITS}'s. */
  readonly limits?: Partial<CallLimits>;
  /** Steps stood in for, each taking its own place in the order. */
  readonly steps?: Partial<PipelineSteps>;
}

/** The pipeline's steps over one runtime and site, any given in `sources` standing in. */
export function pipelineSteps(
  runtime: AIRuntime,
  sources: PipelineSources
): PipelineSteps {
  const deps: StepDeps = { runtime, site: sources.site };
  const limits: CallLimits = { ...CALL_LIMITS, ...sources.limits };
  const tracer = sources.tracer ?? siteTracer();
  const steps: PipelineSteps = {
    // Core has checked the person may use AI on the target, reading it and
    // editing it where the result is written, before the provider was asked.
    // What only the pipeline knows is whether it can keep the result where
    // the task says, and whether it can send what the task needs a model to
    // see.
    //
    // It first notes how the run started, for the run's ledger row, whichever
    // way it ends: `deps` is made for this run alone, so the usage step reads
    // back this run's note and no other's.
    permissions: async run => {
      noteRunStart(deps, run.request);
      checkAbilities(run.task);
      checkTarget(run.task, run.request);
      // A Nextly too old to re-check the run's caller: every run reads or
      // calls a model, and none goes on with a caller nobody can re-check.
      if (run.request.recheckCaller === undefined) {
        throw callerNotRecheckable(`${run.task.owner}/${run.task.name}`);
      }
      await checkResultTarget(run, deps);
    },
    budget: run => checkBudget(run, deps),
    data: run => gatherData(run, sources.site),
    instructions: (run, data) => siteInstructions(run, data, deps),
    cacheLook: (run, prepared) => lookInCache(run, prepared, deps),
    request: (run, prepared) => buildRequest(run.task, prepared),
    spend: (run, request) => checkRequestBudget(run, request, deps),
    call: (run, request, span) =>
      callModel(runtime, run, request, limits, tracer, span),
    check: checkWithCore,
    cacheKeep: (run, prepared, handed, answer) =>
      keepInCache(run, prepared, handed, answer, deps),
    result: (run, _handed, checked, answeredBy) =>
      handResult(run, checked, answeredBy, deps),
    usage: record => recordUsage(record, deps),
  };
  return { ...steps, ...sources.steps };
}

/**
 * The task a run is for, from what core handed over: the declaration it made
 * of the task when the task was registered, with the task's owner, name and
 * role. A run without one comes from a Nextly too old to describe its tasks,
 * and nothing can be sent without the task's instructions and shapes, so it
 * is refused before anything is read or sent.
 */
function taskOf(request: AIProviderRunRequest): PipelineTask {
  const { owner, name, role } = request.task;
  if (request.declaration === undefined) {
    throw taskNotDescribed(`${owner}/${name}`);
  }
  return { ...request.declaration, owner, name, role };
}

/**
 * The runner every task's run goes through: the pipeline, with the task core
 * described and its role's model. Streaming a task's text isn't run through
 * it yet and stays refused; embedding runs no task, so it goes to the
 * embedding role's model, held to the budgets and recorded in the ledger on
 * the way.
 */
export function pipelineRunner(
  runtime: AIRuntime,
  sources: PipelineSources
): AIRunner {
  const pending = pipelinePendingRunner(runtime);
  return {
    run: async request => {
      const startedAt = Date.now();
      const task = taskOf(request);
      const role = await runtime.role(task.role);
      // A probe asks only whether a saved answer exists: the run's first
      // steps up to the cache, and nothing sent, spent or recorded.
      if (request.probe === true) {
        return probePipeline(
          { request, task, role, startedAt },
          pipelineSteps(runtime, sources)
        );
      }
      return runPipeline(
        { request, task, role, startedAt },
        pipelineSteps(runtime, sources),
        sources.tracer ?? siteTracer()
      );
    },
    stream: request => pending.stream(request),
    // Held to the budgets and recorded in the ledger as a run is.
    embed: request =>
      meteredEmbed(runtime, request, (next, role) =>
        embedAnswered(runtime, next, role)
      ),
  };
}
