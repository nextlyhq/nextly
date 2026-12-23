/**
 * A tool's four hints, set from its operation's risk level and effects.
 *
 * Clients act on these without asking: some chat apps run a tool marked
 * read-only with no confirmation, so a wrong read-only hint is a security
 * bug, not a cosmetic one. Every hint is therefore set explicitly, never left
 * to the protocol's defaults (which assume the worst for some and the best for
 * none).
 *
 * @module hints
 * @experimental
 */
import type { AgentOperation, RiskLevel } from "./operation";

/** The four hints, every one stated. */
export interface ToolHints {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

/** The levels lowest first, as core orders them. */
const LEVEL_ORDER: readonly RiskLevel[] = [
  "read",
  "draft",
  "change",
  "critical",
];

/**
 * The highest level any run of `operation` can reach: its declared level, or
 * a higher one a raise rule names. Hints are fixed for every call, so they
 * follow this rather than the declared level alone.
 */
export function highestLevel(
  operation: Pick<AgentOperation, "level" | "raise">
): RiskLevel {
  let highest = LEVEL_ORDER.indexOf(operation.level);
  for (const rule of operation.raise ?? []) {
    highest = Math.max(highest, LEVEL_ORDER.indexOf(rule.level));
  }
  return LEVEL_ORDER[highest] ?? "critical";
}

/**
 * The hints for `operation`:
 *
 * - read-only only when no run can rise above `read`, it destroys nothing and
 *   it spends none of the site's AI budget, so a read that some inputs turn
 *   into a write, a mislabelled read that removes data, or one whose every
 *   call costs budget, is never run unasked;
 * - destructive when it removes or overwrites data that exists;
 * - idempotent when it is read-only (reading twice changes nothing) or says
 *   running it twice changes nothing more;
 * - open-world when it reaches outside the site (email, webhooks, outside
 *   addresses).
 */
export function hintsFor(
  operation: Pick<AgentOperation, "level" | "raise" | "effects">
): ToolHints {
  const { destroys, spendsAi } = operation.effects;
  const readOnly = highestLevel(operation) === "read" && !destroys && !spendsAi;
  return {
    readOnlyHint: readOnly,
    destructiveHint: operation.effects.destroys,
    idempotentHint: readOnly || operation.effects.idempotent,
    openWorldHint: operation.effects.outside,
  };
}
