/**
 * What the page says of unsaved edits when the document goes from under them.
 *
 * A read can answer that the document was deleted, or that this person may no
 * longer open it. The page then takes the editor off the screen, so nothing
 * they may not read stays there, and the edits go with it. No last recovery
 * point can be made then: the server judges it as it judges an edit, and
 * refuses. What was recorded before is kept, also while a deleted document
 * waits in the trash, so the page says up to when that is, and where to find
 * it. It names no field and shows no value.
 *
 * @module components/features/entries/EntryForm/edits-left-behind
 */
import { AlertDescription } from "@nextlyhq/ui";
import { useLayoutEffect, useRef, type JSX } from "react";

import {
  lastStoredRecording,
  lastStoredRecordingAt,
  recordingsSent,
} from "@admin/hooks/useSnapshotAutosave";
import { formatDateTime } from "@admin/lib/dates/format";

/** The unsaved edits an editor held when the page took it down. */
export interface EditsLeftBehind {
  /** When they were last kept as a recovery point; null where they never were. */
  keptAt: string | null;
}

/**
 * Where the editor says what it would leave behind, asked by the page once the
 * editor is gone. Null while none was drawn.
 */
export interface EditsLeftBehindHandle {
  current: (() => EditsLeftBehind | null) | null;
}

/** The page's handle, a new one for each document it shows, named by `document`. */
export function useEditsLeftBehindHandle(
  document: string
): EditsLeftBehindHandle {
  const held = useRef({ document, handle: noEditor() });
  if (held.current.document !== document) {
    held.current = { document, handle: noEditor() };
  }
  return held.current.handle;
}

function noEditor(): EditsLeftBehindHandle {
  return { current: null };
}

/**
 * Keeps `handle` able to say what this editor would leave behind. It stays
 * after the editor is gone: that is when it is asked.
 */
export function useEditsLeftBehind(
  handle: EditsLeftBehindHandle | undefined,
  now: {
    /** Whether anything on screen is unsaved, a field's own work included. */
    unsaved: boolean;
    /** The document's recordings (`documentRecordingKey`), where it has any. */
    recordings: string | null;
    /** Counts the saves: each deletes the recovery point made before it. */
    savedCount: number;
  }
): void {
  const { unsaved, recordings, savedCount } = now;
  // How many recordings had been sent at the last save: later ones are of
  // edits that are still unsaved.
  const before = useRef<{ savedCount: number; sent: number } | null>(null);
  useLayoutEffect(() => {
    if (before.current?.savedCount === savedCount) return;
    before.current = {
      savedCount,
      sent: recordings === null ? 0 : recordingsSent(recordings),
    };
  }, [savedCount, recordings]);
  useLayoutEffect(() => {
    if (handle === undefined) return;
    handle.current = () => {
      if (!unsaved) return null;
      const kept =
        recordings !== null &&
        lastStoredRecording(recordings) > (before.current?.sent ?? 0);
      return { keptAt: kept ? lastStoredRecordingAt(recordings) : null };
    };
  }, [handle, unsaved, recordings]);
}

/** Said beside why the document can't be shown; nothing where no edit was lost. */
export function EditsLeftBehindNote({
  handle,
  missing,
}: {
  handle: EditsLeftBehindHandle;
  /** Whether the document was not found: deleted, it may wait in the trash. */
  missing: boolean;
}): JSX.Element | null {
  const left = handle.current?.() ?? null;
  if (left === null) return null;
  if (left.keptAt === null) {
    return (
      <AlertDescription>
        Your last unsaved edits weren&apos;t kept.
      </AlertDescription>
    );
  }
  const where = missing
    ? "They're offered once you can open this document again, for example after it's restored from the trash."
    : "They're offered once you can open this document again.";
  return (
    <AlertDescription>
      {`Your unsaved edits up to ${formatDateTime(left.keptAt)} are kept as a recovery point. ${where}`}
    </AlertDescription>
  );
}
