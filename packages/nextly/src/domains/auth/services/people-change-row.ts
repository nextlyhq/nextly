/**
 * The security row for a change to people or their access: an account made,
 * invited, changed, switched off or on, a role given or taken, a role made,
 * changed or deleted.
 *
 * One writer for all of them, so every such row names its actor alike: a
 * person, a key by its maker with the key's id in the metadata, or core for
 * trusted server code (`securityActorColumns`). Written in the change's
 * transaction, so it commits with the change and a change rolled back leaves
 * none. A row that cannot be stored never fails the change: the writer
 * absorbs its own failures.
 *
 * @module domains/auth/services/people-change-row
 */

import { getService } from "../../../di";
import { drizzleHandleOf } from "../../../shared/lib/drizzle-handle-of";
import {
  buildAuditLogWriter,
  type AuditEvent,
  type AuditEventKind,
} from "../../audit/audit-log-writer";

import { securityActorColumns, type SecurityActor } from "./security-actor";

/**
 * Every kind this writer records. A change made through an API key is named
 * by its maker, with the key's id added to the row's facts as `apiKeyId`, so
 * each of these declares that fact: one that did not would drop it, and the
 * row would say a person did what their key did. Held to that by a test over
 * this list, and the writer takes no kind outside it.
 */
export const PEOPLE_CHANGE_KINDS = [
  "user-created",
  "user-invited",
  "user-invite-accepted",
  "user-updated",
  "user-deactivated",
  "user-reactivated",
  "password-changed",
  "role-assigned",
  "role-revoked",
  "role-created",
  "role-updated",
  "role-permissions-changed",
  "role-deleted",
] as const satisfies readonly AuditEventKind[];

/** A kind {@link recordPeopleChange} records. */
export type PeopleChangeKind = (typeof PEOPLE_CHANGE_KINDS)[number];

/** What one people-and-access row records beside its kind and actor. */
export interface PeopleChange {
  /** The account the change is about, where it is about one. */
  targetUserId?: string;
  /** The facts its kind declares; nothing else is kept. */
  metadata?: Record<string, unknown>;
}

/**
 * Write the security row of `kind`, made by `by`, in `tx`, the change's
 * transaction.
 */
export async function recordPeopleChange(
  tx: unknown,
  kind: PeopleChangeKind,
  by: SecurityActor | undefined,
  change: PeopleChange = {}
): Promise<void> {
  const metadata: Record<string, unknown> = { ...change.metadata };
  const event: AuditEvent = {
    kind,
    ...(change.targetUserId === undefined
      ? {}
      : { targetUserId: change.targetUserId }),
    ...securityActorColumns(by, metadata),
  };
  if (Object.keys(metadata).length > 0) event.metadata = metadata;
  await buildAuditLogWriter(getService as (name: string) => unknown).write(
    event,
    { tx: writerHandleOf(tx) }
  );
}

/**
 * The handle the security writer joins `tx` through. A Drizzle transaction is
 * handed over as it is. The adapter's transaction context is not: its own
 * Drizzle handle is Drizzle's, whose `transaction` sends a second BEGIN down
 * the connection and commits the change with it, so the adapter's pooled
 * handle is handed over instead, whose `transaction` joins the one the flow
 * has open, as a service's own transactions join it (`withTransaction`).
 */
function writerHandleOf(tx: unknown): unknown {
  if (drizzleHandleOf(tx) === tx) return tx;
  return (getService("adapter") as { getDrizzle(): unknown }).getDrizzle();
}
