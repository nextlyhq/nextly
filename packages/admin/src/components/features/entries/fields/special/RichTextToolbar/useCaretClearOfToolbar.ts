/**
 * Keeps the caret clear of the toolbar stuck above the text.
 *
 * The editor scrolls the caret into its scrolling area as the keyboard moves it, but knows nothing
 * of the toolbar that stays at the top of that area: moving up line by line puts the caret, and
 * the text being written, under the toolbar. After each change while the text has the focus, the
 * caret found above the toolbar's lower edge is scrolled down past it, so what is being written
 * is never hidden (WCAG 2.2, Focus Not Obscured).
 *
 * @module components/entries/fields/special/RichTextToolbar/useCaretClearOfToolbar
 */
import type { LexicalEditor } from "lexical";
import { useEffect, type RefObject } from "react";

/** Room left between the toolbar's lower edge and the caret. */
const GAP = 8;

/** The caret's box on screen, or none where there is no selection or no measure. */
function caretBox(): DOMRect | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (typeof range.getBoundingClientRect !== "function") return undefined;
  const first =
    typeof range.getClientRects === "function"
      ? range.getClientRects()[0]
      : undefined;
  return first ?? range.getBoundingClientRect();
}

/**
 * The element that scrolls the toolbar's area: the nearest one above it set to scroll and able
 * to, else the nearest set to scroll, else the page.
 */
function scrollerOf(element: HTMLElement): Element | null {
  let settable: HTMLElement | undefined;
  for (let at = element.parentElement; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    if (at.scrollHeight > at.clientHeight) return at;
    settable ??= at;
  }
  return settable ?? document.scrollingElement;
}

export function useCaretClearOfToolbar(
  editor: LexicalEditor,
  toolbarRef: RefObject<HTMLElement | null>
): void {
  useEffect(
    () =>
      editor.registerUpdateListener(() => {
        const toolbar = toolbarRef.current;
        const root = editor.getRootElement();
        // Only for the person writing: a change that arrives with the text unfocused moves nothing.
        if (!toolbar || !root?.contains(document.activeElement)) return;
        const caret = caretBox();
        if (!caret || (caret.top === 0 && caret.bottom === 0)) return;
        const edge = toolbar.getBoundingClientRect().bottom;
        if (caret.top >= edge) return;
        scrollerOf(toolbar)?.scrollBy({ top: caret.top - edge - GAP });
      }),
    [editor, toolbarRef]
  );
}
