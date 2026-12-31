import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Tracer } from "@opentelemetry/api";
import {
  AI_FIELDS_LEFT_OUT_MAX,
  type AIProviderRunOutcome,
  type AIRunUsage,
} from "nextly/ai-contract";

import { endRunSpan, startRunSpan } from "./spans";
import { forgetCachedAnswer } from "./steps/cache";
import type {
  KeptResult,
  ModelAnswer,
  PipelineRun,
  PipelineSteps,
  Prepared,
  RunData,
  RunEnd,
  RunRecord,
} from "./types";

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

/** The run's span attribute naming its ledger row: an id, never content. */
const RUN_ID = "nextly.ai.run.id";

/** The run's span attribute saying its usage row couldn't be written. */
const RECORD_FAILED = "nextly.ai.record_failed";

/** The code a failed run's record and span carry: its error's own, when it has one. */
function codeOf(error: unknown): string {
  return NextlyError.is(error) ? String(error.code) : "INTERNAL_ERROR";
}

/** What a run has come to by its end, for its record. */
type RunSoFar = Pick<
  RunRecord,
  "provider" | "usage" | "result" | "code" | "leftOutFields" | "kept"
>;

/** A run's record: who and what it was, and what it came to. */
function recordOf(
  { task, role, request }: PipelineRun,
  { kept, ...soFar }: RunSoFar
): RunRecord {
  return {
    task: { owner: task.owner, name: task.name, version: task.version },
    role: role.role,
    model: soFar.usage.model ?? role.model,
    ...soFar,
    personId: request.personId,
    agentId: request.agent?.id ?? null,
    ...(kept === undefined ? {} : { kept }),
  };
}

/** What core is handed of a suggestion a run kept: its id, where it kept one. */
function suggestionOf(
  kept: KeptResult | undefined
): Pick<AIProviderRunOutcome, "suggestionId"> {
  const suggestionId = kept?.suggestionId ?? null;
  return suggestionId === null ? {} : { suggestionId };
}

/** What a probe reports as used: nothing, since it sends nothing. */
const NOTHING_USED: AIRunUsage = {
  model: null,
  tokensIn: 0,
  tokensOut: 0,
  estimatedCostMicroUsd: null,
};

/**
 * What a run would send, gathered in the one order: the content first, then the
 * site's instructions for it, since which of them apply depends on the content.
 * `told` hears of the content as soon as it is gathered.
 */
async function gathered(
  run: PipelineRun,
  steps: Pick<PipelineSteps, "data" | "instructions">,
  told?: (data: RunData) => void
): Promise<Prepared> {
  const data = await steps.data(run);
  told?.(data);
  return { data, siteInstructions: await steps.instructions(run, data) };
}

/**
 * A probe: whether a saved answer exists for this run, found exactly as a run
 * finds one, with nothing sent, spent or recorded.
 *
 * It takes the run's own first steps, in the run's order: the permissions,
 * then the content and the site's instructions for it, gathered as the run's
 * caller through core's reader (so a probe can learn of no content the caller
 * couldn't read, and is refused where a run is), then the cache, keyed on
 * what would be sent. It stops there: no budget is asked, since nothing is
 * spent; no model is called; no result is written; and no ledger row is
 * recorded. A task that may not be cached, or a run that asks for a new
 * result, has nothing saved to find.
 */
export async function probePipeline(
  run: PipelineRun,
  steps: Pick<
    PipelineSteps,
    "permissions" | "instructions" | "data" | "cacheLook"
  >
): Promise<AIProviderRunOutcome> {
  await steps.permissions(run);
  const cached = await steps.cacheLook(run, await gathered(run, steps));
  return { output: { cached: cached !== undefined }, usage: NOTHING_USED };
}

/**
 * One run, in one order, whoever started it (an admin button, the command
 * line, an agent, a bulk job):
 *
 * 1. permissions, a precondition, before anything is read or sent (core has
 *    already checked the person may use AI on the target);
 * 2. the content to send and 3. the site's instructions for it, gathered
 *    (reads only), since the cache is keyed by what would be sent; the
 *    instructions come second because which protected terms they list
 *    depends on the content sent;
 * 4. the cache, which may answer at no cost: no budget is asked then, as
 *    nothing is spent;
 * 5. the budget, for a run with no saved answer: a precondition of the call,
 *    asked at the task's estimate;
 * 6. the request, in its instruction and data parts, and the budget checked
 *    again against its real size, its output capped where a budget applies;
 * 7. the call, with a time limit and at most two retries;
 * 8. core's check of the answer against the task's shape, a cached answer
 *    as a fresh one, then keeping a fresh one that passed for a later run;
 * 9. the result, handed where the task says;
 * 10. the record, however the run ended.
 *
 * Only an answer core's check passed reaches the cache or the result. One it
 * refuses goes back with what it cost, and core fails the run; with no check
 * to call, the answer goes back as it came, for core to check at the end.
 *
 * Each step is a function in `steps`, so a step filled in later takes the
 * same place. Both of the budget's checks stand between the cache and the
 * call, so no model is asked without them. A run refused before it was
 * gathered, or by the budget before its request was sent, is recorded as
 * refused; one that fails after is recorded as failed, with what the model had
 * used by then, which core is told too. The run's span starts first and ends
 * with the record.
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
  // How the run is recorded where it fails now: refused until it is let
  // through, and again while the budget judges its request.
  let failsAs: "refused" | "failed" = "refused";
  let modelAnswered = false;
  let recorded = false;
  let kept: KeptResult | undefined;

  // A record that can't be written never fails the run: a run that failed
  // has its own failure for its caller to see, and one that succeeded has
  // been paid for and its result handed on, so failing it now would only
  // hide a done result. The failure is noted on the span, the usage step
  // having logged it with the run's id.
  //
  // What the record made of the run comes back here: the cost its ledger
  // row was given goes on the usage core is handed, so core's usage event
  // and the ledger give the run one cost, and the row's id goes on the
  // run's span, so a trace leads to the run's row.
  const record = async (result: RunEnd, code: string | null) => {
    recorded = true;
    const ended = recordOf(run, {
      provider,
      usage,
      result,
      code,
      leftOutFields,
      kept,
    });
    try {
      const row = await steps.usage(ended);
      usage = { ...usage, estimatedCostMicroUsd: row.estimatedCostMicroUsd };
      if (row.runId !== null) span.setAttribute(RUN_ID, row.runId);
    } catch {
      span.addEvent("nextly.ai.record_failed");
      span.setAttribute(RECORD_FAILED, true);
    } finally {
      endRunSpan(span, ended);
    }
  };

  try {
    await steps.permissions(run);
    failsAs = "failed";
    const prepared = await gathered(run, steps, data => {
      leftOutFields = data.leftOut.length;
    });

    // The answer, from the cache or from the model. Either goes through
    // core's own check before anything is done with it.
    const cached = await steps.cacheLook(run, prepared);
    let fresh: ModelAnswer | undefined;
    if (cached === undefined) {
      // Both of the budget's checks are preconditions of the call: a run
      // either refuses has sent nothing, and is recorded as refused.
      failsAs = "refused";
      await steps.budget(run);
      const request = await steps.spend(run, steps.request(run, prepared));
      failsAs = "failed";
      fresh = await steps.call(run, request, span);
      modelAnswered = true;
      usage = fresh.usage;
      provider = fresh.answeredBy.provider;
    }
    const raw = fresh === undefined ? cached?.answer : fresh.answer;
    const ended: RunEnd = fresh === undefined ? "cached" : "answered";
    const verdict = await steps.check(run, raw);
    if (verdict.verdict === "refused") {
      // A kept answer core's check now refuses is dropped, so the next run
      // asks the model rather than finding it again.
      if (cached !== undefined) await forgetCachedAnswer(cached);
      // Nothing is written or kept. The answer goes back with what it cost,
      // and core's own check of the output fails the run there, its cost on
      // the run's usage event.
      await record("failed", "AI_ANSWER_UNUSABLE");
      return { output: raw, usage: withLeftOut(usage, leftOutFields) };
    }
    if (verdict.verdict === "unavailable") {
      // With no check to call, the answer reaches neither the cache nor the
      // result: it goes back as it came, for core to check at the end.
      await record(ended, null);
      return { output: raw, usage: withLeftOut(usage, leftOutFields) };
    }
    // What passed is kept and written as the value core's check made of it.
    const handed = { answer: verdict.output };
    if (fresh !== undefined) {
      await steps.cacheKeep(run, prepared, handed, fresh);
    }
    kept = await steps.result(run, handed, raw, {
      provider,
      model: usage.model ?? run.role.model,
    });
    await record(ended, null);
    // Core is handed back the answer it checked, never the value its check
    // made: core knows the answer it checked and hands on its own value, so
    // the shape's transforms run once. A transformed value handed back would
    // be checked again against the shape, and one that is no longer an
    // object (an answer made into a number) can't be told apart from a new
    // answer.
    return {
      output: raw,
      usage: withLeftOut(usage, leftOutFields),
      ...suggestionOf(kept),
    };
  } catch (error) {
    if (!recorded) await record(failsAs, codeOf(error));
    // A failed run hands core no outcome, so what its model used is told on
    // its own, with the ledger row's cost: the run's usage event then says
    // what was paid for, whatever failed after the answer.
    if (modelAnswered) {
      run.request.used?.(withLeftOut(usage, leftOutFields));
    }
    throw error;
  }
}
