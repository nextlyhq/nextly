/**
 * Why the editor is open read-only, for as long as it is open: the person's
 * access (they may read the page but not change it), or the removal of the
 * page's collection or Single from code. `undefined` for an editor that
 * edits.
 *
 * One flag for the whole editor, read where each part decides what to draw:
 * the shell leaves out its sides, the canvas its editing tools, the top bar
 * its undo and fix chips and adds the "View only" mark, and the editor's
 * state refuses every edit (`mount/read-only-guard`). A part that later
 * shows a read-only version of itself (the right panel's settings, say)
 * reads the same flag from the editor's view.
 *
 * @module admin/editor/editor-read-only
 */
import { MESSAGE_WORDS } from "@nextlyhq/builder";
import type { BuilderShellProps } from "@nextlyhq/builder/shell";
import type { DocumentViewProps } from "@nextlyhq/plugin-sdk/admin";
import { createContext, type Context } from "react";

export type EditorReadOnly = NonNullable<DocumentViewProps["readOnlyBecause"]>;

/**
 * The flag, provided around the editor by the view that opened it, and read
 * as the editor mounts (`useEditorMount`), which hands it on with the rest of
 * the mount. `undefined` outside a read-only editor.
 */
export const EditorReadOnlyContext: Context<EditorReadOnly | undefined> =
  createContext<EditorReadOnly | undefined>(undefined);

/**
 * What the shell is told of a page that may only be looked at: to leave out
 * its sides, and, where the window is too narrow for the editor, to offer
 * the page's own form, which fits any width and draws it read-only too, ahead
 * of the way back. Nothing for an editor that edits.
 */
export function readOnlyShell(
  readOnly: EditorReadOnly | undefined,
  openForm: () => void
): Pick<BuilderShellProps, "readOnly" | "narrowAlternative"> {
  return readOnly === undefined
    ? {}
    : {
        readOnly: true,
        narrowAlternative: {
          label: MESSAGE_WORDS.openInContentEditor,
          open: openForm,
        },
      };
}
