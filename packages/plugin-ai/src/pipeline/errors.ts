import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { AIModelRole } from "nextly/ai-contract";

/**
 * The codes a run can end with, each with a docs page. They are Nextly's
 * command-line error codes too (the `ai` area of its error registry), so a
 * run started from the terminal, the admin or an agent names the same code,
 * and a script or a person can look it up in one place.
 */
export const AI_RUN_CODES = [
  "AI_TASK_NOT_DESCRIBED",
  "AI_TARGET_NOT_AN_ENTRY",
  "AI_TARGET_NOT_FOUND",
  "AI_RUN_HAS_NO_READER",
  "AI_CALLER_NOT_RECHECKABLE",
  "AI_CALLER_NO_LONGER_STANDS",
  "AI_RESULT_TARGET_UNAVAILABLE",
  "AI_IMAGE_INPUT_UNAVAILABLE",
  "AI_BUDGET_USED_UP",
  "AI_MODEL_NOT_PRICED",
  "AI_PROVIDER_REFUSED",
  "AI_PROVIDER_TIMED_OUT",
  "AI_PROVIDER_UNREACHABLE",
  "AI_PROVIDER_FAILED",
] as const;

/** One of {@link AI_RUN_CODES}. */
type AIRunCode = (typeof AI_RUN_CODES)[number];

/**
 * The status each code answers with over HTTP: 400 when the run asks what
 * its task can't do, 401 when its caller no longer stands, 404 when what it
 * names isn't there for its caller, 429 when a monthly budget has no room
 * left for it (a quota, as a provider's own spending limit answers, and
 * one that frees itself at the start of the next month), 502 when the
 * provider failed, 504 when it took too long, 503 when the site can't do
 * what the task asks yet (a model a budget applies to has no price until
 * the owner gives it one).
 */
const STATUS: Record<AIRunCode, number> = {
  AI_TASK_NOT_DESCRIBED: 503,
  AI_TARGET_NOT_AN_ENTRY: 400,
  AI_TARGET_NOT_FOUND: 404,
  AI_RUN_HAS_NO_READER: 400,
  AI_CALLER_NOT_RECHECKABLE: 503,
  AI_CALLER_NO_LONGER_STANDS: 401,
  AI_RESULT_TARGET_UNAVAILABLE: 503,
  AI_IMAGE_INPUT_UNAVAILABLE: 503,
  AI_BUDGET_USED_UP: 429,
  AI_MODEL_NOT_PRICED: 503,
  AI_PROVIDER_REFUSED: 502,
  AI_PROVIDER_TIMED_OUT: 504,
  AI_PROVIDER_UNREACHABLE: 502,
  AI_PROVIDER_FAILED: 502,
};

/**
 * A run's failure as people and scripts read it: a plain message and the
 * code, which is public in every answer, so the admin shows the same code
 * the terminal prints, and its docs page is the code's own
 * (`AI_PROVIDER_TIMED_OUT` is `/docs/cli/errors/ai-provider-timed-out`).
 * The message names the provider and the role at most; nothing the run sent
 * or got back, and never a key, is put in it or in the log context.
 */
function aiRunError(
  code: AIRunCode,
  publicMessage: string,
  logContext: Record<string, unknown>,
  publicData?: Record<string, unknown>
): NextlyError {
  return new NextlyError({
    code,
    statusCode: STATUS[code],
    publicMessage,
    ...(publicData === undefined ? {} : { publicData }),
    logContext: {
      reason: code.toLowerCase().replace(/_/g, "-"),
      ...logContext,
    },
  });
}

/** Who a provider failure names: the provider asked last, and the task's role. */
export interface FailedCall {
  readonly provider: string;
  readonly role: AIModelRole;
}

/** The provider refused the run: its key (401, 403) or the request itself (another 4xx). */
export function providerRefused(
  call: FailedCall,
  status: number | null,
  keyRefused: boolean
): NextlyError {
  return aiRunError(
    "AI_PROVIDER_REFUSED",
    keyRefused
      ? `The AI provider "${call.provider}" refused its key for the "${call.role}" role: it may have been revoked or mistyped. Nothing was written.`
      : `The AI provider "${call.provider}" refused the "${call.role}" role's request. Nothing was written.`,
    { ...call, status }
  );
}

/** Every try at the provider ran past its time limit, or the call's deadline came first. */
export function providerTimedOut(
  call: FailedCall,
  attempts: number
): NextlyError {
  return aiRunError(
    "AI_PROVIDER_TIMED_OUT",
    `The AI provider "${call.provider}" didn't answer the "${call.role}" role's request in time, ${tries(attempts)}. Nothing was written.`,
    { ...call, attempts }
  );
}

/** The provider couldn't be reached at all. */
export function providerUnreachable(
  call: FailedCall,
  attempts: number
): NextlyError {
  return aiRunError(
    "AI_PROVIDER_UNREACHABLE",
    `The AI provider "${call.provider}" couldn't be reached for the "${call.role}" role, ${tries(attempts)}. Nothing was written.`,
    { ...call, attempts }
  );
}

/** The provider answered with a failure of its own (busy, or failing). */
export function providerFailed(
  call: FailedCall,
  status: number | null,
  attempts: number
): NextlyError {
  return aiRunError(
    "AI_PROVIDER_FAILED",
    `The AI provider "${call.provider}" failed to answer the "${call.role}" role's request${status === null ? "" : ` (status ${status})`}, ${tries(attempts)}. Nothing was written.`,
    { ...call, status, attempts }
  );
}

/**
 * Core handed the run no description of its task (its instructions, shapes
 * and fields): a Nextly older than this package. Nothing can be sent without
 * them, so nothing is.
 */
export function taskNotDescribed(task: string): NextlyError {
  return aiRunError(
    "AI_TASK_NOT_DESCRIBED",
    `The AI task "${task}" can't run: this version of Nextly doesn't describe its AI tasks to @nextlyhq/plugin-ai. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was sent to a model.`,
    { task }
  );
}

/**
 * The task reads an entry's fields, and the run names no one entry or
 * Single: a whole collection (`collection`), or nothing at all (null).
 */
export function targetNotAnEntry(
  task: string,
  collection: string | null
): NextlyError {
  const named = collection === null ? "none" : `"${collection}" without one`;
  return aiRunError(
    "AI_TARGET_NOT_AN_ENTRY",
    `The AI task "${task}" reads the fields of one entry, and this run names ${named}, so there was nothing to read. Run it on one entry, or on a Single. Nothing was sent to a model.`,
    { task, collection }
  );
}

/**
 * What the run names isn't there for its caller: a collection or Single the
 * site doesn't have (or whose record couldn't be read), or an entry that is
 * gone or that the caller may not read, which core answers alike.
 */
export function targetNotFound(task: string, collection: string): NextlyError {
  return aiRunError(
    "AI_TARGET_NOT_FOUND",
    `The AI task "${task}" can't run: what this run names in "${collection}" isn't there, or isn't one its caller may read. Nothing was read or sent to a model.`,
    { task, collection }
  );
}

/**
 * The task reads content, and the run came with no reader for it: trusted
 * server code started it, which names no one to read as.
 */
export function runHasNoReader(request: {
  readonly task: { readonly owner: string; readonly name: string };
}): NextlyError {
  const task = `${request.task.owner}/${request.task.name}`;
  return aiRunError(
    "AI_RUN_HAS_NO_READER",
    `The AI task "${task}" reads content, and this run names no one to read it as: it was started as trusted server code. Run it as a person or with an API key. Nothing was read or sent to a model.`,
    { task }
  );
}

/**
 * Core handed the run no way to ask again whether its caller still stands: a
 * Nextly older than this package. A run that reads content or calls a model
 * on a caller nobody can re-check is refused.
 */
export function callerNotRecheckable(task: string): NextlyError {
  return aiRunError(
    "AI_CALLER_NOT_RECHECKABLE",
    `The AI task "${task}" can't run: this version of Nextly can't confirm, during a run, that whoever it runs for may still use it. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was read or sent to a model.`,
    { task }
  );
}

/**
 * The run's caller no longer stands (their API key revoked, expired or
 * changed, their account no longer active), asked again before a model call.
 * Core's refusal says nothing of which, and nor does this.
 */
export function callerNoLongerStands(task: string): NextlyError {
  return aiRunError(
    "AI_CALLER_NO_LONGER_STANDS",
    `The AI task "${task}" stopped: whoever it runs for may no longer use it (their API key revoked, expired or changed, or their account no longer active). Nothing more was sent to a model.`,
    { task }
  );
}

/** The task keeps its result where this site can't: its Nextly hands the run no place for it. */
export function resultTargetUnavailable(
  task: string,
  target: string
): NextlyError {
  return aiRunError(
    "AI_RESULT_TARGET_UNAVAILABLE",
    `The AI task "${task}" keeps its result as a ${target}, and this version of Nextly gives it no place to. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was sent to a model, and nothing was written.`,
    { task, target }
  );
}

/** The task's result is for a field the site never shows AI, or shows it in part. */
export function resultFieldHeldBack(task: string, field: string): NextlyError {
  return NextlyError.invalidInput({
    message: `The AI task "${task}" can't make a result for "${field}": this site holds that field, or something in it, back from AI. Nothing was sent to a model, and nothing was written.`,
    logContext: { reason: "ai-result-field-held-back", task },
  });
}

/**
 * The task needs a model to see an image, and every request this version
 * builds is text: a model would describe an image it never saw.
 */
export function imageInputUnavailable(task: string): NextlyError {
  return aiRunError(
    "AI_IMAGE_INPUT_UNAVAILABLE",
    `The AI task "${task}" needs a model to see an image, which this version of @nextlyhq/plugin-ai can't send yet. Nothing was sent to a model, and nothing was written.`,
    { task }
  );
}

/** Which monthly budget a run would take past its limit, as a message names it. */
export type BudgetNamed = "site" | "person" | "task";

/** How a refusal names each budget: the site's, the person's own, the task's. */
export const BUDGET_WORDS: Record<BudgetNamed, string> = {
  site: "the site's monthly AI budget",
  person: "your monthly AI budget",
  task: "this task's monthly AI budget",
};

/** What a used-up refusal says of the budget: how much is used of what, and when it starts again. */
export interface BudgetUse {
  readonly budget: BudgetNamed;
  /** This month's estimated spend and the limit, in dollars as a message shows them (`$12.50`). */
  readonly used: string;
  readonly limit: string;
  /** The day the budget starts again, as a message shows it (`1 January 2027`). */
  readonly startsAgain: string;
  /** Seconds until then, which a REST answer gives as `Retry-After`. */
  readonly retryAfterSeconds: number;
  /**
   * Whether the run was refused at the size it was measured at, having fit at
   * its task's estimate: a shorter one may still go. For the log.
   */
  readonly measured?: boolean;
}

/**
 * The run's estimated cost would take a monthly budget past its limit: the
 * site's, the person's own or the task's. Refused before anything is sent,
 * so the run costs nothing.
 *
 * The message gives the amounts (estimates, and says so) only of the
 * person's own budget, which is their own spend: the site's and a task's
 * are everyone's, which the person refused may not manage, so of those it
 * says only that the run would pass the limit and when the budget starts
 * again.
 * The amounts of every budget go to the server's log alone, never in the
 * answer's data.
 */
export function budgetUsedUp(task: string, use: BudgetUse): NextlyError {
  const why =
    use.budget === "person"
      ? `it would take ${BUDGET_WORDS.person} past its limit. ${use.used} of ${use.limit} is used this month (estimated), and the budget starts again on ${use.startsAgain} (UTC).`
      : `it would take ${BUDGET_WORDS[use.budget]} past its limit. The budget starts again on ${use.startsAgain} (UTC).`;
  return aiRunError(
    "AI_BUDGET_USED_UP",
    `The AI task "${task}" wasn't run: ${why} Nothing was sent to a model.`,
    {
      task,
      budget: use.budget,
      used: use.used,
      limit: use.limit,
      measured: use.measured === true,
    },
    // Core answers a refusal carrying this with `Retry-After` over REST.
    { retryAfterSeconds: use.retryAfterSeconds }
  );
}

/**
 * A monthly budget applies to the run, and a model it may call has no price,
 * so its cost can't be estimated against the budget. Refused before anything
 * is sent; a price of zero is a price, for a model run locally.
 */
export function modelNotPriced(
  task: string,
  provider: string,
  model: string
): NextlyError {
  return aiRunError(
    "AI_MODEL_NOT_PRICED",
    `The AI task "${task}" wasn't run: a monthly AI budget applies to it, and the model "${model}" on the AI provider "${provider}" has no price, so its cost can't be estimated. Give the model a price in the AI settings (a local model can be given a price of zero). Nothing was sent to a model.`,
    { task, provider, model }
  );
}

/** How many tries a message counts: "after 3 tries", or "on its one try". */
function tries(attempts: number): string {
  return attempts === 1 ? "on its one try" : `after ${attempts} tries`;
}
