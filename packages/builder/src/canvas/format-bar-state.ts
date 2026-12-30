/**
 * What the text buttons show, and what they act on: the one passage being
 * edited in the shared rich-text editor, while that passage is one they
 * serve. The buttons are drawn in the block's own toolbar while the passage
 * is open (`block-toolbar.tsx`), so an author meets one bar while typing.
 *
 * ONE store for the admin, because there is one editor: a caret is in one
 * place, so at most one passage is served. The surface that opens a passage
 * publishes it here; the block toolbar, drawn over the canvas, reads it.
 * Neither holds the other.
 *
 * Plain state and a subscription, no React, so the rules are asserted without
 * a browser and the toolbar reads it with `useSyncExternalStore`.
 *
 * @module format-bar-state
 */

import type { BlockDocument } from "@nextlyhq/blocks-engine";

import type { Rect } from "../geometry";

import { overlaps } from "./canvas-tab-places";
import type { BarPlacement } from "./toolbar-beneath";

/**
 * A block the bar makes the one the caret is in: a heading, a list or a
 * quote, and the paragraph pressing one of them again goes back to.
 */
export type FormatBlock =
  | "paragraph"
  | "h2"
  | "h3"
  | "bullet"
  | "number"
  | "quote";

/** The bar's block buttons, each making its block. */
export type FormatBlockAction = Exclude<FormatBlock, "paragraph">;

/** The bar's two colour buttons: the words' own colour, and what is behind them. */
export type WordColourAction = "colour" | "highlight";

/** One thing the bar offers. */
export type FormatAction =
  | "bold"
  | "italic"
  | "link"
  | "wordStyle"
  | WordColourAction
  | "clear"
  | FormatBlockAction
  | "turnInto";

/** Whether an action is one of the bar's block buttons. */
export function isBlockAction(
  action: FormatAction
): action is FormatBlockAction {
  return (
    action === "h2" ||
    action === "h3" ||
    action === "bullet" ||
    action === "number" ||
    action === "quote"
  );
}

/** Whether an action is one of the bar's colour buttons. */
export function isWordColourAction(
  action: FormatAction
): action is WordColourAction {
  return action === "colour" || action === "highlight";
}

/**
 * What the bar offers a Text: bold, italic, a link, a word style, a text
 * color, a highlight, Clear formatting, and "Turn into".
 *
 * Configured per block rather than drawn as one fixed row, so a passage that
 * holds more (headings, lists) is offered more by the same bar. "Turn into"
 * keeps its place in the list and is drawn only once a host can turn a block
 * into another. The two colours are drawn only where the editor can set one and
 * the site has its own to offer. Clear formatting ends the word formats, so it
 * comes after them and before the blocks: it takes off the first group and
 * leaves the second.
 */
export const TEXT_FORMAT_ACTIONS: readonly FormatAction[] = [
  "bold",
  "italic",
  "link",
  // The site's named looks for a few words, after the marks and the link
  // and before Clear formatting, which ends the word formats.
  "wordStyle",
  "colour",
  "highlight",
  "clear",
  "turnInto",
];

/**
 * What the bar offers a whole passage, as a Rich text holds: a Text's marks,
 * link, word style, colours and Clear formatting, then H2, H3, bullets,
 * numbers and quote, then "Turn into".
 */
export const RICH_TEXT_FORMAT_ACTIONS: readonly FormatAction[] = [
  "bold",
  "italic",
  "link",
  "wordStyle",
  "colour",
  "highlight",
  "clear",
  "h2",
  "h3",
  "bullet",
  "number",
  "quote",
  "turnInto",
];

/** The property of the words' own style each colour button sets. */
export type FormatStyleProperty = "color" | "background-color";

/**
 * What the selected words hold of one such property: its value as stored,
 * `null` where none of them sets it, or `"mixed"` where they differ.
 */
export type FormatStyleValue = string | null;

/** What the selection in the passage holds. */
export interface FormatSelection {
  readonly collapsed: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly link: { readonly url: string; readonly newTab: boolean } | null;
  /**
   * The word styles the selected words wear, each once (`null` for words
   * wearing none); absent where the editor does not say.
   */
  readonly wordStyles?: readonly (string | null)[];
  /**
   * The block the caret is in, for a whole passage; `other` for one the bar
   * has no button for. Absent for a one-paragraph passage, which has one.
   */
  readonly block?: FormatBlock | "other";
  /** The words' own colours; absent where the editor does not say them. */
  readonly styles?: Readonly<Record<FormatStyleProperty, FormatStyleValue>>;
}

/** The editor's hold on the passage, as the bar uses it. */
export interface FormatSession {
  format(mark: "bold" | "italic"): void;
  link(url: string | null, options?: { readonly newTab?: boolean }): void;
  /**
   * Make the caret's block `kind`, or a paragraph where it already is one;
   * offered for a whole passage only.
   */
  block?(kind: FormatBlockAction): void;
  /**
   * Take every word format off the selected words, keeping links and blocks;
   * offered where the editor has it.
   */
  clearFormatting?(): void;
  /**
   * Give the selected words a word style by id, or take theirs off with
   * `null`; offered where the editor has it.
   */
  wordStyle?(id: string | null): void;
  /**
   * Give the selected words a colour or a highlight, as the passage stores
   * it, or take it off with `null`; offered where the editor has it.
   */
  setStyle?(property: FormatStyleProperty, value: string | null): void;
  selection(): FormatSelection | undefined;
  /** Put the caret back in the passage, where it was. */
  focus(): void;
}

/**
 * How the editor holds the words' own colours, for a passage opened on the
 * canvas: what a stored style is drawn as, the stored form of what is drawn,
 * and what a paste keeps of one.
 */
export interface FormatInlineStyles {
  readonly draw: (stored: string) => string;
  readonly store: (drawn: string) => string;
  readonly keepPasted: (stored: string) => string;
}

/** The passage the bar serves. */
export interface FormatTarget {
  /** The element being edited, which the toolbar keeps clear of. */
  readonly element: HTMLElement;
  readonly session: FormatSession;
  readonly actions: readonly FormatAction[];
  /** Finish the edit, as leaving the passage does. */
  readonly finish: () => void;
  /** Turn the block into another; absent where the host cannot. */
  readonly turnInto?: FormatTurnInto;
}

/**
 * What "Turn into" needs from the passage being edited: the block, the page
 * as it would stand with the words typed so far (what the choices are judged
 * on), and a way to finish the edit, answering the page it left, or `null`
 * when the words could not be written. The choices and the turn are the
 * editor's own verbs (`BlockActions.turnIntoIn`).
 */
export interface FormatTurnInto {
  readonly nodeId: string;
  readonly typedPage: () => BlockDocument;
  readonly finish: () => BlockDocument | null;
}

/** Everything the bar draws from. */
export interface FormatBarSnapshot {
  readonly target: FormatTarget | null;
  readonly selection: FormatSelection | null;
  /**
   * The address field is open, by the Link button or ⌘K. Only while the
   * passage's text controls are drawn ({@link FormatBarStore.drawn}).
   */
  readonly linking: boolean;
  /**
   * The "Turn into" choices are open, by the Turn into button. Only while
   * the passage's text controls are drawn.
   */
  readonly turning: boolean;
  /**
   * The "Word style" choices are open, by the Word style button. Only while
   * the passage's text controls are drawn.
   */
  readonly styling: boolean;
  /**
   * Which colour button's choices are open, if either's. Only while the
   * passage's text controls are drawn.
   */
  readonly colouring: WordColourAction | null;
  /** A change (a paste) lost what the passage cannot hold. */
  readonly dropped: boolean;
  /** Raised to ask the bar to take the focus, as Alt+F10 does. */
  readonly focusRequest: number;
  /**
   * Whether the site lets words take a colour that is not one of its own. The
   * site's setting rather than the passage's, so it stays as passages open and
   * close.
   */
  readonly customColours: boolean;
}

/**
 * Nothing open in place of the buttons. Opening one thing there starts from
 * this, so it is the only one: another left open under it, as when Link is
 * pressed on the keyboard over a colour's choices, would come back and take the
 * focus once that closed.
 */
const NONE_OPEN = {
  linking: false,
  turning: false,
  styling: false,
  colouring: null,
} as const;

/**
 * Whether anything is open in place of the buttons, whose keys are then its
 * own: the one answer for the bar that draws it and for this store.
 */
export function takesTheBar(
  open: Pick<FormatBarSnapshot, keyof typeof NONE_OPEN>
): boolean {
  return (
    open.linking || open.turning || open.styling || open.colouring !== null
  );
}

const EMPTY: FormatBarSnapshot = {
  target: null,
  selection: null,
  ...NONE_OPEN,
  dropped: false,
  focusRequest: 0,
  customColours: false,
};

/** The store's surface. */
export interface FormatBarStore {
  readonly get: () => FormatBarSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Serve a passage, replacing whichever was served. */
  readonly open: (target: FormatTarget) => void;
  /** Stop serving this passage; a later one already served is kept. */
  readonly close: (element: HTMLElement) => void;
  readonly selected: (selection: FormatSelection) => void;
  /** Open the address field; refused while no text controls are drawn. */
  readonly setLinking: (open: boolean) => void;
  /** Open the "Turn into" choices; refused as the address field is. */
  readonly setTurning: (open: boolean) => void;
  /** Open the "Word style" choices; refused as the address field is. */
  readonly setStyling: (open: boolean) => void;
  /** Open one colour's choices, or close them; refused as the others are. */
  readonly setColouring: (open: WordColourAction | null) => void;
  /**
   * Say the text controls for the passage `element` are drawn, answering the
   * way to say they no longer are. The address field and the choices open
   * only while some are, so a field asked for where none can be drawn is not
   * left open to appear later; and they close when the last is taken away.
   */
  readonly drawn: (element: HTMLElement) => () => void;
  readonly setDropped: (dropped: boolean) => void;
  readonly requestFocus: () => void;
  /**
   * Whether the focus is in the bar on the passage's behalf, so the
   * passage's blur does not finish the edit: an author moving to a button or
   * the address field is still editing.
   */
  readonly holdsFocus: () => boolean;
  readonly setHoldsFocus: (held: boolean) => void;
  /**
   * How a passage opened on the canvas holds its words' colours, or
   * `undefined` where nothing has said. Said by the bar, which is drawn where
   * the site's styles are known, and read by the surface that opens a
   * passage, which is not.
   */
  readonly wordForms: () => FormatInlineStyles | undefined;
  /** Say them, answering the way to take them back. */
  readonly serveWordForms: (forms: FormatInlineStyles) => () => void;
  /** Say whether the site lets words take a colour that is not its own. */
  readonly setCustomColours: (allowed: boolean) => void;
}

/** A fresh store; the admin's one is {@link formatBar}. */
export function createFormatBarStore(): FormatBarStore {
  let snapshot = EMPTY;
  let focusHeld = false;
  let wordForms: FormatInlineStyles | undefined;
  const listeners = new Set<() => void>();
  // How many surfaces draw the text controls, by the passage they draw for.
  const drawing = new Map<HTMLElement, number>();
  const shown = (): boolean =>
    snapshot.target !== null && (drawing.get(snapshot.target.element) ?? 0) > 0;
  const set = (next: Partial<FormatBarSnapshot>): void => {
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) listener();
  };
  // What a passage opening or closing leaves as it was.
  const kept = () => ({
    focusRequest: snapshot.focusRequest,
    customColours: snapshot.customColours,
  });
  return {
    get: () => snapshot,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open: target => {
      focusHeld = false;
      set({ ...EMPTY, ...kept(), target });
    },
    close: element => {
      if (snapshot.target?.element !== element) return;
      focusHeld = false;
      set({ ...EMPTY, ...kept() });
    },
    selected: selection => {
      if (snapshot.target === null) return;
      set({ selection });
    },
    setLinking: linking => {
      if (snapshot.target === null || snapshot.linking === linking) return;
      if (linking && !shown()) return;
      set(linking ? { ...NONE_OPEN, linking } : { linking });
    },
    setTurning: turning => {
      if (snapshot.target === null || snapshot.turning === turning) return;
      if (turning && !shown()) return;
      set(turning ? { ...NONE_OPEN, turning } : { turning });
    },
    setColouring: colouring => {
      if (snapshot.target === null || snapshot.colouring === colouring) return;
      if (colouring !== null && !shown()) return;
      set(colouring === null ? { colouring } : { ...NONE_OPEN, colouring });
    },
    setStyling: styling => {
      if (snapshot.target === null || snapshot.styling === styling) return;
      if (styling && !shown()) return;
      set(styling ? { ...NONE_OPEN, styling } : { styling });
    },
    drawn: element => {
      drawing.set(element, (drawing.get(element) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (drawing.get(element) ?? 1) - 1;
        if (left > 0) {
          drawing.set(element, left);
          return;
        }
        drawing.delete(element);
        if (snapshot.target?.element === element && takesTheBar(snapshot)) {
          set(NONE_OPEN);
        }
      };
    },
    setDropped: dropped => {
      if (snapshot.target === null || snapshot.dropped === dropped) return;
      set({ dropped });
    },
    requestFocus: () => {
      if (snapshot.target === null) return;
      set({ focusRequest: snapshot.focusRequest + 1 });
    },
    holdsFocus: () => focusHeld,
    setHoldsFocus: held => {
      focusHeld = held;
    },
    wordForms: () => wordForms,
    serveWordForms: forms => {
      wordForms = forms;
      return () => {
        // Another bar may have said its own since; those stay.
        if (wordForms === forms) wordForms = undefined;
      };
    },
    setCustomColours: customColours => {
      if (snapshot.customColours !== customColours) set({ customColours });
    },
  };
}

/** The admin's one bar, for its one editor. */
export const formatBar: FormatBarStore = createFormatBarStore();

/**
 * Where the block toolbar goes while it holds the text buttons, in the
 * overlay's coordinates: never over the words being edited, so the bar an
 * author types under covers neither the line being edited nor the line below
 * it, on a block's first line included.
 *
 * 1. Where the toolbar goes anyway (`placed`), when that is above the block:
 *    clear of all of its text.
 * 2. Just below the block, where that is on screen: the toolbar would
 *    otherwise sit inside the block, over its first line, or pinned to the
 *    screen's top over its text. Below the block covers the next block, which
 *    is not being edited, as a block toolbar flips below its block where
 *    there is no room above.
 * 3. Where the toolbar goes anyway, inside or pinned, when that is clear of
 *    the words: a block taller than the screen.
 * 4. Just above the words, over the passage's earlier lines, where that is
 *    on screen: never below them, over the next line.
 * 5. Pinned to the foot of the screen, where that is clear of the words: a
 *    block taller than the screen whose first lines are edited at its top.
 *
 * Should none be, the words fill the screen, and the toolbar is pinned to
 * whichever end of it is farther from where they start, so it stays on
 * screen. The left edge is the one the toolbar would have anyway.
 *
 * Kept apart from the measuring so the choice is tested without a layout.
 *
 * @param placed - where the toolbar would go with no text edited
 * @param block - the selected block's box
 * @param words - the words being edited: the selection, or the passage
 * @param bar - the toolbar's size
 * @param screen - the part of the canvas on screen, top and bottom
 * @param gap - how far the toolbar sits from what it steps clear of
 */
export function textToolbarPlace(
  placed: BarPlacement,
  block: Rect,
  words: Rect,
  bar: { readonly width: number; readonly height: number },
  screen: { readonly top: number; readonly bottom: number },
  gap: number
): BarPlacement {
  const clear = (y: number): boolean =>
    !overlaps({ x: placed.x, y, ...bar }, words);
  const onScreen = (y: number): boolean =>
    y >= screen.top && y + bar.height <= screen.bottom;
  const below: BarPlacement = {
    x: placed.x,
    y: block.y + block.height + gap,
    side: "below",
  };
  if (placed.side === "above" && clear(placed.y)) return placed;
  if (onScreen(below.y)) return below;
  if (placed.side !== "below" && clear(placed.y)) return placed;
  const overWords = words.y - bar.height - gap;
  if (onScreen(overWords) && clear(overWords)) {
    return { x: placed.x, y: overWords, side: "inside" };
  }
  const foot: BarPlacement = {
    x: placed.x,
    y: screen.bottom - bar.height - gap,
    side: "pinned",
  };
  if (clear(foot.y)) return foot;
  const head: BarPlacement = {
    x: placed.x,
    y: screen.top + gap,
    side: "pinned",
  };
  const start = Math.max(words.y, screen.top);
  return start - screen.top < screen.bottom - start ? foot : head;
}
