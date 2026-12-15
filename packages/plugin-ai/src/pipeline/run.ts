import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Tracer } from "@opentelemetry/api";
import {
  AI_FIELDS_LEFT_OUT_MAX,
  type AIProviderRunOutcome,
  type AIRunUsage,
} from "nextly/ai-contract";

import { endRunSpan, startRunSpan } from "./spans";
import type { PipelineRun, PipelineSteps, RunEnd, RunRecord } from "./types";

/**
 * The usage core is handed, with how many fields the run left out of its
 * request: core's usage event then carries the count as the run's record,
 * never which fields or what they held. Capped at the most core reads, which
 * no real request comes near.
 */
function withLeftOut(usage: AIRunUsage, leftOut: number): AIRunUsage {
  return {
    ...usage,
    fieldsLeftOut: Math.min(leftOut, AI_FIELDS_LEFT_OUT_MAX),
  };
}

/** The code a failed run's record and span carry: its error's own, when it has one. */
function codeOf(error: unknown): string {
  return NextlyError.is(error) ? String(error.code) : "INTERNAL_ERROR";
}

/**
 * One run, in one order, whoever started it (an admin button, the command
 * line, an agent, a bulk job):
 *
 * 1. permissions and 2. budget, both preconditions, before anything is read
 *    or sent (core has already checked the person may use AI on the target);
 * 3. the site's instructions and 4. the content to send, gathered (reads
 *    only), since the cache is keyed by what would be sent;
 * 5. the cache, which may answer at no cost;
 * 6. the request, in its instruction and data parts;
 * 7. the call, with a time limit and at most two retries;
 * 8. core's check of the answer against the task's shape, then keeping it
 *    for a later run when it passed;
 * 9. the result, handed where the task says;
 * 10. the record, however the run ended.
 *
 * An answer core's check refuses reaches neither the cache nor the result:
 * it goes back with what it cost, and core fails the run.
 *
 * Each step is a function in `steps`, so a step filled in later takes the
 * same place. A run refused before it was gathered is recorded as refused; one
 * that fails after is recorded as failed, with what the model had used by
 * then. The run's span starts first and ends with the record.
 */
export async function runPipeline(
  run: PipelineRun,
  steps: PipelineSteps,
  tracer: Tracer
): Promise<AIProviderRunOutcome> {
  const span = startRunSpan(tracer, run);
  let usage: AIRunUsage = {
    model: run.role.model,
    tokensIn: 0,
    tokensOut: 0,
    estimatedCostMicroUsd: null,
  };
  let provider = run.role.provider;
  let leftOutFields = 0;
  let admitted = false;
  let recorded = false;

  // `afterFailure`: the run already failed, and its own failure is what its
  // caller must see, so a record that can't be written as well is noted on
  // the span rather than thrown over it.
  const record = async (
    result: RunEnd,
    code: string | null,
    afterFailure = false
  ) => {
    recorded = true;
    const ended: RunRecord = {
      task: {
        owner: run.task.owner,
        name: run.task.name,
        version: run.task.version,
      },
      role: run.role.role,
      provider,
      model: usage.model ?? run.role.model,
      usage,
      result,
      code,
      leftOutFields,
      personId: run.request.personId,
      agentId: run.request.agent?.id ?? null,
    };
    try {
      await steps.usage(ended);
    } catch (error) {
      if (!afterFailure) throw error;
      span.addEvent("nextly.ai.record_failed");
    } finally {
      endRunSpan(span, ended);
    }
  };

  try {
    await steps.permissions(run);
    await steps.budget(run);
    admitted = true;
    const siteInstructions = await steps.instructions(run);
    const data = await steps.data(run);
    leftOutFields = data.leftOut.length;
    const prepared = { siteInstructions, data };

    const cached = await steps.cacheLook(run, prepared);
    if (cached !== undefined) {
      const output = await steps.result(run, cached);
      await record("cached", null);
      return { output, usage: withLeftOut(usage, leftOutFields) };
    }

    const request = steps.request(run, prepared);
    const answer = await steps.call(run, request, span);
    usage = answer.usage;
    provider = answer.answeredBy.provider;
    const verdict = await steps.check(run, answer);
    // What passed is handed on as the value core made of it, which core
    // then recognises and doesn't check again.
    const handed =
      verdict.verdict === "passed"
        ? { answer: verdict.output, checked: true }
        : { answer: answer.answer, checked: false };
    if (verdict.verdict === "refused") {
      // Nothing is written or kept. The answer goes back with what it cost,
      // and core's own check of the output fails the run there, its cost on
      // the run's usage event.
      await record("failed", "AI_ANSWER_UNUSABLE");
      return {
        output: answer.answer,
        usage: withLeftOut(usage, leftOutFields),
      };
    }
    // Only an answer core's check passed is kept for a later run.
    if (verdict.verdict === "passed") {
      await steps.cacheKeep(run, prepared, handed, answer);
    }
    const output = await steps.result(run, handed);
    await record("answered", null);
    return { output, usage: withLeftOut(usage, leftOutFields) };
  } catch (error) {
    if (!recorded) {
      await record(admitted ? "failed" : "refused", codeOf(error), true);
    }
    throw error;
  }
}
