/**
 * A restored document's status moves, one path for a collection's entry and
 * a Single: each restored language's move from the status the target held it
 * in to the one the restore wrote, recorded as that language's status events
 * and as a move in its history naming the version the run recorded in that
 * language. What each kind records them as is its own
 * ({@link StatusMoveRecorder}).
 *
 * @module domains/data/restore-write/restored-status-moves
 */
import { readStringField } from "../../../revalidation/intent-builders";

import type { RunVersion } from "./restored-rows";

/** One restored language of a document the restore wrote over, and its status move. */
export interface RestoredLanguageMove {
  /** The language; null for a document kept in none. */
  locale: string | null;
  /** Its document as written, read in the event shape. */
  document: Record<string, unknown>;
  /** The document the target held in that language; null where it held none. */
  previous: Record<string, unknown> | null;
  from: string | null;
  to: string | null;
}

/**
 * One restored language's move: from the status the held document had in it
 * to the one the restore wrote, read off `written` (the written row, where
 * the event document is read from another shape of it).
 */
export function restoredLanguageMove(
  locale: string | null,
  document: Record<string, unknown>,
  previous: Record<string, unknown> | null,
  written: Record<string, unknown> = document
): RestoredLanguageMove {
  return {
    locale,
    document,
    previous,
    from: previous ? (readStringField(previous, "status") ?? null) : null,
    to: readStringField(written, "status") ?? null,
  };
}

/** How a document's kind records one language's move. */
export interface StatusMoveRecorder {
  /** Its status events, as a save of the document records them. */
  events(move: RestoredLanguageMove): Promise<unknown>;
  /** Its move in the document's history, naming `versionNo`. */
  history(move: RestoredLanguageMove, versionNo: number | null): Promise<void>;
}

/**
 * Each restored language's move, recorded by `recorder`: its status events,
 * then its move in the history naming the version the run recorded in that
 * language. A language whose status did not move records nothing, as each
 * recorder answers a move that is none.
 */
export async function recordRestoredStatusMoves(
  moves: readonly RestoredLanguageMove[],
  runVersions: readonly RunVersion[],
  recorder: StatusMoveRecorder
): Promise<void> {
  for (const move of moves) {
    await recorder.events(move);
    await recorder.history(
      move,
      runVersions.find(version => version.locale === move.locale)?.versionNo ??
        null
    );
  }
}
