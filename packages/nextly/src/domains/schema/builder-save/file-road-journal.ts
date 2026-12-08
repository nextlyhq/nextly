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
import { SchemaEventsRepository } from "../events/schema-events-repository";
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
      status: "applied",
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
