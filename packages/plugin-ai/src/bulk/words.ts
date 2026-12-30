import type { RunPauseReason } from "@nextlyhq/plugin-sdk";

import { monthName, monthOf, startsAgainOn } from "../ledger/month";
import type { BudgetNamed } from "../pipeline/errors";

/** Whose budget ran out, as a paused job says it. */
const BUDGET_NAMES: Readonly<Record<BudgetNamed, string>> = {
  site: "site budget",
  person: "budget for the person who started this",
  task: "budget for this task",
};

/** Why a job paused as a budget ran out at `now`, and from when it can go on. */
export function budgetPause(budget: BudgetNamed, now: Date): RunPauseReason {
  const month = monthOf(now);
  return {
    code: `${budget}_budget_used_up`,
    text: `${monthName(month)}'s ${BUDGET_NAMES[budget]} is used up. Resume it from ${startsAgainOn(month)}, or after the budget is raised.`,
  };
}

/** Why a job paused where a budget applies and a model has no price. */
export const PRICE_PAUSE: RunPauseReason = {
  code: "model_not_priced",
  text: "A budget applies, and the model has no price. Give it one in the AI settings, then resume.",
};

/** Why a job paused where the site can't run its task now. */
export const UNAVAILABLE_PAUSE: RunPauseReason = {
  code: "ai_not_available",
  text: "AI can't run this task on this site now. Check the AI settings, then resume.",
};

/** Why a job paused after its provider failed several times in a row. */
export function outagePause(lastCode: string): RunPauseReason {
  return lastCode === "AI_PROVIDER_REFUSED"
    ? {
        code: "provider_refuses",
        text: "The provider refuses the requests. Check its key in the AI settings, then resume.",
      }
    : {
        code: "provider_not_answering",
        text: "The provider isn't answering. What's done is kept. Resume to go on.",
      };
}

/** The code of an answer that didn't fit its task's shape, which was paid for. */
export const ANSWER_UNUSABLE = "AI_ANSWER_UNUSABLE";

/** The code of an entry that failed for a reason nobody foresaw. */
export const FAILED_UNEXPECTEDLY = "FAILED_UNEXPECTEDLY";

/** Why an entry failed, in plain words, by its code. */
const FAILURE_WORDS: Readonly<Record<string, string>> = {
  [ANSWER_UNUSABLE]:
    "The answer couldn't be used: it didn't match the expected shape",
  [FAILED_UNEXPECTEDLY]: "Something went wrong; the server's log says what",
  AI_PROVIDER_REFUSED: "The provider refused the request",
  AI_PROVIDER_TIMED_OUT: "The provider didn't answer in time",
  AI_PROVIDER_UNREACHABLE: "The provider couldn't be reached",
  AI_PROVIDER_FAILED: "The provider failed to answer",
  NOT_FOUND: "The entry isn't there, or can't be read by who started this",
  AI_TARGET_NOT_FOUND:
    "The entry isn't there, or can't be read by who started this",
  FORBIDDEN: "Who started this may not change the entry",
  INVALID_INPUT: "The entry has no place for the result",
  VALIDATION_ERROR: "The entry has no place for the result",
};

/** Why entries failed under `code`, in plain words. */
export function failureWords(code: string): string {
  return FAILURE_WORDS[code] ?? "The entry couldn't be done";
}
