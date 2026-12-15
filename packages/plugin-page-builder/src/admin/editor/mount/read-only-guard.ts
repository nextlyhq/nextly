/**
 * The editor's state for a document the person may look at but not change.
 *
 * The view-only editor leaves out every tool that edits, but a surface it
 * keeps could still reach an edit: a key, the palette, a verb shared down the
 * tree. So the state every surface is handed refuses every edit itself, the
 * way the store answers a refused edit: `apply` and `applyAll` answer `null`,
 * undo and redo do nothing, and nothing is recorded in the history. The page
 * stays the one that was opened, so nothing reaches the form, and leaving
 * asks about no unsaved work. Selecting a block, and everything that only
 * reads the page, is the state's own.
 *
 * The server refuses a reader's write whatever the editor does; this keeps
 * the screen honest about it.
 *
 * @module admin/editor/mount/read-only-guard
 */
import type { EditorState } from "@nextlyhq/builder/shell";
import { useMemo } from "react";

import type { EditorReadOnly } from "../editor-read-only";

/** A recorded step's withdrawal, for a step never recorded. */
const NOTHING_TO_WITHDRAW = (): void => {};

/** `state`, refusing every edit. */
export function readOnlyState(state: EditorState): EditorState {
  return {
    ...state,
    apply: () => null,
    applyAll: () => null,
    undo: () => false,
    redo: () => false,
    recordStep: () => NOTHING_TO_WITHDRAW,
    cancelTyping: () => false,
    canUndo: false,
    canRedo: false,
  };
}

/**
 * The page's state as the editor hands it on: refusing every edit while the
 * document is read-only, else the state itself. One object while the state
 * is, so a surface memoised on it draws nothing again.
 */
export function useReadOnlyGuard(
  page: EditorState,
  readOnly: EditorReadOnly | undefined
): EditorState {
  return useMemo(
    () => (readOnly === undefined ? page : readOnlyState(page)),
    [page, readOnly]
  );
}
