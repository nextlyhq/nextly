/**
 * Whether a document taken offline keeps the change that waits on it.
 *
 * @module domains/versions/waiting-change-offline
 */

import { workflowAttachedTo } from "../workflows/registry";

/**
 * Whether taking a document of this collection or Single offline moves its status alone: the change
 * that waits on it goes on waiting whole, later saves are added to it, translated document or not,
 * and the next publish puts all of it live or a discard deletes it.
 *
 * Where a workflow is attached, an entry's take-down writes the waiting change of its language into
 * the entry.
 */
export function keepsWaitingChangeOffline(
  kind: "collection" | "single",
  slug: string
): boolean {
  return workflowAttachedTo(kind, slug) === undefined;
}

/**
 * Whether a write naming `status` leaves every waiting change of such a document waiting: one that
 * takes it offline, where it keeps them. What moves every language at once carries a status alone,
 * so it writes nothing over them. A missing status is no take-down and answers no, so what asks
 * this before it refuses goes on refusing.
 */
export function leavesChangesWaiting(
  kind: "collection" | "single",
  slug: string,
  status: unknown
): boolean {
  return (
    typeof status === "string" &&
    status !== "published" &&
    keepsWaitingChangeOffline(kind, slug)
  );
}
