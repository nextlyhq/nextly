/**
 * The schema journal's row for a Schema Builder save that ran its migration
 * file rather than pushing (every create takes this road): one finished
 * `ui_save` row, as an edit's push writes through the pipeline, so the
 * Schema changes page lists a create as it lists an edit.
 *
 * Written in the save's last transaction, beside its activity row
 * (`recordSchemaSave`), so a save taken back leaves no row. Only a save that
 * landed is written: a failed one stays reported as its file's failed
 * `file_apply`, as before. A failed `ui_save` row beside it would be read
 * by the schema problems (`schema-problems.ts`) as the entity's own last
 * change failing: reported twice, and kept for an entity never created,
 * since no later save of it would clear it.
 *
 * @module domains/schema/builder-save/file-road-journal
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { currentRequestCaller } from "../../../auth/caller-scope";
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

/**
 * Record `save`, which ran its file, as landed: in the transaction the
 * calling flow has open on `adapter` (the file's own), joined through the
 * adapter as the activity row is, or on its own where none is open.
 * `startedAt` is when the save began, for its duration.
 */
export async function recordFileRoadSave(
  adapter: DrizzleAdapter,
  save: CollectionSave,
  startedAt: number
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  const endedAt = new Date();
  const write = (db: unknown) =>
    new SchemaEventsRepository(db, dialect).insertEvent({
      eventType: "ui_save",
      source: "admin-ui",
      status: "applied",
      scopeKind: scopeKindOf(save),
      scopeSlug: save.slug,
      // Who saved, as the pipeline's row for an edit names them.
      appliedBy: appliedByOfCaller(currentRequestCaller()) ?? null,
      endedAt,
      durationMs: Math.max(0, endedAt.getTime() - startedAt),
    });
  if (adapter.inTransaction()) {
    await adapter.transaction(tx => write(tx.getDrizzle()));
    return;
  }
  await write(adapter.getDrizzle());
}
