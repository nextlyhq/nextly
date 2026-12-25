/**
 * The page's editor state for a person whose role narrows what they may
 * change: a recovery point's restore registered as one edit, and every edit
 * judged by the rights guard. The restore and the guard share one record of
 * the blocks placed from the library, so a restored page vouches for a
 * block cut from it exactly as the same page placed block by block does.
 *
 * @module admin/editor/mount/guarded-page-state
 */
import type {
  DocumentKind,
  PageEditDefinitions,
} from "@nextlyhq/blocks-engine";
import type {
  EditorAllowedEdits,
  EditorState,
  UseEditorStateArgs,
} from "@nextlyhq/builder/shell";

import { useRestorableEditorState } from "./restore-as-edit";
import {
  useLibraryPlacements,
  useRestoreRights,
  useRightsGuard,
} from "./rights-guard";

/** The page's state, restorable and guarded alike, with one placement record. */
export function useRightsGuardedPage(
  args: UseEditorStateArgs,
  kinds: readonly DocumentKind[] | undefined,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void
): EditorState {
  const placements = useLibraryPlacements();
  return useRightsGuard(
    useRestorableEditorState(
      args,
      kinds,
      // A recovery point's restore, judged as the guard judges an edit, and
      // the blocks it places remembered as an edit's are.
      useRestoreRights(allowed, definitions, raise, args.stored, placements)
    ),
    allowed,
    definitions,
    raise,
    args.stored,
    placements
  );
}
