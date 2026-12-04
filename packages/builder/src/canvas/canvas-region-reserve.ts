/**
 * A header or footer kept at the height it was last drawn whole while its
 * async blocks are on their way, so the page below it holds still.
 *
 * A Layout's header holds async blocks: its links to the site's pages are a
 * Collection list, which reads the pages collection, and each link in it is a
 * Button, which works out where it goes. On the canvas each one waits in a
 * Suspense boundary of its own, so the header was first drawn without them, a
 * line high, and grew to its full height as they arrived, once or in two
 * steps (the list, then its buttons). Every block below it was pushed down by
 * as much after it had been shown, each time an author opened the editor.
 *
 * So the height a region is drawn at once it has nothing left to wait for is
 * remembered, in this browser, by what the region draws and the width it is
 * drawn at. The next time the same region is drawn at that width, it is given
 * that height as its `min-height` while any of its blocks still waits, and
 * the reservation is let go once none does. The page is painted at once in
 * the place it keeps; nothing is hidden. Only a region never drawn whole at
 * that width in this browser (a site's first open, a header just changed, a
 * new device width) can still grow.
 *
 * What a region waits for is read from the drawing itself: each of its async
 * blocks draws a mark while it waits (`REGION_WAITING_ATTRIBUTE`, the region's
 * Suspense fallback).
 *
 * @module canvas-region-reserve
 */
import type {
  BlockDocument,
  DefinitionsById,
  RegionArea,
} from "@nextlyhq/blocks-engine";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import { useMemo, type RefObject } from "react";

import { browserStore, type PreferenceStore } from "../shell-state";

/**
 * The attribute on the mark a region's async block draws while it waits for
 * its output.
 */
export const REGION_WAITING_ATTRIBUTE = "data-nx-region-waiting";

/** Where the heights are kept in this browser. */
export const REGION_HEIGHTS_KEY = "nextly.builder.region-heights";

/**
 * How many heights are kept, the longest unused dropped first: a few sites'
 * headers and footers, each at a few device widths.
 */
const HEIGHTS_KEPT = 48;

/** What a region is drawn from, as far as its height goes. */
interface RegionDrawing {
  readonly area: RegionArea;
  readonly document: BlockDocument;
  readonly definitions?: DefinitionsById;
}

/**
 * Keep `frame`, a drawn region, at its last whole height while it waits, and
 * remember its height whenever it is drawn whole.
 *
 * @param frame - the region's own element
 * @param region - what it is drawn from, which names its remembered height
 * @param store - where heights are kept; this browser's storage by default
 */
export function useReservedHeight(
  frame: RefObject<HTMLElement | null>,
  region: RegionDrawing,
  store: PreferenceStore = defaultStore()
): void {
  const { area, document, definitions } = region;
  const drawing = useMemo(
    () => drawingKey(area, document, definitions),
    [area, document, definitions]
  );
  // Before paint: the first frame the page is painted in already has the
  // region at the height it keeps.
  useIsomorphicLayoutEffect(() => {
    const element = frame.current;
    const view = element?.ownerDocument.defaultView;
    if (element === null || view === null || view === undefined) {
      return undefined;
    }
    let reserved: number | undefined;
    const settle = (): void => {
      const key = `${drawing}@${String(element.offsetWidth)}`;
      if (waits(element)) {
        const kept = readHeights(store).get(key);
        if (kept !== reserved) {
          reserved = kept;
          element.style.minHeight = kept === undefined ? "" : `${kept}px`;
        }
        return;
      }
      if (reserved !== undefined) {
        reserved = undefined;
        element.style.minHeight = "";
      }
      rememberHeight(store, key, element.offsetHeight);
    };
    settle();
    // A block arriving, and the region's width changing with the device.
    const arrivals = new view.MutationObserver(settle);
    arrivals.observe(element, { childList: true, subtree: true });
    const Sizes = view.ResizeObserver;
    const sizes = typeof Sizes === "function" ? new Sizes(settle) : undefined;
    sizes?.observe(element);
    return () => {
      arrivals.disconnect();
      sizes?.disconnect();
      element.style.minHeight = "";
    };
  }, [frame, drawing, store]);
}

/** This browser's store for the heights, opened once. */
let opened: PreferenceStore | undefined;
function defaultStore(): PreferenceStore {
  opened ??= browserStore(REGION_HEIGHTS_KEY);
  return opened;
}

/** Whether any of the region's blocks still waits for its output. */
function waits(element: HTMLElement): boolean {
  return element.querySelector(`[${REGION_WAITING_ATTRIBUTE}]`) !== null;
}

/**
 * What names a region's height: its area and everything it is drawn from,
 * hashed, so a header changed since it was measured is measured afresh rather
 * than kept at a height it no longer has.
 */
function drawingKey(
  area: RegionArea,
  document: BlockDocument,
  definitions: DefinitionsById | undefined
): string {
  let text: string;
  try {
    text = JSON.stringify([area, document, [...(definitions ?? [])]]);
  } catch {
    // A drawing a stringify cannot write (a cycle) is named by its area.
    text = area;
  }
  return `${area}:${hashOf(text)}`;
}

/** A short hash of `text` (FNV-1a, 32 bits), for a key, not for security. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** The heights kept, by key, oldest first; none where storage refuses. */
function readHeights(store: PreferenceStore): Map<string, number> {
  const heights = new Map<string, number>();
  try {
    const parsed: unknown = JSON.parse(store.read() ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return heights;
    for (const [key, value] of Object.entries(parsed)) {
      // Anything else under the key (an older shape, a hand edit) is dropped.
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        heights.set(key, value);
      }
    }
  } catch {
    // Storage refused, or a record that is not JSON: nothing is kept.
  }
  return heights;
}

/** Keep `height` under `key`, newest last, dropping the oldest past the cap. */
function rememberHeight(
  store: PreferenceStore,
  key: string,
  height: number
): void {
  // A region not laid out (hidden, or not yet in a document) has no height
  // worth keeping.
  if (height <= 0) return;
  const heights = readHeights(store);
  if (heights.get(key) === height && [...heights.keys()].at(-1) === key) {
    return;
  }
  heights.delete(key);
  heights.set(key, height);
  const kept = [...heights].slice(-HEIGHTS_KEPT);
  try {
    store.write(JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or refused: the region is simply not kept.
  }
}
