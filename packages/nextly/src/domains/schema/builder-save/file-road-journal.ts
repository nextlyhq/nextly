/**
 * The schema journal's row for a Schema Builder save that ran its migration
 * file rather than pushing (every create takes this road): one finished
 * `ui_save` row, as an edit's push writes through the pipeline, so the
 * Schema changes page lists a create as it lists an edit.
 *
 * Written in the save's last transaction, after everything else the save
 * records there (its activity row, `recordSchemaSave`, and the caller's
 * registry row), so a save taken back, or one that fails after its file ran,
 * leaves no row. That holds on MySQL too, where a file ending in a schema
 * statement commits, and the writes after it each commit on their own: none
 * comes after this one. A try of those writes made again writes the row once,
 * under the id the save chose. Only a save that landed is written: a failed
 * one stays reported as its file's failed `file_apply`, as before. A failed `ui_save` row beside it would be read
 * by the schema problems (`schema-problems.ts`) as the entity's own last
 * change failing: reported twice, and kept for an entity never created,
 * since no later save of it would clear it.
 *
 * A create is the exception (`recordFileRoadOutcome`): its caller checks the
 * table the file built, and its companion, after the save returns, and can
 * record the create failed then. Its row is written once that check has
 * decided, with that outcome, so the journal never lists as done a create the
 * registry records as failed. It is written after the file's transaction has
 * committed, in one of its own, so a process that stops between the two
 * leaves that create with no row: chosen over a row that could say "done" for
 * a create that failed. A create that throws, or answers a failure, after its
 * file ran records its row failed with what went wrong (`withCreateJournal`),
 * so every way out of a create whose file committed leaves exactly one row. A
 * row that cannot be written is said in the log and leaves the create as it
 * is.
 *
 * Only a save a request made is a Schema Builder save, and only it names who
 * made it: one a plugin's collections service or the site's own code makes
 * writes no row, as it writes no activity row (`recordSchemaSave`).
 *
 * @module domains/schema/builder-save/file-road-journal
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { currentRequestCaller } from "../../../auth/caller-scope";
import { getNextlyLogger } from "../../../observability/logger";
import type { SchemaEventScopeKind } from "../../../schemas/schema-events/types";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { errorForLog } from "../../media/remove-stored-files";
import {
  SchemaEventsRepository,
  truncateErrorMessage,
} from "../events/schema-events-repository";
import { appliedByOfCaller } from "../journal/applied-by";

import type { CollectionSave } from "./collection-save";

/** The scope a save's row is filed under, as the pipeline files its pushes. */
function scopeKindOf(save: CollectionSave): SchemaEventScopeKind {
  switch (save.kind) {
    case "single":
      return "single";
    case "fieldGroup":
      return STORAGE_FORMAT.schemaEventScope;
    default:
      return "collection";
  }
}

/** The save a row is written for: its id, chosen once, and when it began. */
export interface FileRoadSaveEvent {
  id: string;
  /** When the save began (epoch ms): the row's start, and its duration's. */
  startedAt: number;
}

/** How a save that ran its file ended, as its row records it. */
type FileRoadOutcome =
  | { status: "applied" }
  | { status: "failed"; errorMessage: string };

/**
 * Record `save`, which ran its file, as landed, in the transaction the
 * calling flow has open on `adapter` (the file's own), joined through the
 * adapter as the activity row is. The file road always calls it there; were
 * none open, the row is left out and said in the log rather than failing a
 * save whose file has run.
 */
export async function recordFileRoadSave(
  adapter: DrizzleAdapter,
  save: CollectionSave,
  event: FileRoadSaveEvent
): Promise<void> {
  const caller = currentRequestCaller();
  if (caller === undefined) return;
  if (!adapter.inTransaction()) {
    getNextlyLogger().warn({
      kind: "schema-journal-file-road-outside-transaction",
      slug: save.slug,
    });
    return;
  }
  await insertFileRoadRow(adapter, save, event, caller, { status: "applied" });
}

/**
 * Record how a create that ran its file ended, once its caller's own check
 * has decided (`journal: "caller"` on the save): one row, applied or failed
 * with the reason the caller logs. Written in a transaction of its own, as the
 * file's has committed by then. Never throws: the row records the create and
 * is no part of it, so a row that cannot be written is said in the log and the
 * create's own result stands.
 *
 * No row where the save ran no file here (`event` undefined: outside
 * development, where the deploy runs it) or no request made it.
 */
async function recordFileRoadOutcome(
  adapter: DrizzleAdapter,
  save: CollectionSave,
  event: FileRoadSaveEvent | undefined,
  outcome: FileRoadOutcome
): Promise<void> {
  if (event === undefined) return;
  const caller = currentRequestCaller();
  if (caller === undefined) {
    // A create no request made (a plugin's or a seed's) is no Schema Builder save, so it lists
    // nothing. Said at debug level, so a request whose caller went missing on the way is still
    // findable without a line for every seed.
    getNextlyLogger().debug({
      kind: "schema-journal-create-no-request",
      slug: save.slug,
    });
    return;
  }
  try {
    await insertFileRoadRow(adapter, save, event, caller, outcome);
  } catch (error) {
    getNextlyLogger().error({
      kind: "schema-journal-file-road-outcome-not-recorded",
      slug: save.slug,
      error: errorForLog(error),
    });
  }
}

/** A create's journal row as the save writer left it: the create records it (`PendingCreateJournal`). */
export interface PendingCreateRow {
  adapter: DrizzleAdapter;
  save: CollectionSave;
  event: FileRoadSaveEvent;
}

/**
 * A create's journal row from the moment its file has run, and committed, until the create has
 * recorded how it went: recorded exactly once, whichever way the create leaves. A create holds
 * the row the save writer left (`hold`), records its outcome once its registry row is written
 * (`record`), and a create that fails after its file ran records that failure, thrown or
 * returned (`recordThrown`). Whatever comes after the first record writes nothing more.
 */
export class PendingCreateJournal {
  private pending: PendingCreateRow | undefined;

  /** The row the save writer left once the create's file ran; undefined where none ran here. */
  hold(pending: PendingCreateRow | undefined): void {
    this.pending = pending;
  }

  /**
   * Record the row under the status the create's registry row was written with: failed, with
   * `problem` or a plain account where it gave none, or applied. Once: nothing where no row is
   * held or it was recorded already.
   */
  async record(
    status: string | undefined,
    problem: string | undefined
  ): Promise<void> {
    const pending = this.pending;
    this.pending = undefined;
    await recordCreateOutcome(pending, status, problem);
  }

  /** Record the row as failed with what the create threw after its file ran. */
  async recordThrown(error: unknown): Promise<void> {
    await this.record(
      "failed",
      error instanceof Error ? error.message : String(error)
    );
  }
}

/**
 * Run a create with its pending journal row (`PendingCreateJournal`): a throw that leaves it after
 * its file ran records the row failed with what was thrown, and is thrown on, so the create
 * answers as it did. A create that turns a failure into a result records it itself.
 */
export async function withCreateJournal<T>(
  create: (journal: PendingCreateJournal) => Promise<T>
): Promise<T> {
  const journal = new PendingCreateJournal();
  try {
    return await create(journal);
  } catch (error) {
    await journal.recordThrown(error);
    throw error;
  }
}

/**
 * Record a create's row under the status its registry row was written with: failed, with
 * `problem` or a plain account where it gave none, or applied. Nothing where no row is pending (no
 * file ran here). One place, so each create maps its status to the row the same way.
 */
async function recordCreateOutcome(
  pending: PendingCreateRow | undefined,
  status: string | undefined,
  problem: string | undefined
): Promise<void> {
  if (pending === undefined) return;
  await recordFileRoadOutcome(
    pending.adapter,
    pending.save,
    pending.event,
    status === "failed"
      ? {
          status: "failed",
          errorMessage: problem ?? `Creating "${pending.save.slug}" failed`,
        }
      : { status: "applied" }
  );
}

/** The save's one row, under the id it chose, written once however often it is tried. */
async function insertFileRoadRow(
  adapter: DrizzleAdapter,
  save: CollectionSave,
  event: FileRoadSaveEvent,
  caller: NonNullable<ReturnType<typeof currentRequestCaller>>,
  outcome: FileRoadOutcome
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  await adapter.transaction(async tx => {
    const repo = new SchemaEventsRepository(tx.getDrizzle(), dialect);
    // Written once per save, however many times its last writes are tried.
    if ((await repo.findById(event.id)) !== undefined) return;
    const endedAt = new Date();
    await repo.insertEvent({
      id: event.id,
      eventType: "ui_save",
      source: "admin-ui",
      status: outcome.status,
      // Clamped to the column's bound, so a long reason cannot fail the write recording it.
      errorMessage:
        outcome.status === "failed"
          ? truncateErrorMessage(outcome.errorMessage)
          : null,
      scopeKind: scopeKindOf(save),
      scopeSlug: save.slug,
      // Who saved, as the pipeline's row for an edit names them.
      appliedBy: appliedByOfCaller(caller) ?? null,
      // From when the save began to now, so the row never ends before it starts.
      startedAt: new Date(event.startedAt),
      endedAt,
      durationMs: Math.max(0, endedAt.getTime() - event.startedAt),
    });
  });
}
