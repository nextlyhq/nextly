// A document part left in a review stage its workflow no longer has, staged in
// a throwaway SQLite database, as a deploy that removed the stage leaves one.
//
// No request makes one: a part is only ever moved into a stage the running
// workflow defines, and the workflow is fixed for the whole run, since
// changing it would restart the server under every other spec. So the part's
// stored stage is renamed to one the workflow does not have, exactly what a
// deploy that dropped the stage leaves behind. The server then reads the part
// as the workflow's first stage and names the removed one (`removedStage`).
//
// Used by the browser suite (`e2e.db`) and the visual check (`e2e-prod.db`),
// never with the database `pnpm dev:app` uses.
import { DatabaseSync } from "node:sqlite";

/**
 * Renames the stored stage of one document's shared part to `stage`, and
 * answers how many rows changed: 1 when the part had a review state.
 *
 * @param {string} databaseFile the suite's own SQLite file
 * @param {{ collection: string, id: string, stage: string }} part
 * @returns {number}
 */
export function leaveSharedPartInRemovedStage(databaseFile, part) {
  const db = new DatabaseSync(databaseFile);
  // The server holds the same file and may be writing: wait for its lock, as
  // its own adapter does, rather than fail on `database is locked`.
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    const { changes } = db
      .prepare(
        "UPDATE nextly_review_states SET stage = ? WHERE scope_kind = 'collection' AND scope_slug = ? AND entry_id = ? AND part IS NULL"
      )
      .run(part.stage, part.collection, part.id);
    return Number(changes);
  } finally {
    db.close();
  }
}
