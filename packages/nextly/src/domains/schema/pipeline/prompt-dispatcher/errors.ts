// Shared error classes for the PromptDispatcher contract.
//
// Lives in its own file so callers (the F3 pipeline orchestrator, F4
// reload-config code-first wiring, F5 UI-first dispatcher) can catch
// these without coupling to a specific dispatcher implementation.

/** How the refusal begins: why the confirmation was not asked. */
const TTY_REQUIRED_LEAD =
  "Schema confirmation needs an answer, and nobody can be asked (no terminal, CI, or --non-interactive).";

/** How the refusal ends: what a command run can do instead. */
const TTY_REQUIRED_ADVICE =
  "Run from an interactive terminal without CI or --non-interactive, or use code-first migration files via `nextly migrate:create`.";

/**
 * Thrown when a prompt is required but nobody can be asked: no terminal, `CI`
 * set, or `--non-interactive`. Carries an actionable message directing users
 * to either run where a person can answer or use code-first migration files
 * via `nextly migrate:create`.
 */
export class TTYRequiredError extends Error {
  /**
   * Every rename the refused confirmation would have asked about, for a caller that words the
   * refusal its own way: the message lists only the first few, as text.
   */
  readonly renames: readonly RefusedRename[];

  constructor(detail: string, renames: readonly RefusedRename[] = []) {
    super(`${TTY_REQUIRED_LEAD} ${detail} ${TTY_REQUIRED_ADVICE}`);
    this.name = "TTYRequiredError";
    this.renames = renames;
  }
}

/** A column a refused confirmation would have asked to rename, on its table. */
export interface RefusedRename {
  tableName: string;
  fromColumn: string;
  toColumn: string;
}

/**
 * The detail a `TTYRequiredError` message carries, without its lead and its
 * advice: for a caller that words the refusal its own way. A message of any
 * other shape is returned trimmed, as it is.
 */
export function ttyRequiredDetail(message: string): string {
  let detail = message.trim();
  if (detail.startsWith(TTY_REQUIRED_LEAD)) {
    detail = detail.slice(TTY_REQUIRED_LEAD.length);
  }
  if (detail.endsWith(TTY_REQUIRED_ADVICE)) {
    detail = detail.slice(0, -TTY_REQUIRED_ADVICE.length);
  }
  return detail.trim();
}

/**
 * The renames a `TTYRequiredError` in `err`'s cause chain carries, `err` itself first; none where
 * there is no such error. Read through the chain because a SQLite apply runs in the adapter's
 * transaction, which wraps what its work threw. Bounded, so a chain that loops back ends the search.
 */
export function ttyRequiredRenames(err: unknown): readonly RefusedRename[] {
  let current: unknown = err;
  for (let depth = 0; depth < 10 && current !== undefined; depth++) {
    if (current instanceof TTYRequiredError) return current.renames;
    current = current instanceof Error ? current.cause : undefined;
  }
  return [];
}

/**
 * Thrown when the user cancels a prompt mid-flow (e.g., Ctrl+C in clack).
 * The pipeline catches this and reports apply as cancelled-by-user.
 */
export class PromptCancelledError extends Error {
  constructor() {
    super("Schema apply cancelled by user");
    this.name = "PromptCancelledError";
  }
}
