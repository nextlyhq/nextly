/**
 * The security row a private file's upload records when its confirm settles
 * it: made `ready`, or `rejected` with why.
 *
 * A collection that keeps files is hidden in the admin unless it says
 * otherwise, and a hidden collection's writes are nobody's row in the
 * activity log, so an upload is recorded here instead, beside the download
 * (`file.downloaded`), and read as that is: by whoever may read the entry.
 * The row names who confirmed it (staff, a key by its maker with the key's
 * id, or a signed-in person) and the file by its collection and entry id,
 * never its name, its digest or where it is stored.
 *
 * Written last in the entry write's own transaction (its `onWritten`), on
 * each attempt of it, strictly: it commits with the entry's change, a retried
 * attempt's row rolls back with the attempt, and a row that cannot be stored
 * fails the entry's write, so the upload is never settled unrecorded.
 *
 * @module domains/files/upload-row
 * @experimental
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../../di";
import {
  buildAuditLogWriter,
  type AuditEvent,
} from "../audit/audit-log-writer";

import type { FileCaller } from "./file-caller";

/** How a confirm settled an upload, and why for one it rejected. */
export type UploadOutcome =
  | { outcome: "ready" }
  | { outcome: "rejected"; reason: string };

/** The row's event, naming `caller` as the download's row names its reader. */
function uploadEvent(
  caller: FileCaller,
  metadata: Record<string, unknown>
): AuditEvent {
  if (caller.type === "principal") {
    return {
      kind: "file.uploaded",
      actorPrincipal: {
        kind: caller.principal.kind,
        id: caller.principal.id,
      },
      metadata,
    };
  }
  // An API key is named by its maker, with the key itself in the metadata.
  const keyId =
    caller.uploader.kind === "apiKey" ? caller.uploader.id : undefined;
  return {
    kind: "file.uploaded",
    actorKind: keyId === undefined ? "staff" : "apiKey",
    actorUserId: caller.userId,
    metadata: keyId === undefined ? metadata : { ...metadata, apiKeyId: keyId },
  };
}

/**
 * What the entry write that settles upload `id` of `slug` runs last in its
 * transaction: the `file.uploaded` row, written in that transaction.
 */
export function uploadRowWriter(
  caller: FileCaller,
  slug: string,
  id: string,
  settled: UploadOutcome
): (tx: TransactionContext) => Promise<void> {
  return tx =>
    buildAuditLogWriter(getService as (name: string) => unknown).write(
      uploadEvent(caller, { collection: slug, id, ...settled }),
      // The transaction's context, so the row takes its own savepoint, or
      // none where the server takes none.
      { tx, strict: true }
    );
}
