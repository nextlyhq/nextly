import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Tracer } from "@opentelemetry/api";
import type { AITaskRef } from "nextly/ai-contract";

import { pipelinePendingRunner } from "../provider";
import type { AIRunner, AIRuntime } from "../runtime";

import { CALL_LIMITS, callModel, type CallLimits } from "./call";
import { checkAnswer } from "./check";
import { gatherData } from "./data";
import { buildRequest } from "./request";
import { runPipeline } from "./run";
import type { PipelineSite } from "./site";
import { siteTracer } from "./spans";
import { checkBudget } from "./steps/budget";
import { keepInCache, lookInCache } from "./steps/cache";
import type { StepDeps } from "./steps/deps";
import { siteInstructions } from "./steps/instructions";
import { checkResultTarget, handResult } from "./steps/result";
import { recordUsage } from "./steps/usage";
import type { PipelineSteps, PipelineTask } from "./types";

/** What the pipeline runs with besides the package's runtime. */
export interface PipelineSources {
  /** A task's declaration as its owner registered it; undefined when it can't be read. */
  declaration(task: AITaskRef): PipelineTask | undefined;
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
    // the task says.
    permissions: run =>
      Promise.resolve().then(() => checkResultTarget(run.task)),
    budget: run => checkBudget(run, deps),
    instructions: run => siteInstructions(run, deps),
    data: run => gatherData(run, sources.site),
    cacheLook: (run, prepared) => lookInCache(run, prepared, deps),
    request: (run, prepared) => buildRequest(run.task, prepared),
    call: (run, request, span) =>
      callModel(runtime, run, request, limits, tracer, span),
    check: checkAnswer,
    cacheKeep: (run, prepared, checked, answer) =>
      keepInCache(run, prepared, checked, answer, deps),
    result: (run, checked) => handResult(run, checked, deps),
    usage: record => recordUsage(record, deps),
  };
  return { ...steps, ...sources.steps };
}

/**
 * The runner every task's run goes through: the pipeline, with the task's
 * declaration and its role's model. Streaming a task's text isn't run
 * through it yet and stays refused; embedding runs no task, so it goes
 * straight to the embedding role's model as before.
 */
export function pipelineRunner(
  runtime: AIRuntime,
  sources: PipelineSources
): AIRunner {
  const pending = pipelinePendingRunner(runtime);
  return {
    run: async request => {
      const task = sources.declaration(request.task);
      // Core admitted the run from the same registered declaration, so this
      // holds; checked because a run with the wrong instructions or shape
      // must never go ahead.
      if (task === undefined || task.role !== request.task.role) {
        throw NextlyError.internal({
          logContext: {
            reason: "ai-task-declaration-unreadable",
            task: `${request.task.owner}/${request.task.name}`,
          },
        });
      }
      const role = await runtime.role(task.role);
      return runPipeline(
        { request, task, role },
        pipelineSteps(runtime, sources),
        sources.tracer ?? siteTracer()
      );
    },
    stream: request => pending.stream(request),
    embed: request => pending.embed(request),
  };
}
