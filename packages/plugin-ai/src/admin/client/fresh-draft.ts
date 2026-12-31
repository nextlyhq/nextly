/**
 * When an editable draft may be drawn: it opens only from a fresh read, since
 * it starts from the values in hand and keeps what is typed; once open, it
 * stays through later reads (a refresh after another save, a key test's
 * re-read), which would otherwise close it and lose the draft.
 *
 * @module admin/client/fresh-draft
 */
import { useRef } from "react";

/** Whether the draft asked for (`draft`, the same object while it is open) may be drawn. */
export function useDraftOpen(draft: object | null, fresh: boolean): boolean {
  const shown = useRef<object | null>(null);
  if (draft === null) {
    shown.current = null;
    return false;
  }
  if (draft === shown.current) return true;
  if (!fresh) return false;
  shown.current = draft;
  return true;
}
