/**
 * The operations that wait for a person's yes on the site's approval page,
 * and what each door does about them.
 *
 * On a live site the approval page takes exactly the operations the
 * operation list marks `critical`, and a run a raise rule lifts to
 * `critical` waits for it too. A tool's definition is fixed for every call,
 * so a tool is judged by the highest level any run of its operation can
 * reach, as its hints are.
 *
 * - The AI-app door (`chat`) serves none of them: AI apps can't bring a
 *   person to the approval page, and the app's own "Allow?" box can be
 *   answered by the app's settings rather than by the person, so it never
 *   counts as the yes. One that reaches the door anyway is refused before it
 *   runs, with the places it can be done instead.
 * - The site's command door and a deploy (`site`, `deploy`) serve them, and
 *   their tools carry Claude Code's "requires user interaction" flag, so the
 *   person's coding tool asks before each call as well. The flag is only an
 *   extra layer: the operation engine still holds the run for the page.
 * - On the person's own machine (`local`) nothing waits for the page, so no
 *   tool carries the flag.
 *
 * @module approvals
 * @experimental
 */
import { highestLevel } from "nextly/agent-tools";
import { NextlyError } from "nextly/errors";

import type { AgentOperation, Door } from "./operation";

/** The `_meta` key Claude Code reads to ask the person before every call of a tool. */
export const REQUIRES_USER_INTERACTION = "anthropic/requiresUserInteraction";

/** Whether some run of `operation` waits for the approval page on a live site: it can reach `critical`. */
export function needsApprovalPage(
  operation: Pick<AgentOperation, "level" | "raise">
): boolean {
  return highestLevel(operation) === "critical";
}

/** Whether `door` never serves an operation that needs the approval page. */
export function withholdsApprovalPageOperations(door: Door): boolean {
  return door === "chat";
}

/**
 * Whether `operation`'s tool on `door` asks the person before each call:
 * one that needs the approval page, on a door where runs go to a live site.
 */
export function asksPersonFirst(
  operation: Pick<AgentOperation, "level" | "raise">,
  door: Door
): boolean {
  return door !== "local" && needsApprovalPage(operation);
}

/** What to do instead, for an operation the AI-app door refuses because it needs the approval page. */
export const APPROVAL_PAGE_NEXT =
  "Don't call this again from here, and don't ask the person to approve it in this app: an approval here doesn't count. Ask the person to do it in the site's admin, or with the `nextly` CLI signed in as them, where the site asks them for its approval.";

/**
 * The refusal for an operation that needs the approval page, called on the
 * AI-app door. Nothing has run when it is given.
 */
export function approvalPageRefusal(): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage:
      "This action needs a person's approval on the site's approval page, which AI apps can't reach, so it can't run from here.",
  });
}
