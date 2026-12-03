/**
 * Captures one durable version row using the caller's database handle.
 *
 * The collection and Single write services call it, directly or through
 * captureInTx, with their transaction context, so the version commits with the
 * content write.
 * It allocates the next version_no, inserts the row, and then applies
 * retention in the same transaction.
 *
 * @module domains/versions/version-capture-service
 */

import { NextlyError } from "../../errors";
import {
  isWriteIntegrityFailure,
  markWriteIntegrityFailure,
} from "../../shared/write-integrity";
import {
  CORE_CONTENT_EVENT_KINDS,
  ensureCoreContentEventKinds,
} from "../content-events/core-kinds";
import { recordContentEvent } from "../content-events/record";

import type { ChangedParts } from "./changed-parts";
import type { VersionsDbApi } from "./db-api";
import type { RecordedVersionStatus } from "./recorded-status";
import { selectVersionsToPrune } from "./retention";
import { VersionConflictError, isUniqueViolation } from "./version-conflict";
import { pinnedVersionNos } from "./version-pins";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/** Input to capture a durable version. */
export interface CaptureInput {
  ref: VersionRef;
  /** The document's status as a version records it (see `recorded-status`). */
  status: RecordedVersionStatus;
  snapshot: unknown;
  createdBy?: string | null;
  /** The run that imported the version; see `InsertVersionInput.importRunId`. */
  importRunId?: string | null;
  label?: string | null;
  locale?: string | null;
  sourceVersionNo?: number | null;
  /** The version each restored field came from; see `restored-from`. */
  fieldSources?: Readonly<Record<string, number>> | null;
  /** The parts this version changed; null or absent records them as unknown. */
  changedParts?: ChangedParts | null;
  /**
   * Durable versions retained for this document; `false` or omitted leaves
   * history unbounded. Applied in the caller's transaction right after the
   * insert, so the cap holds without a background worker.
   */
  maxPerDoc?: number | false;
  /**
   * Whether the document has the Draft/Published lifecycle, which decides
   * which versions retention counts as served (see `recordsServedContent`).
   */
  lifecycle: boolean;
}

/** The allocated number of a captured version. */
export interface CaptureResult {
  versionNo: number;
}

export class VersionCaptureService {
  /**
   * Allocate the next durable version_no for the document and insert one row,
   * using `db` (the transaction context) so the insert commits atomically with
   * the caller's content write. The next number is `max + 1`.
   *
   * Reads through the transaction context DO run on the transaction's own
   * connection on every dialect: each adapter's tx `select` forwards the
   * transaction handle as the executor, so the allocation read and the
   * retention scan below both observe this transaction's uncommitted writes.
   *
   * A duplicate version_no is still possible when two transactions allocate
   * concurrently, because each reads a max the other has not yet committed.
   * The durable-sequence unique index catches it, and the insert alone is
   * retried with the latest number (see `insertWithRetry`), so a batch is not
   * aborted, nor its hooks run twice, for a number another write took.
   */
  async capture(
    db: VersionsDbApi,
    input: CaptureInput
  ): Promise<CaptureResult> {
    const repo = new VersionsRepository(db);
    const { versionNo, retried } = await insertWithRetry(db, repo, input);
    // Trim history to the configured cap inside the caller's transaction. What
    // is always kept (the newest version, the latest published one of each
    // language and of the shared part, named versions and restore lineage) is
    // decided by selectVersionsToPrune, from the parts each row records.
    if (typeof input.maxPerDoc === "number") {
      // After a lost race the scan reads with a lock too: on MySQL a plain read
      // answers from the snapshot the first allocation took, which lacks the
      // version that won, so retention would count, protect and check restore
      // lineage against a history that is no longer the document's.
      const durable = await repo.listDurableForPrune(input.ref, {
        latest: retried,
      });
      // A restore's own capture additionally protects two versions. The one
      // holding the content it just replaced — the one the editor is told they
      // can go back to — is `versionNo - 1`: this insert took the next number,
      // so the previous one was the head when the restore began. And the
      // version restored FROM, which this row names as its source: pruning it
      // in the same transaction would leave that lineage pointing at nothing.
      const isRestore = typeof input.sourceVersionNo === "number";
      // A restore reads its source before this transaction began, so a save
      // committed in between can have pruned it. Recording it as the source
      // then would leave lineage pointing at a version that is gone, so the
      // restore is refused instead, and nothing it wrote is kept.
      if (
        isRestore &&
        !durable.some(row => row.versionNo === input.sourceVersionNo)
      ) {
        throw NextlyError.conflict({
          reason: "state",
          message:
            "The version you restored from was removed from the history while restoring. Reload the history and choose a version that is still kept.",
          logContext: {
            reason: "restore-source-pruned",
            scopeKind: input.ref.scopeKind,
            scopeSlug: input.ref.scopeSlug,
            entryId: input.ref.entryId,
            sourceVersionNo: input.sourceVersionNo,
          },
        });
      }
      // Read on this transaction, after the save's document lock: a pin takes
      // the same lock, so it either is read here or waits for this pass.
      const pinned = await pinnedVersionNos(db, input.ref);
      const staleIds = selectVersionsToPrune(
        durable,
        input.maxPerDoc,
        [isRestore ? versionNo - 1 : null, input.sourceVersionNo],
        pinned,
        input.lifecycle
      );
      if (staleIds.length > 0) {
        const removed = await repo.deletePrunedVersions(staleIds);
        await recordRetentionRemoval(db, input.ref, removed);
      }
    }
    return { versionNo };
  }
}

/**
 * One event in the document's history for a retention pass that removed
 * versions, on the capture's own transaction, so history shows where older
 * versions went. The retention policy removed them, so the system is named
 * as who did it. Collections and Singles keep a record of content events; a
 * page's history keeps none yet.
 *
 * A failure is marked write-integrity: the pass has already removed versions,
 * and a batch that softened it to one failed item would commit the removal
 * with no record of it.
 */
async function recordRetentionRemoval(
  db: VersionsDbApi,
  ref: VersionRef,
  count: number
): Promise<void> {
  if (count <= 0) return;
  if (ref.scopeKind !== "collection" && ref.scopeKind !== "single") return;
  ensureCoreContentEventKinds();
  try {
    await recordContentEvent(db, {
      subject: { kind: ref.scopeKind, slug: ref.scopeSlug, id: ref.entryId },
      kind: CORE_CONTENT_EVENT_KINDS.versionsRemoved.name,
      actor: { kind: "system" },
      payload: { count },
    });
  } catch (error) {
    throw markWriteIntegrityFailure(error);
  }
}

/** How many numbers one capture tries before giving the race up. */
const INSERT_ATTEMPTS = 3;

let savepointSequence = 0;

/**
 * Insert the version under the next free number, retrying the insert alone
 * when a concurrent transaction took that number first.
 *
 * Only the insert repeats: the write around it, and its hooks, ran once and
 * stay as they are. On PostgreSQL a failed statement aborts the transaction,
 * so each attempt runs in a savepoint and a clash rolls back to it; SQLite
 * and MySQL take savepoints too. Where the transaction takes none (TiDB) the
 * insert runs plainly, and a duplicate key there fails the statement, not the
 * transaction. A failure marked write-integrity is never retried: the
 * savepoint could not be rolled back, so the transaction's state is unknown
 * and it must abort before anything more runs on it. Each retry re-reads
 * the newest number with a locking read, which sees the row the other
 * transaction committed (a plain read on MySQL would answer from a stale
 * snapshot).
 *
 * Three lost races in a row surface as a VersionConflictError, which an
 * interactive write retries whole.
 */
async function insertWithRetry(
  db: VersionsDbApi,
  repo: VersionsRepository,
  input: CaptureInput
): Promise<{ versionNo: number; retried: boolean }> {
  for (let attempt = 1; ; attempt += 1) {
    const versionNo =
      (await repo.getMaxVersionNo(input.ref, { latest: attempt > 1 })) + 1;
    try {
      await underSavepoint(db, () =>
        repo.insertVersion({
          ref: input.ref,
          versionNo,
          status: input.status,
          isAutosave: false,
          snapshot: input.snapshot,
          label: input.label ?? null,
          locale: input.locale ?? null,
          sourceVersionNo: input.sourceVersionNo ?? null,
          fieldSources: input.fieldSources ?? null,
          changedParts: input.changedParts ?? null,
          createdBy: input.createdBy ?? null,
          importRunId: input.importRunId ?? null,
        })
      );
      return { versionNo, retried: attempt > 1 };
    } catch (err) {
      // The savepoint could not be rolled back, so nothing more may run on the
      // transaction: the failure aborts it, whatever the driver reported.
      if (isWriteIntegrityFailure(err)) throw err;
      // The only unique index on nextly_versions is the version_no sequence,
      // so a unique violation is a lost allocation race. The insert throws the
      // RAW driver error, which isUniqueViolation recognizes; anything else
      // propagates as it is.
      if (!isUniqueViolation(err)) throw err;
      if (attempt >= INSERT_ATTEMPTS) throw new VersionConflictError(err);
    }
  }
}

/** A handle whose transaction takes savepoints. */
type SavepointDb = VersionsDbApi &
  Required<
    Pick<
      VersionsDbApi,
      "savepoint" | "rollbackToSavepoint" | "releaseSavepoint"
    >
  >;

/**
 * Whether `db` takes savepoints, so {@link underSavepoint} can undo its work alone. Where it
 * does not, nothing but the whole transaction undoes a part of it.
 */
export function takesSavepoints(db: VersionsDbApi): db is SavepointDb {
  return !(!db.savepoint || !db.rollbackToSavepoint || !db.releaseSavepoint);
}

/**
 * Run `work` inside a savepoint where the transaction has them, so a failure
 * rolls back only `work` and the transaction carries on; without them, run it
 * plainly.
 */
export async function underSavepoint<T>(
  db: VersionsDbApi,
  work: () => Promise<T>
): Promise<T> {
  if (!takesSavepoints(db)) return work();
  savepointSequence += 1;
  const name = `nextly_version_insert_${savepointSequence}`;
  await db.savepoint(name);
  try {
    const result = await work();
    await db.releaseSavepoint(name);
    return result;
  } catch (err) {
    try {
      await db.rollbackToSavepoint(name);
      await db.releaseSavepoint(name);
    } catch {
      // The savepoint is gone with the transaction it was in (MySQL rolls the whole transaction
      // back on a deadlock), so nothing of it can be kept: the failure aborts the transaction.
      throw markWriteIntegrityFailure(err);
    }
    throw err;
  }
}

/**
 * Run `work` as a question only, inside a savepoint that is rolled back once it answers, where the
 * transaction has them: nothing it writes stays, and the effects it holds for the commit are
 * dropped with the savepoint (its `afterRollback` effects run once the transaction ends, as for
 * any part undone). Its answer, or its failure, is kept. Without savepoints it runs plainly, and
 * what it holds stays with the transaction.
 */
export async function undoneAfter<T>(
  db: VersionsDbApi,
  work: () => Promise<T>
): Promise<T> {
  if (!takesSavepoints(db)) return work();
  savepointSequence += 1;
  const name = `nextly_question_${savepointSequence}`;
  await db.savepoint(name);
  let answer: { value: T } | { error: unknown };
  try {
    answer = { value: await work() };
  } catch (error) {
    answer = { error };
  }
  try {
    await db.rollbackToSavepoint(name);
    await db.releaseSavepoint(name);
  } catch (err) {
    // The savepoint is gone with the transaction it was in, so nothing of it can be kept: the
    // failure aborts the transaction, whatever `work` answered.
    throw markWriteIntegrityFailure(err);
  }
  if ("error" in answer) throw answer.error;
  return answer.value;
}
