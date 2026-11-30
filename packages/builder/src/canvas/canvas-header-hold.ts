/**
 * The page held unpainted while the header above it is still drawing, as the
 * canvas first draws.
 *
 * A Layout's header holds async blocks: its links to the site's pages are a
 * Collection list, which reads the pages collection, and each link in it is a
 * Button, which works out where it goes. On the canvas each one waits in a
 * Suspense boundary of its own, so the header is first drawn without them, a
 * line high, and grows to its full height as they arrive, once or in two
 * steps (the list, then its buttons). Drawn at once, the page below it was
 * pushed down by as much each time an author opened the editor, every block
 * moving by 150px or more after it had been shown.
 *
 * So while the header's blocks are on their way, the header, the page and the
 * footer are laid out but not painted (`visibility: hidden`), and are shown
 * together once the header has nothing left to wait for. A block below the
 * header is then first painted where it stays. What the header waits for is
 * read from the drawing itself: each of its async blocks draws a mark while it
 * waits (`REGION_WAITING_ATTRIBUTE`, the region's Suspense fallback), and the
 * hold ends when no mark is left.
 *
 * Held only while the canvas first draws, and never for longer than
 * `HEADER_HOLD_LIMIT_MS`: a header whose read never answers must not keep the
 * page from the author, who then sees it as before. Once shown, the page is
 * never held again, so a header drawn again later (an edit to it, a change of
 * device) never blinks the page the author is working on.
 *
 * @module canvas-header-hold
 */
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import { useRef, useState, type RefObject } from "react";

import { REGION_ATTRIBUTE, REGION_WAITING_ATTRIBUTE } from "./canvas-regions";
import { isHTMLElement } from "./dom-kind";

/**
 * The longest the page waits for its header, in milliseconds, counted from
 * the canvas's first draw. Long enough for a list's read on a site that is
 * answering; short enough that a site that is not never leaves the canvas
 * blank for long.
 */
export const HEADER_HOLD_LIMIT_MS = 2500;

/**
 * Whether the page and its regions are held unpainted: from the first draw
 * while a header is drawn and still waits on any of its blocks, until it no
 * longer does or the limit passes, whichever is first.
 *
 * @param pagePart - the part holding the page, beside which the header is
 *   drawn
 * @param watching - whether a header is drawn, and not edited in place, on
 *   the first draw; read once, so a header arriving after the page was shown
 *   never hides it
 */
export function useHeaderHold(
  pagePart: RefObject<HTMLElement | null>,
  watching: boolean
): boolean {
  const [held, setHeld] = useState(watching);
  // Ended for good, by the header's arrival, the limit, or no header at all
  // on the first draw.
  const ended = useRef(!watching);
  useIsomorphicLayoutEffect(() => {
    if (ended.current) return undefined;
    const end = (): void => {
      ended.current = true;
      setHeld(false);
    };
    const header = headerBeside(pagePart.current);
    if (header === null || !watching || !waits(header)) {
      end();
      return undefined;
    }
    // From the header's own window, the realm of the frame it is drawn in.
    const Observer = header.ownerDocument.defaultView?.MutationObserver;
    const arrivals =
      Observer === undefined
        ? undefined
        : new Observer(() => {
            if (!waits(header)) end();
          });
    arrivals?.observe(header, { childList: true, subtree: true });
    const limit = setTimeout(end, HEADER_HOLD_LIMIT_MS);
    return () => {
      arrivals?.disconnect();
      clearTimeout(limit);
    };
  }, [pagePart, watching]);
  return held;
}

/** The header drawn beside the page's part, or `null` with none. */
function headerBeside(pagePart: HTMLElement | null): HTMLElement | null {
  for (const sibling of pagePart?.parentElement?.children ?? []) {
    if (
      isHTMLElement(sibling) &&
      sibling.getAttribute(REGION_ATTRIBUTE) === "header"
    ) {
      return sibling;
    }
  }
  return null;
}

/** Whether any of the header's blocks still waits for its output. */
function waits(header: HTMLElement): boolean {
  return header.querySelector(`[${REGION_WAITING_ATTRIBUTE}]`) !== null;
}
