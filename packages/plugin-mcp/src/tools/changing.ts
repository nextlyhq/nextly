/**
 * Which of the endpoint's tools change something: the one list that decides
 * what a call is counted as, and that it is refused to whoever may only read.
 *
 * @module tools/changing
 */

/** The name an agent calls the one tool that writes by. */
export const SUBMIT_FOR_REVIEW_TOOL = "submit_for_review";

/**
 * The tools that write. Any other name, one no tool has included, is a read, so
 * a test holds this to every tool the endpoint registers.
 */
export const CHANGING_TOOLS: ReadonlySet<string> = new Set([
  SUBMIT_FOR_REVIEW_TOOL,
]);
