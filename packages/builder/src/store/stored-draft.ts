/**
 * A field's draft, which follows the stored value whenever that changes
 * underneath it.
 *
 * Every text field in the inspectors holds its own value while focused so
 * typing is responsive, and reports it on blur so one undo takes back one
 * edit. Each also has to give way to the document: an undo, an edit from the
 * canvas, a reset, or a different node selected into the same slot replaces
 * the stored value, and a field that kept its draft would go on showing a
 * value the document no longer has.
 *
 * One hook rather than the same three lines in every field, because the
 * three lines were drifting: one copy's comment listed the reasons a value
 * changes underneath a field and another's listed different ones, and the
 * next copy would have carried whichever it was pasted from.
 *
 * @module stored-draft
 */

import * as React from "react";

import { useFieldEdit } from "./field-edit";

/**
 * @param stored - the value the document holds, as the field shows it
 * @returns the draft and its setter, the draft reset whenever `stored` moves
 *
 * A draft that differs from `stored` is an edit in progress, which Escape in
 * the field puts back (`field-edit.ts`).
 */
export function useStoredDraft(
  stored: string
): [string, (next: string) => void] {
  const [draft, setDraftState] = React.useState(stored);
  // The stored value the draft last followed, compared while drawing rather
  // than in an effect. An effect runs after the frame that drew the field,
  // and on the field's first frame it would put back the value the field was
  // drawn with over a keystroke that landed before it ran. Compared here, a
  // new stored value replaces the draft in the frame it arrives in, and the
  // value the field began with is never set again.
  const [followed, setFollowed] = React.useState(stored);
  if (followed !== stored) {
    setFollowed(stored);
    setDraftState(stored);
  }
  const setDraft = useFieldEdit(stored, setDraftState);
  return [draft, setDraft];
}
