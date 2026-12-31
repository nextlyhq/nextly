/**
 * How far the editor's top bar gives way: whether its controls, with the
 * page title at its shortest, still need more room than the bar has.
 *
 * The bar gives way in one order as room runs out. The title shortens first
 * (its column lets it alone shrink, down to a floor), and only once it is at
 * that floor do the words marked `data-topbar-word` step aside, each leaving
 * its icon and its accessible name: Preview's word, the page data meter's
 * "what's this?", the zoom's "Fit · ", "Earlier changes" beside Save. Only
 * if the bar is still short with every word aside is it tight: the canvas
 * tools marked `data-topbar-tight` step aside too (the zoom's − and +, whose
 * menu holds every step, and the dark preview's second half, so it draws as
 * one icon toggle), and the bar's rows draw their controls closer together.
 * The Page | Details switch, Undo and Redo, Save, Publish and the active
 * width never shorten.
 *
 * A fixed bar width cannot say when that is, since what the bar holds
 * changes with the page (a long title or a short one, Save or "✓ Saved",
 * the meter shown or not), so the bar is measured instead: each column's
 * controls at the width they draw at, the shortening title at its floor,
 * and each word or tool that has stepped aside at the width it would take
 * back. Each column is held to the room the bar's grid gives it, not only
 * the bar to its width: the grid keeps the centre in the middle, so a start
 * column heavier than the end gets half of what the centre leaves, and runs
 * under the centre past it even where the bar as a whole has room.
 *
 * @module top-bar-room
 */
import * as React from "react";

import { isHTMLElement } from "../canvas/dom-kind";

/** Marks the control that shortens first: the page's title. */
const TOP_BAR_SHORTENS = "data-topbar-shortens";

/** Marks words that step aside once the title is at its shortest. */
const TOP_BAR_WORD = "data-topbar-word";

/** Marks canvas tools that step aside only once every word has. */
const TOP_BAR_TIGHT = "data-topbar-tight";

/** Set on the bar while it is tight, by the bar ({@link TopBarStage}). */
const TIGHT = "data-tight";

/** Names each of the bar's columns: `start`, `centre` or `end`. */
const COLUMN = "data-topbar";

/** One of the bar's three columns, measured. */
export interface TopBarColumnRoom {
  /** What its own controls take, the title at its floor, at roomy gaps. */
  readonly controls: number;
  /**
   * What its words that have stepped aside would take back, each with the
   * gap beside it: nothing while none has.
   */
  readonly words: number;
  /**
   * What its canvas tools that have stepped aside would take back, each
   * with the gap beside it: nothing while none has.
   */
  readonly tools: number;
}

/** The bar's measurements that decide how far it gives way. */
export interface TopBarRoom {
  /** The room the bar's columns share: its width less its padding. */
  readonly available: number;
  /** What the gaps between the columns take. */
  readonly gaps: number;
  readonly start: TopBarColumnRoom;
  readonly centre: TopBarColumnRoom;
  readonly end: TopBarColumnRoom;
}

/** How far the bar has given way: each stage holds the one before it. */
export interface TopBarStage {
  /** The title is at its floor and the words have stepped aside. */
  readonly crowded: boolean;
  /** Still short with every word aside: the canvas tools step aside too. */
  readonly tight: boolean;
}

/** Which of a column's stepped-aside parts to count as drawn. */
interface Drawn {
  readonly words: boolean;
  readonly tools: boolean;
}

/**
 * Whether the bar's columns fit with the parts `drawn` says drawn. The bar's
 * grid keeps the centre in the middle while it can: the start and the end
 * share what the centre leaves in halves, and only the end takes more than
 * half where it needs it. So the start fits within half of that room, or
 * within what the end leaves where the end needs more than half. Half a
 * pixel of slack, so a width that rounds to the room is not read as short.
 */
function columnsFit(room: TopBarRoom, drawn: Drawn): boolean {
  const width = (column: TopBarColumnRoom) =>
    column.controls +
    (drawn.words ? column.words : 0) +
    (drawn.tools ? column.tools : 0);
  const rest = room.available - room.gaps - width(room.centre);
  return width(room.start) + Math.max(width(room.end), rest / 2) <= rest + 0.5;
}

/**
 * How far the bar gives way. Crowded while its columns, with every word and
 * tool drawn, would not fit; tight while they still would not with every
 * word aside and every tool drawn. Each reads what has stepped aside at the
 * width it would take back, so the bar holds still rather than drawing and
 * hiding the same words in turn.
 */
export function topBarStage(room: TopBarRoom): TopBarStage {
  return {
    crowded: !columnsFit(room, { words: true, tools: true }),
    tight: !columnsFit(room, { words: false, tools: true }),
  };
}

/** Whether an element takes part in its row's layout. */
function laidOut(element: Element): element is HTMLElement {
  if (!isHTMLElement(element)) return false;
  const style = getComputedStyle(element);
  return (
    style.display !== "none" &&
    style.position !== "absolute" &&
    style.position !== "fixed"
  );
}

/** A flex row's gap between items, in pixels. */
function gapOf(element: Element): number {
  return parseFloat(getComputedStyle(element).columnGap) || 0;
}

/**
 * Each of the bar's rows' gaps as last measured while the bar was not tight:
 * a tight bar draws its rows closer together, and asks whether it would fit
 * with the gaps it would take back, so it holds still rather than drawing
 * the two spacings in turn.
 */
const roomyGaps = new WeakMap<Element, number>();

/**
 * A row of the bar's gap as the bar draws it while not tight: the gap drawn
 * now, remembered, or while tight the one remembered. A row first drawn
 * while tight has none remembered and reads its own, so at worst the bar
 * draws it roomy once and then tight again.
 */
function roomyGapOf(row: Element, tight: boolean): number {
  const drawn = gapOf(row);
  if (!tight) {
    roomyGaps.set(row, drawn);
    return drawn;
  }
  return roomyGaps.get(row) ?? drawn;
}

/**
 * What a column's controls take: each at its laid-out width, the shortening
 * title at its floor (its `min-width`), and the roomy gaps between them. The
 * bar is in the editor's own document, never the canvas's frame, so its
 * layout widths (`offsetWidth`) are read directly; whole pixels, which the
 * half pixel of slack and the measuring of both states alike absorb.
 */
function columnNeeds(column: Element, tight: boolean): number {
  const items = [...column.children].filter(laidOut);
  let total = roomyGapOf(column, tight) * Math.max(0, items.length - 1);
  for (const item of items) {
    total += item.hasAttribute(TOP_BAR_SHORTENS)
      ? parseFloat(getComputedStyle(item).minWidth) || 0
      : item.offsetWidth;
  }
  return total;
}

/**
 * What the parts marked `marker` in `column` that have stepped aside would
 * take back: a hidden part is out of its row, so it frees its own width and
 * the gap its row kept beside it. A clipped word reports its width as its
 * `scrollWidth`, an invisible tool, border and all, as its `offsetWidth`.
 */
function steppedAside(column: Element, marker: string, tight: boolean): number {
  let total = 0;
  for (const part of column.querySelectorAll(`[${marker}]`)) {
    if (laidOut(part)) continue;
    const drawn = isHTMLElement(part) ? part.offsetWidth : 0;
    total += Math.max(part.scrollWidth, drawn);
    if (part.parentElement !== null) {
      total += roomyGapOf(part.parentElement, tight);
    }
  }
  return total;
}

/** A column with nothing in it: a bar the host left a column of empty. */
const NO_COLUMN: TopBarColumnRoom = { controls: 0, words: 0, tools: 0 };

/** One column measured, or nothing where the bar has no such column. */
function measureColumn(
  column: Element | undefined,
  tight: boolean
): TopBarColumnRoom {
  if (column === undefined) return NO_COLUMN;
  return {
    controls: columnNeeds(column, tight),
    words: steppedAside(column, TOP_BAR_WORD, tight),
    tools: steppedAside(column, TOP_BAR_TIGHT, tight),
  };
}

/** The bar measured, as {@link topBarStage} reads it. */
export function measureTopBar(bar: Element): TopBarRoom {
  const style = getComputedStyle(bar);
  const columns = [...bar.children].filter(laidOut);
  const tight = bar.hasAttribute(TIGHT);
  const column = (place: string) =>
    measureColumn(
      columns.find(each => each.getAttribute(COLUMN) === place),
      tight
    );
  return {
    available:
      bar.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0),
    gaps: roomyGapOf(bar, tight) * Math.max(0, columns.length - 1),
    start: column("start"),
    centre: column("centre"),
    end: column("end"),
  };
}

/** The bar with room for everything: nothing steps aside. */
const ROOMY: TopBarStage = { crowded: false, tight: false };

/**
 * The top bar's own ref, handed on to `headerRef` as well, and how far the
 * bar it holds gives way ({@link useTopBarStage}).
 */
export function useTopBarRoom(
  headerRef: (element: HTMLElement | null) => void
): {
  readonly ref: (element: HTMLElement | null) => void;
  readonly stage: TopBarStage;
} {
  const [bar, setBar] = React.useState<HTMLElement | null>(null);
  const stage = useTopBarStage(bar);
  const ref = React.useCallback(
    (element: HTMLElement | null) => {
      headerRef(element);
      setBar(element);
    },
    [headerRef]
  );
  return { ref, stage };
}

/**
 * How far the bar `bar` holds gives way, measured again whenever the bar or
 * anything in its columns changes size, and whenever a column's controls
 * come or go.
 *
 * Without `ResizeObserver` (jsdom) nothing is measured and the bar reads as
 * roomy, so every word and tool is drawn.
 */
function useTopBarStage(bar: HTMLElement | null): TopBarStage {
  const [stage, setStage] = React.useState(ROOMY);
  React.useLayoutEffect(() => {
    if (bar === null || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const next = topBarStage(measureTopBar(bar));
      // The same stage keeps its object, so the bar does not draw again.
      setStage(prev =>
        prev.crowded === next.crowded && prev.tight === next.tight ? prev : next
      );
    };
    // Once a frame at most: a label changing sets off several observers.
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(schedule);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(bar);
      for (const column of bar.children) {
        for (const item of column.children) sizes.observe(item);
      }
      schedule();
    };
    // Controls come and go (the meter, a chip, Save's mark): the new ones
    // are watched too.
    const shape = new MutationObserver(watch);
    shape.observe(bar, { childList: true, subtree: true });
    watch();
    return () => {
      sizes.disconnect();
      shape.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [bar]);
  return stage;
}
