/**
 * Why the header & footer carry-over (`carry-over`) last stopped before it
 * finished, as the server records it and the admin says it.
 *
 * Its own module, free of server imports, so the admin's notice takes the
 * route's address, its answer and the words without the store's reads.
 *
 * A reason is one of a fixed set of codes, never an error's own text: what a
 * failure says can name tables, columns or SQL, and the people the notice is
 * for need to know what happened and that pages are safe, not the internals.
 * The detail stays in the server log, where the pass already writes it.
 *
 * @module default-layout/carry-over-notice-contract
 */

/**
 * Each reason a pass records:
 * - `database-behind`: the database lacks a field this release reads, until
 *   `nextly migrate` (or, in development, the start's own apply) adds it;
 * - `changed-meanwhile`: pages, the settings or the sets were being changed
 *   while it ran, so it left them for the next pass;
 * - `failed`: anything else stopped it.
 */
const CARRY_OVER_PROBLEMS = [
  "database-behind",
  "changed-meanwhile",
  "failed",
] as const;

/** One of {@link CARRY_OVER_PROBLEMS}. */
export type CarryOverProblem = (typeof CARRY_OVER_PROBLEMS)[number];

/** Whether a stored value is a reason this code writes. */
export function isCarryOverProblem(value: unknown): value is CarryOverProblem {
  return (CARRY_OVER_PROBLEMS as readonly unknown[]).includes(value);
}

/** Where the admin asks why the conversion has not finished. */
export const CARRY_OVER_NOTICE_ROUTE_PATH = "/default-layout/carry-over-notice";

/**
 * The route's answer: why the conversion has not finished, or null. Null too,
 * in the same shape, for a caller who may not manage the site, so the answer
 * tells them nothing.
 */
export interface CarryOverNoticeRead {
  readonly problem: CarryOverProblem | null;
}

/** Each reason in plain words, as the notice's sentence carries it. */
const PROBLEM_WORDS: { readonly [P in CarryOverProblem]: string } = {
  "database-behind": "the database hasn't been updated for this release yet",
  "changed-meanwhile": "some pages or settings were being changed while it ran",
  failed: "an unexpected error stopped it (the server log has the details)",
};

/** The notice, naming `problem` in plain words. */
export function carryOverNotice(problem: CarryOverProblem): string {
  return `Header and footer conversion didn't finish: ${PROBLEM_WORDS[problem]}. Pages keep their current header and footer. It retries at the next start.`;
}
