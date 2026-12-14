"use client";

/**
 * The start area of an empty document: drawn in the page's body, between the
 * Layout's header and footer, in the builder's own look and at the screen's
 * size whatever the zoom.
 *
 * It holds a heading ("Start building About us" on a page, "Add the first
 * block" elsewhere), a primary "＋ Add a block", a secondary "Add a saved
 * section" where the host offers one, and the line "or drag a block here".
 * Where the host offers typing (an empty page), "Start typing" comes first,
 * as the primary, and "＋ Add a block" steps back to a secondary: a page
 * of words, a privacy policy, starts by typing, and a designed page still
 * has its block and its saved section one press away.
 * Starter pages the host passes are whole ready-made pages, not sections, so
 * they fold behind one line, "Or start from a ready-made page (N)", which
 * opens them in place and reads "Hide ready-made pages" while they are open.
 * The area opens folded each time it is drawn: nothing remembers the fold.
 *
 * ## In the body, holding it open
 *
 * An empty page's body is as tall as nothing in it, so the footer sits right
 * under the header and a card centred on the screen lands over the footer.
 * The start area is placed near the top of the body instead, centred across
 * the page, and the body is held open for it in the editor alone: the canvas
 * root is given the area's height in the page's own pixels
 * (`--nx-canvas-start-room`), which the frame's sheet adds above the footer. The
 * published page has no such rule, so it draws nothing there.
 *
 * Like the rest of the canvas's add controls, this only REPORTS what was
 * pressed: the host opens the in-place picker, or the Add panel's saved
 * sections.
 *
 * @module page-start-area
 */

import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { ChevronDown, ChevronUp, Plus, TextCursor } from "lucide-react";
import * as React from "react";

import type { Point } from "../geometry";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { useCanvasFrame } from "./canvas-frame-context";
import { REGION_ATTRIBUTE } from "./canvas-regions";
import {
  canvasContentRect,
  overlaySpaceOf,
  type OverlaySpace,
} from "./geometry-dom";
import { startWords } from "./page-start-words";

/** A starter page an empty page can begin from, as the host lists it. */
export interface StarterPage {
  readonly id: string;
  readonly title: string;
  /** A small picture of the page, drawn by the host. */
  readonly picture?: React.ReactNode;
  /**
   * Why the site can't use this starter, in the host's words; absent for one
   * it can. Such a starter is still listed, dimmed, so an author sees it and
   * why rather than wondering where it went, but pressing it starts nothing.
   */
  readonly unavailable?: string | undefined;
}

/**
 * The room left above and below the start area inside the body, in the
 * chrome's pixels, so it sits near the top of the body and clear of the
 * footer.
 */
const START_ROOM_PX = 32;

/** The custom property the frame's sheet holds the empty body open by. */
const START_ROOM_PROPERTY = "--nx-canvas-start-room";

/** The Layout's header drawn on this canvas, or `null`. */
function headerOf(root: HTMLElement): Element | null {
  let found: Element | null = null;
  root.querySelectorAll(`[${REGION_ATTRIBUTE}]`).forEach(region => {
    if (found === null && region.getAttribute(REGION_ATTRIBUTE) === "header") {
      found = region;
    }
  });
  return found;
}

/**
 * Where the start area's top centre goes, in the chrome: centred across the
 * page, near the top of its body (under the header, or the page's top).
 */
export function startPlaceIn(space: OverlaySpace): Point {
  const { root } = space;
  const page = space.place(canvasContentRect(root, root));
  const header = headerOf(root);
  const top =
    header === null
      ? page.y
      : (() => {
          const box = space.place(canvasContentRect(header, root));
          return box.y + box.height;
        })();
  return { x: page.x + page.width / 2, y: top + START_ROOM_PX };
}

/**
 * Holds the empty body open, in the editor only, by the start area's height
 * and its room in the page's own pixels; and lets go when the page has blocks
 * or the area is gone. Written only when it changes, since the write is a
 * change inside the canvas that every geometry watch hears.
 */
function useBodyRoom(
  area: React.RefObject<HTMLDivElement | null>,
  shown: boolean
): void {
  const canvasFrame = useCanvasFrame();
  const held = React.useRef<HTMLElement | null>(null);
  React.useLayoutEffect(() => {
    const element = area.current;
    const root =
      element === null
        ? null
        : (overlaySpaceOf(element, CANVAS_ROOT_CLASS)?.root ?? null);
    // A root the area moved off of, a page loaded into the frame anew, is let
    // go of as well.
    if (held.current !== root) letGo(held.current);
    held.current = root;
    if (root === null || element === null) return;
    if (!shown) {
      letGo(root);
      return;
    }
    const room = element.offsetHeight + START_ROOM_PX * 2;
    const value = `${String(Math.ceil(room / canvasFrame.scale))}px`;
    if (root.style.getPropertyValue(START_ROOM_PROPERTY) !== value) {
      root.style.setProperty(START_ROOM_PROPERTY, value);
    }
  });
  React.useEffect(() => () => letGo(held.current), []);
}

/** The body let go of, when it was held at all. */
function letGo(root: HTMLElement | null): void {
  if (
    root !== null &&
    root.style.getPropertyValue(START_ROOM_PROPERTY) !== ""
  ) {
    root.style.removeProperty(START_ROOM_PROPERTY);
  }
}

/** What the start area is handed. */
interface StartAreaProps {
  readonly document: BlockDocument;
  /** The page's title, which a page's heading names. */
  readonly title?: string | undefined;
  /** Where its top centre goes, or `null` until measured. */
  readonly place: Point | null;
  /** A block is dragged over the canvas: the area is where it drops. */
  readonly dragging: boolean;
  /** "＋ Add a block" was pressed; `control` is the button. */
  readonly onStart: (control: HTMLElement) => void;
  /**
   * "Start typing" was pressed. Absent, the button is too, and "＋ Add a
   * block" is the primary.
   */
  readonly onStartTyping?: (() => void) | undefined;
  /** "Add a saved section" was pressed; absent, the button is too. */
  readonly onSavedSection?: (() => void) | undefined;
  /** Starter pages to begin from; absent or empty, no row is drawn. */
  readonly starters?: readonly StarterPage[] | undefined;
  /** A starter page was chosen. */
  readonly onStarter?: ((id: string) => void) | undefined;
}

/**
 * The starter pages, folded behind one line that says how many there are.
 * Pressed, the line opens the tiles in place under it and reads "Hide
 * ready-made pages", which folds them again. It is a disclosure button: its
 * state is `aria-expanded`, and it names the tiles it controls.
 */
function StarterRow({
  open,
  onToggle,
  show,
  hide,
  notAvailable,
  starters,
  onStarter,
}: {
  /** Whether the tiles are drawn: held by the area, which grows with them. */
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly show: string;
  readonly hide: string;
  /** What a starter the site can't use says above its reason. */
  readonly notAvailable: string;
  readonly starters: readonly StarterPage[];
  readonly onStarter: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const id = React.useId();
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <div className="nx-page-start__starters">
      <button
        type="button"
        className="nx-page-start__more"
        aria-expanded={open}
        // Names the tiles only while they are drawn: folded, they are not in
        // the page for it to name.
        aria-controls={open ? `${id}-tiles` : undefined}
        onClick={onToggle}
      >
        {open ? hide : show}
        <Chevron size={14} aria-hidden="true" />
      </button>
      {open ? (
        <ul id={`${id}-tiles`} className="nx-page-start__tiles">
          {starters.map((starter, index) => (
            <li key={starter.id}>
              <StarterTile
                id={`${id}-${String(index)}`}
                starter={starter}
                notAvailable={notAvailable}
                onStarter={onStarter}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * One starter's tile: its picture and title, pressed to start the page from
 * it. A starter the site can't use is dimmed and says so, with the host's
 * reason, on a panel over its picture, so its tile is as tall as the others
 * and the reason is still there to read; pressing it does nothing. It stays
 * a focusable button (`aria-disabled`, not `disabled`) so a keyboard user can
 * reach it and hear why; its name is its title alone, and the note and
 * reason describe it.
 *
 * The picture is drawn BESIDE the button, never in it, hidden from assistive
 * technology and inert: it draws the page's own blocks, and a page with a
 * form draws a submit button and links, which inside the tile's button would
 * nest a button in a button (invalid HTML, which React reports as a hydration
 * fault). The button holds the title alone, so its name is all it shows, and
 * it covers the whole tile (`::after` in the sheet), so the tile is pressed
 * anywhere as before.
 */
function StarterTile({
  id,
  starter,
  notAvailable,
  onStarter,
}: {
  /** A prefix unique on the page, for the ids its words are read by. */
  readonly id: string;
  readonly starter: StarterPage;
  readonly notAvailable: string;
  readonly onStarter: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const reason = starter.unavailable;
  const picture = (
    <span className="nx-page-start__tile-thumb" aria-hidden="true" inert>
      {starter.picture}
    </span>
  );
  if (reason === undefined) {
    return (
      <div className="nx-page-start__tile">
        {picture}
        <button
          type="button"
          className="nx-page-start__tile-button"
          onClick={() => onStarter?.(starter.id)}
        >
          {starter.title}
        </button>
      </div>
    );
  }
  return (
    <div className="nx-page-start__tile" data-unavailable="">
      {/* The picture's box holds the dimmed picture and, over it, the words
        that say why: the tile stays a picture and a title, as tall as the
        others, and the words keep their contrast on their own panel. They
        are outside the button, so its name stays the title it shows, and
        describe it. */}
      <span className="nx-page-start__tile-picture">
        {picture}
        <span className="nx-page-start__tile-why">
          <span id={`${id}-note`} className="nx-page-start__tile-note">
            {notAvailable}
          </span>
          <span id={`${id}-reason`} className="nx-page-start__tile-reason">
            {reason}
          </span>
        </span>
      </span>
      <button
        type="button"
        className="nx-page-start__tile-button"
        aria-disabled="true"
        aria-describedby={`${id}-note ${id}-reason`}
        // Reported to nobody: the site can't hold this starter, so there is
        // nothing for the host to start.
        onClick={event => event.preventDefault()}
      >
        {starter.title}
      </button>
    </div>
  );
}

/**
 * The start area.
 *
 * @experimental
 */
export function StartArea({
  document,
  title,
  place,
  dragging,
  onStart,
  onStartTyping,
  onSavedSection,
  starters = [],
  onStarter,
}: StartAreaProps): React.JSX.Element {
  const area = React.useRef<HTMLDivElement | null>(null);
  // Whether the starter pages are open, held here rather than in their row:
  // opening them makes the area taller, and the body is held open by the
  // area's height, measured as this component draws.
  const [startersOpen, setStartersOpen] = React.useState(false);
  useBodyRoom(area, place !== null);
  const words = startWords(document.kind, title);
  return (
    <div
      ref={area}
      className="nx-page-start"
      // While a block is dragged, the area is where it drops: drawn as the
      // target, and taking no pointer so the drag reaches the page.
      data-drop-target={dragging ? "" : undefined}
      // Kept out of sight until it has been placed, rather than drawn at the
      // layer's corner for a frame.
      style={
        place === null
          ? { visibility: "hidden" }
          : { left: place.x, top: place.y }
      }
    >
      <p className="nx-page-start__title" role="heading" aria-level={2}>
        {words.title}
      </p>
      <div className="nx-page-start__actions">
        {onStartTyping === undefined ? null : (
          <button
            type="button"
            className="nx-page-start__add"
            onClick={onStartTyping}
          >
            <TextCursor size={16} aria-hidden="true" />
            {words.typing}
          </button>
        )}
        <button
          type="button"
          className="nx-page-start__add"
          // Second to "Start typing" where it is offered: drawn as the
          // secondary buttons beside it, so the area has one primary.
          data-secondary={onStartTyping === undefined ? undefined : ""}
          onClick={event => onStart(event.currentTarget)}
        >
          <Plus size={16} aria-hidden="true" />
          {words.start}
        </button>
        {onSavedSection === undefined ? null : (
          <button
            type="button"
            className="nx-page-start__saved"
            onClick={onSavedSection}
          >
            {words.savedSection}
          </button>
        )}
      </div>
      <p className="nx-page-start__line">{words.drag}</p>
      {starters.length === 0 ? null : (
        <StarterRow
          open={startersOpen}
          onToggle={() => setStartersOpen(was => !was)}
          show={words.showStarters(starters.length)}
          hide={words.hideStarters}
          notAvailable={words.notAvailable}
          starters={starters}
          onStarter={onStarter}
        />
      )}
    </div>
  );
}
