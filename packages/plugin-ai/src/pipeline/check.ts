import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { AnswerCheck, PipelineRun } from "./types";

/** The reason core gives an answer that doesn't fit the task's output shape. */
const ANSWER_REFUSED = "ai-provider-answer-unreadable";

/**
 * The check step: an answer (the model's, or the cache's) against the task's
 * output shape, by
 * core's own check (`request.checkAnswer`), the very one core runs on the
 * output once the pipeline hands it back. Called once, right after the model
 * answers and before anything is written or kept. What it passes comes back
 * as the value core made of the answer (its shape's transforms run once),
 * and that value is what is kept and written; core is handed back the answer
 * it checked, which it knows, and answers with its own value, so the shape
 * runs once. Its refusal is the
 * answer's verdict; any other failure (the run already ended) fails the run
 * as it says. A run with no check to call (a task core holds no declaration
 * for) has its answer unchecked here; it goes back to core as it came, and
 * reaches neither the cache nor the result.
 */
export async function checkWithCore(
  run: PipelineRun,
  answer: unknown
): Promise<AnswerCheck> {
  const request = run.request;
  if (request.checkAnswer === undefined) return { verdict: "unavailable" };
  try {
    const checked = await request.checkAnswer(answer);
    return { verdict: "passed", output: checked.value };
  } catch (error) {
    if (
      NextlyError.is(error) &&
      error.logContext?.["reason"] === ANSWER_REFUSED
    ) {
      return { verdict: "refused" };
    }
    throw error;
  }
}
