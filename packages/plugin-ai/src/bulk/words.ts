import type { RunPauseReason } from "@nextlyhq/plugin-sdk";

import { microToUsd } from "../budgets/money";
import { monthName, monthOf, startsAgainOn } from "../ledger/month";
import { KEEP_MONTHS } from "../ledger/rollup";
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

/**
 * Why a job paused after several entries in a row, each longer than its task's
 * estimate, needed more than `budget` has left, where one of the usual length
 * would still fit.
 */
export function tooLongPause(budget: BudgetNamed, now: Date): RunPauseReason {
  return {
    code: "entries_too_long",
    text: `Several entries need more than is left of ${monthName(monthOf(now))}'s ${BUDGET_NAMES[budget]}. Raise it and resume, or just resume: the others go first, and one still too long fails.`,
  };
}

/** What a pause over a changed price is known by. */
export const PRICE_CHANGED = "price_changed";

/**
 * Why a job paused where an entry costs more now than was agreed to: what it
 * costs now, in full, as whoever resumes it agrees to that.
 */
export function pricePause(
  agreed: number | null,
  now: number | null
): RunPauseReason {
  return { code: PRICE_CHANGED, text: priceText(agreed, now) };
}

function priceText(agreed: number | null, now: number | null): string {
  if (now === null) {
    return "The price changed: the model has none any more. Resume to go on at a cost nobody knows, or give it a price in the AI settings first.";
  }
  const cost = `An entry is estimated at $${microToUsd(now)} now`;
  return agreed === null
    ? `The model has a price now, and had none when this was agreed to. ${cost}. Resume to go on at that price.`
    : `The price changed. ${cost}, and was at $${microToUsd(agreed)}. Resume to go on at the new price.`;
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

/** Why a job paused where its task is no longer one a job may run. */
export const NOT_FOR_JOBS_PAUSE: RunPauseReason = {
  code: "task_changed",
  text: "This task changed and can't run over many entries any more. What's done is kept. Cancel the job, or resume it once the task allows it again.",
};

/** Why a job so old that what it spent can't be told of it any more doesn't go on. */
export const TOO_OLD_PAUSE: RunPauseReason = {
  code: "job_too_old",
  text: `This job was started more than ${KEEP_MONTHS} months ago, and what it spent is no longer kept by job, so it can't go on. Cancel it, then start a new one with the entries that are left.`,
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

/** The code of an entry longer than its task's estimate, and than what a budget has left. */
export const TOO_LONG = "TOO_LONG_FOR_BUDGET";

/** The code of an entry that failed for a reason nobody foresaw. */
export const FAILED_UNEXPECTEDLY = "FAILED_UNEXPECTEDLY";

/** Why an entry failed, in plain words, by its code. */
const FAILURE_WORDS: Readonly<Record<string, string>> = {
  [ANSWER_UNUSABLE]:
    "The answer couldn't be used: it didn't match the expected shape",
  [TOO_LONG]: "The entry is longer than the budget has room for",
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
