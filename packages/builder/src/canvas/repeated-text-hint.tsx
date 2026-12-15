"use client";

/**
 * "Same text on every post. Connect it to a field?" with "Connect to a field"
 * and "Keep it", drawn on a collection template's canvas beside the block an
 * author first types plain text into: words typed into a template show on
 * every entry that follows it, which is rarely what was meant for a byline or
 * a date.
 *
 * - Shown once for a person, ever: remembered in their preference store the
 *   moment it shows, so an author who reads it and carries on is not asked
 *   again, and nothing is shown where no person is known to remember it for.
 * - "Typed" is the browser's own report of typing into the text the inline
 *   editor holds open (`EDITING_ATTRIBUTE`), with words left in it. A
 *   component's own text is the component's to connect, so it is left out.
 * - "Connect to a field" opens the field picker for that text in the hint's
 *   place, the same picker the right panel's bind button opens; a pick binds
 *   the text through the editor as one edit and says so in a toast. "Back"
 *   returns to the question; "Keep it" closes it.
 * - The hint goes once another block is selected, or its own leaves the page.
 *
 * The host draws it only on a collection template, naming the collection's
 * entries; on any other document it is not drawn.
 *
 * @module canvas/repeated-text-hint
 */
import { bindablePropKind, findNode } from "@nextlyhq/blocks-engine";
import { Button, toast } from "@nextlyhq/ui";
import { Info, Link2 } from "lucide-react";
import * as React from "react";

import { BindingPicker, pickOp } from "../bindings/binding-picker";
import type { Rect } from "../geometry";
import { CONNECT_WORDS } from "../glossary/words";
import type { ContentServices } from "../inspector/content/content-controls";
import { inspectSelection, type EditableProp } from "../inspector/inspector";
import { blockNameOf } from "../panels/layers/layers";
import { useModalKeyboardHold } from "../shell/modal-keyboard-hold";
import { CANVAS_ROOT_CLASS, type PreferenceStore } from "../shell-state";
import type { EditorState } from "../store/editor-state";

import { shownRectOf } from "./block-shown-rect";
import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { useCanvasFrame } from "./canvas-frame-context";
import { watchCanvasFor, watchScreenBand } from "./canvas-geometry-watch";
import { isElement } from "./dom-kind";
import { onScreenOf, overlaySpaceOf } from "./geometry-dom";
import { EDITING_ATTRIBUTE, elementWords } from "./use-inline-text";

/** The hint's words, with the collection's word for one of its entries. */
export const REPEATED_TEXT_WORDS: {
  readonly hint: (entry: string) => string;
  readonly connect: string;
  readonly keep: string;
  readonly pickerHeading: string;
  readonly back: string;
  readonly connected: (field: string) => string;
  readonly refused: string;
} = {
  hint: (entry: string): string =>
    `Same text on every ${entry}. Connect it to a field?`,
  connect: CONNECT_WORDS.connect,
  keep: "Keep it",
  pickerHeading: "Connect this text to a field",
  back: "Back",
  connected: (field: string): string => `Connected to ${field}`,
  refused: "The page refused this edit, so nothing changed.",
};

/** What the store holds once the person has seen the hint. */
const SEEN = "seen";

export interface RepeatedTextHintProps {
  /** The editor the connection is made through. */
  readonly editor: EditorState;
  /**
   * The value open for typing on the canvas, or `null`: plain text, or a
   * line or passage the rich-text editor holds, which marks its element the
   * same way (`EDITING_ATTRIBUTE`).
   */
  readonly editing: TypedValue | null;
  /** How the template's collection names one entry, as a sentence reads it: "post". */
  readonly entry: string;
  /**
   * Where it is remembered that this person has seen the hint; without one,
   * no person is known to remember it for, and it is not shown.
   */
  readonly seen: PreferenceStore | undefined;
  /** The right panel's services, which the field picker lists fields from. */
  readonly services: ContentServices | undefined;
  /** A block is being dragged: nothing is drawn, so the drag reaches the page. */
  readonly hidden?: boolean;
}

/** The gap between the block and the hint, in the overlay's pixels. */
const GAP_PX = 8;

/** The hint's width, in the overlay's pixels. */
const HINT_WIDTH_PX = 300;

/**
 * The room each state of the hint needs, in the overlay's pixels: the
 * question, and the open field picker, whose list may grow to 24rem
 * (`bindings.css`), with its heading, Back and the hint's padding.
 */
const ROOM_PX = { question: 140, picker: 480 } as const;

/**
 * The least room beside the block the hint is drawn in, in the overlay's
 * pixels: its words and its buttons. With less on both sides, it is drawn
 * over the block instead.
 */
const MIN_ROOM_PX = 120;

/** What the hint shows: the question, or the field picker in its place. */
type HintShows = keyof typeof ROOM_PX;

/** Whether the person has seen the hint; a store that cannot be read says no. */
function seenBy(store: PreferenceStore | undefined): boolean {
  if (store === undefined) return true;
  try {
    return store.read() !== null;
  } catch {
    return false;
  }
}

/** Remember the person has seen it; a store that refuses forgets. */
function remember(store: PreferenceStore | undefined): void {
  try {
    store?.write(SEEN);
  } catch {
    // Refused storage loses the memory, never the editor.
  }
}

/**
 * A value open for typing on the canvas, from either inline editor: its
 * block and prop, and the component exposure it is stored under, if any.
 */
export interface TypedValue {
  readonly nodeId: string;
  readonly prop: string;
  readonly exposure?: unknown;
}

/** The text a hint is for: the block and the prop typed into. */
interface Offered {
  readonly nodeId: string;
  readonly prop: string;
}

/**
 * The prop as the right panel edits it, where it can be connected to a field:
 * none for a prop no field can fill.
 */
function connectableProp(
  editor: EditorState,
  offered: Offered
): EditableProp | undefined {
  const inspection = inspectSelection(editor.document, offered.nodeId);
  const prop = inspection?.props.find(each => each.name === offered.prop);
  if (prop === undefined || prop.readOnly) return undefined;
  return bindablePropKind(prop.schema) === undefined ? undefined : prop;
}

/**
 * The first plain text typed into the open value, once per person: offered
 * for the block and prop being typed into, and remembered as seen at once.
 */
function useFirstTyping(
  editor: EditorState,
  editing: TypedValue | null,
  seen: PreferenceStore | undefined,
  /** Nothing would be drawn: typing meanwhile does not use the hint up. */
  hidden: boolean
): readonly [Offered | null, (next: Offered | null) => void] {
  const [offered, setOffered] = React.useState<Offered | null>(null);
  const { document: canvasDocument } = useCanvasFrame();
  const latest = React.useRef(editor);
  latest.current = editor;
  const plain = editing !== null && editing.exposure === undefined;
  const nodeId = editing?.nodeId;
  const prop = editing?.prop;
  const listening = plain && !hidden && offered === null && !seenBy(seen);
  React.useEffect(() => {
    if (!listening || canvasDocument === null) return;
    if (nodeId === undefined || prop === undefined) return;
    const onInput = (event: Event) => {
      const target = event.target;
      const typed = isElement(target)
        ? target.closest(`[${EDITING_ATTRIBUTE}]`)
        : null;
      if (typed === null || elementWords(typed).trim() === "") return;
      const next = { nodeId, prop };
      if (connectableProp(latest.current, next) === undefined) return;
      setOffered(next);
    };
    // In the capture phase, so the inline editor's own listeners cannot
    // keep the report from the hint.
    canvasDocument.addEventListener("input", onInput, true);
    return () => canvasDocument.removeEventListener("input", onInput, true);
  }, [listening, canvasDocument, nodeId, prop, seen]);
  // Gone once another block is selected, or its own leaves the page.
  const primary = editor.selection.primary;
  const document = editor.document;
  React.useEffect(() => {
    if (offered === null) return;
    const gone = findNode(document.nodes, offered.nodeId) === undefined;
    if (gone || (primary !== null && primary !== offered.nodeId)) {
      setOffered(null);
    }
  }, [offered, primary, document]);
  return [offered, setOffered] as const;
}

/**
 * Where the block the hint is for is drawn, and what of the canvas is on
 * screen, in the overlay's pixels, kept current as the canvas moves; `null`
 * while it isn't drawn.
 */
function useHintPlace(
  layer: React.RefObject<HTMLDivElement | null>,
  shownId: string | undefined,
  editor: EditorState
): { readonly block: Rect; readonly screen: Rect } | null {
  const [place, setPlace] = React.useState<{
    readonly block: Rect;
    readonly screen: Rect;
  } | null>(null);
  const canvasFrame = useCanvasFrame();
  const { document } = editor;
  // Measured as the canvas's other plates over a block are
  // (`shownRectOf`), again whenever the page or the canvas moves, and
  // whenever what of the canvas is on screen moves (`watchScreenBand`): a
  // host scroller scrolling a zoomed canvas moves the band it is kept in.
  React.useLayoutEffect(() => {
    const measure = () => {
      const element = layer.current;
      const shown =
        element === null || shownId === undefined
          ? null
          : shownRectOf(element, shownId);
      const space =
        element === null ? null : overlaySpaceOf(element, CANVAS_ROOT_CLASS);
      setPlace(
        shown === null || space === null
          ? null
          : { block: shown.rect, screen: onScreenOf(space) }
      );
    };
    measure();
    const stopCanvas = watchCanvasFor(() => layer.current, measure);
    const element = layer.current;
    const space =
      element === null ? null : overlaySpaceOf(element, CANVAS_ROOT_CLASS);
    const stopBand =
      space === null
        ? undefined
        : watchScreenBand(space.root, space.frame, measure);
    return () => {
      stopCanvas?.();
      stopBand?.();
    };
  }, [layer, shownId, document, canvasFrame]);
  return place;
}

/**
 * Where the hint is drawn: under the block, its right edge at the block's;
 * above the block where there is too little room below for what it shows
 * and more above. Always inside what of the canvas is on screen, which
 * clips what is drawn past it, so its buttons can always be pressed: moved
 * in from either edge, no wider than the canvas shows, and no taller than
 * the side it is on has room for, scrolling inside where it must.
 */
export function hintBox(
  block: Rect,
  screen: Rect,
  shows: HintShows = "question"
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly maxHeight: number;
  readonly transform?: string;
} {
  const width = Math.min(HINT_WIDTH_PX, screen.width);
  const aligned = Math.max(block.x, block.x + block.width - width);
  // Moved in from the right edge first, then the left, so a canvas
  // narrower than the hint keeps its start, where the words begin.
  const left = Math.max(
    screen.x,
    Math.min(aligned, screen.x + screen.width - width)
  );
  const below = block.y + block.height + GAP_PX;
  const roomBelow = screen.y + screen.height - below;
  const roomAbove = block.y - GAP_PX - screen.y;
  // A block filling the canvas leaves no usable room on either side: the
  // hint is drawn over the block's foot, inside the canvas, scrolling.
  if (Math.max(roomBelow, roomAbove) < MIN_ROOM_PX) {
    const height = Math.min(ROOM_PX[shows], screen.height - 2 * GAP_PX);
    return {
      left,
      top: screen.y + screen.height - GAP_PX,
      width,
      maxHeight: Math.max(0, height),
      transform: "translateY(-100%)",
    };
  }
  // Below while what it shows fits there; else on the side with more room.
  if (roomBelow < ROOM_PX[shows] && roomAbove > roomBelow) {
    return {
      left,
      top: block.y - GAP_PX,
      width,
      maxHeight: Math.max(0, roomAbove),
      transform: "translateY(-100%)",
    };
  }
  return { left, top: below, width, maxHeight: Math.max(0, roomBelow) };
}

/**
 * Whether the field picker shows in the hint's place, and a way to switch:
 * a switch the author makes moves focus with it, into the picker as it opens
 * and back to "Connect to a field" as it closes, so the keyboard is never
 * left on a button that has gone.
 */
function useFocusedPicking(
  layer: React.RefObject<HTMLDivElement | null>
): readonly [boolean, (next: boolean) => void] {
  const [picking, setPicking] = React.useState(false);
  const switched = React.useRef(false);
  React.useEffect(() => {
    if (!switched.current) return;
    switched.current = false;
    const box = layer.current?.querySelector<HTMLElement>(
      "[data-repeated-text-hint]"
    );
    const target = picking
      ? box
      : box?.querySelector<HTMLElement>("[data-hint-connect]");
    target?.focus({ preventScroll: true });
  }, [layer, picking]);
  const change = React.useCallback((next: boolean) => {
    switched.current = true;
    setPicking(next);
  }, []);
  return [picking, change] as const;
}

/**
 * Focus the canvas once the hint is gone, so a keyboard author is left in
 * the editor rather than at the top of the page.
 */
function focusCanvas(layer: HTMLElement | null): void {
  const space =
    layer === null ? null : overlaySpaceOf(layer, CANVAS_ROOT_CLASS);
  // The frame where the canvas has one, else the canvas's own root.
  (space?.frame ?? space?.root)?.focus({ preventScroll: true });
}

/** The hint, beside the block first typed into. */
/** The hint's question, with its two answers. */
function HintQuestion({
  entry,
  onKeep,
  onConnect,
}: {
  readonly entry: string;
  readonly onKeep: () => void;
  readonly onConnect: () => void;
}): React.JSX.Element {
  return (
    <>
      <p className="flex items-start gap-2 font-medium text-info-text">
        <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span>{REPEATED_TEXT_WORDS.hint(entry)}</span>
      </p>
      <div className="flex justify-end gap-1.5">
        {/* "Keep it" backs out, so it is the outline button at Connect's
            height, as every builder popup's Cancel is. */}
        <Button type="button" variant="outline" size="sm" onClick={onKeep}>
          {REPEATED_TEXT_WORDS.keep}
        </Button>
        <Button
          type="button"
          size="sm"
          data-hint-connect=""
          onClick={onConnect}
        >
          <Link2 aria-hidden="true" className="size-3.5" />
          {REPEATED_TEXT_WORDS.connect}
        </Button>
      </div>
    </>
  );
}

/** The field picker in the hint's place, for the text it is about. */
function HintPicker({
  editor,
  offered,
  prop,
  services,
  onPick,
  onBack,
}: {
  readonly editor: EditorState;
  readonly offered: Offered;
  readonly prop: EditableProp;
  readonly services: ContentServices | undefined;
  readonly onPick: React.ComponentProps<typeof BindingPicker>["onPick"];
  readonly onBack: () => void;
}): React.JSX.Element {
  return (
    <>
      <p className="font-semibold text-muted-foreground">
        {REPEATED_TEXT_WORDS.pickerHeading}
      </p>
      <div className="rounded-md border border-border bg-popover">
        <BindingPicker
          prop={prop}
          blockLabel={
            blockNameOf(editor.document, offered.nodeId) ??
            prop.schema.label ??
            prop.name
          }
          document={editor.document}
          nodeId={offered.nodeId}
          services={services}
          current={undefined}
          entryLink={undefined}
          onPick={onPick}
        />
      </div>
      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          {REPEATED_TEXT_WORDS.back}
        </Button>
      </div>
    </>
  );
}

/**
 * Connect the text the hint is about to the field picked, as one edit, and
 * say so; a refused edit is said too.
 */
function connectPicked(
  editor: EditorState,
  offered: Offered,
  picked: Parameters<React.ComponentProps<typeof BindingPicker>["onPick"]>[0]
): void {
  const { op } = pickOp(
    {
      document: editor.document,
      nodeId: offered.nodeId,
      prop: offered.prop,
      clearsOnBind: undefined,
      entryLink: undefined,
    },
    picked,
    undefined
  );
  if (op === null || editor.apply(op) === null) {
    toast.error(REPEATED_TEXT_WORDS.refused);
    return;
  }
  toast.success(REPEATED_TEXT_WORDS.connected(picked.label));
}

/** The hint's box, beside its block: the question, or the field picker. */
function HintBox({
  editor,
  entry,
  services,
  offered,
  prop,
  place,
  picking,
  setPicking,
  close,
}: {
  readonly editor: EditorState;
  readonly entry: string;
  readonly services: ContentServices | undefined;
  readonly offered: Offered;
  readonly prop: EditableProp;
  readonly place: { readonly block: Rect; readonly screen: Rect };
  readonly picking: boolean;
  readonly setPicking: (next: boolean) => void;
  readonly close: () => void;
}): React.JSX.Element {
  return (
    <div
      data-repeated-text-hint={offered.nodeId}
      // The hint alone takes presses, as chrome over the canvas does.
      {...{ [CHROME_ATTRIBUTE]: "" }}
      {...(picking ? PICKER_DIALOG : {})}
      // Scrolls inside where the side it is on has too little room.
      className="pointer-events-auto absolute flex flex-col gap-2.5 overflow-y-auto rounded-lg border border-info-border bg-info-surface p-3 text-xs text-foreground shadow-md"
      style={hintBox(
        place.block,
        place.screen,
        picking ? "picker" : "question"
      )}
      // Kept off the canvas, which would select what lies under it.
      onClick={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
    >
      {picking ? (
        <HintPicker
          editor={editor}
          offered={offered}
          prop={prop}
          services={services}
          onPick={picked => {
            close();
            connectPicked(editor, offered, picked);
          }}
          onBack={() => setPicking(false)}
        />
      ) : (
        <HintQuestion
          entry={entry}
          onKeep={close}
          onConnect={() => setPicking(true)}
        />
      )}
    </div>
  );
}

/** The hint, beside the block first typed into. */
export function RepeatedTextHint({
  editor,
  editing,
  entry,
  seen,
  services,
  hidden = false,
}: RepeatedTextHintProps): React.JSX.Element {
  const layer = React.useRef<HTMLDivElement | null>(null);
  const [offered, setOffered] = useFirstTyping(editor, editing, seen, hidden);
  const [picking, setPicking] = useFocusedPicking(layer);
  const place = useHintPlace(layer, offered?.nodeId, editor);
  const prop = offered === null ? undefined : connectableProp(editor, offered);
  const close = () => {
    setPicking(false);
    setOffered(null);
    focusCanvas(layer.current);
  };
  const shown =
    offered !== null && prop !== undefined && place !== null && !hidden;
  // Remembered once it is drawn, not when it was offered: offered beside a
  // block scrolled off the canvas, it has not been seen yet.
  React.useEffect(() => {
    if (shown) remember(seen);
  }, [shown, seen]);
  // The picker is a dialog over the canvas: the editor's keys (Alt+Arrow
  // moving the block under it) are held while it is open.
  useModalKeyboardHold("repeated-text-hint-picker", shown && picking);
  return (
    <div
      ref={layer}
      // Over the canvas without taking its pointer, but for the hint itself.
      className="pointer-events-none absolute inset-0"
      // Always drawn, so the hint is announced when it appears in it.
      aria-live="polite"
    >
      {!shown ? null : (
        <HintBox
          editor={editor}
          entry={entry}
          services={services}
          offered={offered}
          prop={prop}
          place={place}
          picking={picking}
          setPicking={setPicking}
          close={close}
        />
      )}
    </div>
  );
}

/** The hint's box while it holds the field picker: a dialog, focused as it opens. */
const PICKER_DIALOG = {
  role: "dialog",
  "aria-label": REPEATED_TEXT_WORDS.pickerHeading,
  tabIndex: -1,
} as const;
