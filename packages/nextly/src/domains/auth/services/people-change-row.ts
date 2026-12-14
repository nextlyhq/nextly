/**
 * The security row for a change to people or their access: an account made,
 * invited, changed, switched off or on, a role given or taken, a role made,
 * changed or deleted, a permission's definition made, changed or deleted, a
 * sign-in provider unlinked from an account.
 *
 * One writer for all of them, so every such row names its actor alike: a
 * person, a key by its maker with the key's id in the metadata, or core for
 * trusted server code (`securityActorColumns`). Written in the change's
 * transaction, so it commits with the change and a change rolled back leaves
 * none. A row that cannot be stored fails the change, on every dialect, so
 * no change made by a person commits without its row.
 *
 * @module domains/auth/services/people-change-row
 */

import { getService } from "../../../di";
import { container } from "../../../di/container";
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
  "permission-created",
  "permission-updated",
  "permission-deleted",
  "identity-unlinked",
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
  // A host assembled with no database adapter has no log to write into, as
  // it has none for the change either: nothing is refused, and nothing is
  // written, as a site without the activity log writes no activity row.
  if (!container.has("adapter")) return;
  // Strict, in the change's own transaction, handed as it was given: the row
  // commits with the change, and a row that cannot be stored fails the
  // change, on every dialect alike, rather than letting it commit
  // unrecorded. Handed the transaction's context, the row takes the
  // context's own savepoint, or none where the server takes none.
  await buildAuditLogWriter(getService as (name: string) => unknown).write(
    event,
    { tx, strict: true }
  );
}
