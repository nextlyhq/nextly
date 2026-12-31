/**
 * Keeps the caret clear of the toolbar stuck above the text.
 *
 * The editor scrolls the caret into its scrolling area as the keyboard moves it, and keeps it out
 * of that area's `scroll-padding`, as a browser does a focused element. The toolbar stays at the
 * top of the area, so while the text has the focus the area's top padding is the toolbar's
 * lower edge, measured from the area's top: the document's own sticky bar and the toolbar beneath
 * it. Moving up line by line then stops the caret below the toolbar rather than under it
 * (WCAG 2.2, Focus Not Obscured). The area's own padding is put back when the text loses the focus.
 *
 * @module components/entries/fields/special/RichTextToolbar/useCaretClearOfToolbar
 */
import {
  BLUR_COMMAND,
  COMMAND_PRIORITY_LOW,
  FOCUS_COMMAND,
  mergeRegister,
  type LexicalEditor,
} from "lexical";
import { useEffect, type RefObject } from "react";

/** Room left between the toolbar's lower edge and the caret. */
const GAP = 8;

/**
 * The element that scrolls the toolbar's area: the nearest one above it set to scroll and able
 * to, else the nearest set to scroll, else the page. Exported for the selection toolbar, which
 * stays within what this area shows.
 */
export function scrollerOf(element: HTMLElement): HTMLElement {
  let settable: HTMLElement | undefined;
  for (let at = element.parentElement; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    if (at.scrollHeight > at.clientHeight) return at;
    settable ??= at;
  }
  return settable ?? document.documentElement;
}

export function useCaretClearOfToolbar(
  editor: LexicalEditor,
  toolbarRef: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    // The area padded while the text has the focus, and its own padding to put back.
    let padded: { element: HTMLElement; before: string } | undefined;
    const release = () => {
      if (padded) padded.element.style.scrollPaddingTop = padded.before;
      padded = undefined;
    };
    const pad = () => {
      const toolbar = toolbarRef.current;
      if (!toolbar) return false;
      release();
      const element = scrollerOf(toolbar);
      // Where the toolbar sticks (below the document's bar), and as tall as it wraps.
      const stuckAt = parseFloat(getComputedStyle(toolbar).top) || 0;
      padded = { element, before: element.style.scrollPaddingTop };
      element.style.scrollPaddingTop = `${stuckAt + toolbar.offsetHeight + GAP}px`;
      return false;
    };
    const unregister = mergeRegister(
      editor.registerCommand(FOCUS_COMMAND, pad, COMMAND_PRIORITY_LOW),
      editor.registerCommand(
        BLUR_COMMAND,
        () => {
          release();
          return false;
        },
        COMMAND_PRIORITY_LOW
      )
    );
    // A toolbar that wraps onto more rows, as the window narrows or its contents change, is
    // measured again while the text has the focus: its own size is watched, and the window's.
    const remeasure = () => {
      if (padded) pad();
    };
    window.addEventListener("resize", remeasure);
    const watched =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(remeasure)
        : undefined;
    if (toolbarRef.current) watched?.observe(toolbarRef.current);
    return () => {
      unregister();
      window.removeEventListener("resize", remeasure);
      watched?.disconnect();
      release();
    };
  }, [editor, toolbarRef]);
}
