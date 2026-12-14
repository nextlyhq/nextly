import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { AnswerCheck, ModelAnswer, PipelineRun } from "./types";

/** The reason core gives an answer that doesn't fit the task's output shape. */
const ANSWER_REFUSED = "ai-provider-answer-unreadable";

/**
 * The check step: the model's answer against the task's output shape, by
 * core's own check (`request.checkAnswer`), the very one core runs on the
 * output once the pipeline hands it back. Called once, right after the model
 * answers and before anything is written or kept. Its refusal is the
 * answer's verdict; any other failure (the run already ended) fails the run
 * as it says. A run with no check to call (a task core holds no declaration
 * for) has its answer unchecked here, and nothing is written or kept.
 */
export async function checkWithCore(
  run: PipelineRun,
  answer: ModelAnswer
): Promise<AnswerCheck> {
  const request = run.request;
  if (request.checkAnswer === undefined) return { verdict: "unavailable" };
  try {
    return {
      verdict: "passed",
      output: await request.checkAnswer(answer.answer),
    };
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
