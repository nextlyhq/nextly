"use client";

/**
 * How many of Needs attention's items its card shows: as many as fit the
 * height its row already has, so the card never makes its row taller.
 *
 * Needs attention draws one row per item of waiting work, and how many there
 * are is known only once its answer arrives. On a first visit the dashboard's
 * first row is held at the height the cards beside it reserve while they load
 * (the setup card's checklist), so an answer with more items than that height
 * holds would grow the row and move every card under it. So where the card
 * shares its row, its list is held to the height the row's other cards give
 * it: the first item always, which is the most urgent, then each next one
 * that fits whole, and the card's footer offers the rest ("View all (N)").
 * Where the card stands alone in its row, as on a phone's one column, no
 * other card sets the row's height and every item is drawn.
 *
 * The items are measured where they stand. With no layout to measure (a test's
 * DOM, a card not yet in the page), every item is drawn, as the card was
 * before it was held.
 *
 * @module components/features/dashboard/attention-fit
 */

import { useLayoutEffect, useState } from "react";

import { observeSize } from "../widgets/frame/observe-size";

/** The dashboard cell a card is drawn in. */
const CELL_SELECTOR = '[data-testid^="widget-cell-"]';

/** How far apart, in pixels, two cells' tops may be and still be one row. */
const SAME_ROW_PX = 1;

/**
 * How many items fit `room` pixels, given where each one ends below the top
 * of the list (`bottoms`, in order): every item that ends within it, and the
 * first item whatever the room, so the most urgent is always shown.
 */
function itemsThatFit(bottoms: readonly number[], room: number): number {
  if (bottoms.length === 0) return 0;
  let fit = 0;
  // Half a pixel either way: a sub-pixel layout never cuts an item that fits.
  while (fit < bottoms.length && (bottoms[fit] ?? Infinity) <= room + 0.5) {
    fit += 1;
  }
  return Math.max(1, fit);
}

/**
 * Whether the cell around `element` shares its row with another card drawn
 * beside it: a cell of the same grid whose top is the same and which is drawn
 * at all. False outside a dashboard cell.
 */
function sharesItsRow(element: Element): boolean {
  const cell = element.closest(CELL_SELECTOR);
  const grid = cell?.parentElement;
  if (!cell || !grid) return false;
  const top = cell.getBoundingClientRect().top;
  return Array.from(grid.children).some(other => {
    if (other === cell || !other.matches(CELL_SELECTOR)) return false;
    const box = other.getBoundingClientRect();
    return box.height > 0 && Math.abs(box.top - top) <= SAME_ROW_PX;
  });
}

/** What {@link useAttentionFit} answers. */
export interface AttentionFit {
  /** Whether the list is held to the height its row's other cards give it. */
  held: boolean;
  /** How many items are shown: every one where the list is not held. */
  shown: number;
  /** The first item's height, the least room a held list keeps. */
  floor: number;
  /** Takes the element the held list is drawn inside. */
  frameRef: (element: HTMLDivElement | null) => void;
  /** Takes the list, whose children are the items. */
  listRef: (element: HTMLUListElement | null) => void;
}

/**
 * Holds a list of `count` items to its row, as the module says: measured
 * before the first paint, and again whenever the list's room or its items
 * change size.
 */
export function useAttentionFit(count: number): AttentionFit {
  const [frame, frameRef] = useState<HTMLDivElement | null>(null);
  const [list, listRef] = useState<HTMLUListElement | null>(null);
  const [fit, setFit] = useState({ held: false, shown: count, floor: 0 });

  useLayoutEffect(() => {
    if (frame === null || list === null) return undefined;
    const measure = () => {
      const items = Array.from(list.children) as HTMLElement[];
      const first = items[0]?.offsetHeight ?? 0;
      // Nothing laid out, or nothing beside it in its row: every item, in
      // the card's own flow.
      if (first === 0 || !sharesItsRow(frame)) {
        setFit(was =>
          !was.held && was.shown === count
            ? was
            : { held: false, shown: count, floor: 0 }
        );
        return;
      }
      setFit(was => {
        // Held first, so the room read next is the row's, not the list's own.
        if (!was.held) return { held: true, shown: count, floor: first };
        const shown = itemsThatFit(
          items.map(item => item.offsetTop + item.offsetHeight),
          frame.clientHeight
        );
        return was.shown === shown && was.floor === first
          ? was
          : { held: true, shown, floor: first };
      });
    };
    const stopFrame = observeSize(frame, measure);
    const stopList = observeSize(list, measure);
    return () => {
      stopFrame?.();
      stopList?.();
    };
  }, [frame, list, count, fit.held]);

  return {
    held: fit.held,
    shown: fit.held ? Math.min(fit.shown, count) : count,
    floor: fit.floor,
    frameRef,
    listRef,
  };
}
