"use client";

/**
 * "The background here is dark, and the new text is dark too." with one
 * button, "Use light text", drawn on the canvas under a text block that has
 * just been added, pasted or moved onto a dark container and is too dark to
 * read there.
 *
 * Pressed, it sets the text color of the container that paints the dark
 * background (`lightTextFix`), so every block inside inherits it, as one edit,
 * and says so in a toast whose Undo takes back that edit alone. Nothing
 * changes a color until the author presses it. While the hint shows for the
 * selected block, the block card marks it with the contrast warning.
 *
 * "Just landed" is read from the document itself: a fresh edit (one that adds
 * a step to undo and leaves nothing to redo) that brings a text block onto
 * the page or under another container. So the Add panel, a paste, a drag and
 * a keyboard move all count, with no word from any of them. An undo or a redo
 * lands nothing.
 *
 * @module canvas/light-text-hint
 */
import {
  findNode,
  type BlockDocument,
  type BuilderOp,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { toast } from "@nextlyhq/ui";
import * as React from "react";

import type { Rect } from "../geometry";
import { LIGHT_TEXT_WORDS } from "../glossary/editor-words";
import { blockNameOf } from "../panels/layers/layers";
import { CANVAS_ROOT_CLASS } from "../shell-state";
import type { EditorState } from "../store/editor-state";
import { BASE_BREAKPOINT } from "../styles/breakpoints";
import { styleClearOp, styleWriteOp } from "../styles/style-values";

import { nodeElement } from "./canvas-addressing";
import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { useCanvasFrame } from "./canvas-frame-context";
import { watchCanvasFor, watchScreenBand } from "./canvas-geometry-watch";
import { isHTMLElement } from "./dom-kind";
import {
  canvasContentRect,
  layoutFragments,
  onScreenOf,
  overlaySpaceOf,
  renderSkips,
  type OverlaySpace,
} from "./geometry-dom";
import { useLightTextWarningSetter } from "./hovered-block";
import {
  contains,
  landedTextBlocks,
  lightTextFix,
  samePage,
  type LightTextFix,
  type LightTextSite,
} from "./light-text-fix";

export interface LightTextHintProps {
  /** The editor the container's color is set through. */
  readonly editor: EditorState;
  /** The site's variables and block styles, as the canvas draws the page. */
  readonly site: LightTextSite;
  /** A block is being dragged: nothing is drawn, so the drag reaches the page. */
  readonly hidden?: boolean;
}

/** The gap between the block and the hint, in the overlay's pixels. */
const GAP_PX = 6;

/** The base address of a node's text color. */
const COLOR_ADDRESS = {
  state: "base",
  breakpoint: BASE_BREAKPOINT,
  property: "color",
  path: [],
} as const;

/** No landed block. */
const NONE: readonly string[] = [];

/**
 * The text blocks that last landed where they can't be read and can be
 * helped, in page order, and a way to set them. All of them, not the first
 * only: one paste can bring text under two dark containers, and fixing the
 * first lands nothing that would bring up the second.
 *
 * Set by an edit that lands one: a step added to undo, not a typing run
 * joined to the last step. A redo that brings dark text back onto a dark
 * section counts too, since the text is as hard to read as it was; an undo
 * lands nothing. Cleared once the author selects another block, so the hint
 * never lingers over a layout they chose.
 */
function useLandedBlock(
  editor: EditorState,
  site: LightTextSite
): readonly [
  readonly string[],
  React.Dispatch<React.SetStateAction<readonly string[]>>,
] {
  const seen = React.useRef({
    document: editor.document,
    depth: editor.undoDepth,
  });
  const [landed, setLanded] = React.useState<readonly string[]>(NONE);
  React.useEffect(() => {
    const before = seen.current;
    seen.current = { document: editor.document, depth: editor.undoDepth };
    if (before.document === editor.document) return;
    // Another document altogether (the editor switched to a header and
    // back): nothing landed, and a hint for the other page goes.
    if (!samePage(before.document, editor.document)) {
      setLanded(NONE);
      return;
    }
    if (editor.undoDepth <= before.depth) return;
    // Kept whole and judged lazily: one that can be helped is enough to
    // keep them, and the hint asks each in turn as it goes, stopping at the
    // first, so a large paste isn't judged block by block up front.
    const landedNow = landedTextBlocks(before.document, editor.document);
    if (
      landedNow.some(
        id => lightTextFix(editor.document, id, site) !== undefined
      )
    ) {
      setLanded(landedNow);
    }
  }, [editor.document, editor.undoDepth, site]);
  // Kept while what is selected is the block or a container holding it (a
  // pasted section is selected whole); gone once anything else is.
  const primary = editor.selection.primary;
  const document = editor.document;
  React.useEffect(() => {
    if (
      landed.length > 0 &&
      primary !== null &&
      !landed.some(id => contains(document, primary, id))
    ) {
      setLanded(NONE);
    }
  }, [landed, primary, document]);
  return [landed, setLanded] as const;
}

/** How long the toast stays, long enough to add a block and then undo. */
const TOAST_MS = 15_000;

/**
 * Focus the canvas once the hint's button is gone, so a keyboard author is
 * left in the editor rather than at the top of the page.
 */
function focusCanvas(layer: HTMLElement | null): void {
  const space =
    layer === null ? null : overlaySpaceOf(layer, CANVAS_ROOT_CLASS);
  const frame = space?.root.ownerDocument.defaultView?.frameElement;
  if (isHTMLElement(frame)) frame.focus({ preventScroll: true });
}

/** The room the hint needs below a block, in the overlay's pixels. */
const HINT_ROOM_PX = 120;

/** The part of the overlay the canvas shows, in the overlay's pixels. */
interface Shown {
  readonly top: number;
  readonly bottom: number;
}

/**
 * Where the hint is drawn: under the block, at its left edge; or above it,
 * where the canvas shows too little below the block for the hint to be seen
 * and reached (a block at the foot of the view) and enough above it. `shown`
 * is the part of the overlay the scrolled canvas shows; `null` where it isn't
 * known, and then the hint stays below.
 */
function hintBox(
  block: Rect,
  shown: Shown | null
): {
  readonly left: number;
  readonly top: number;
  readonly transform?: string;
} {
  const below = block.y + block.height + GAP_PX;
  if (
    shown !== null &&
    below + HINT_ROOM_PX > shown.bottom &&
    block.y - HINT_ROOM_PX > shown.top
  ) {
    return {
      left: block.x,
      top: block.y - GAP_PX,
      transform: "translateY(-100%)",
    };
  }
  return { left: block.x, top: below };
}

/**
 * The part of the overlay the canvas shows, so a page scrolled past counts:
 * the on-screen band the marks and the block toolbar keep to, read through
 * the geometry module, in the same chrome coordinates as the block's box.
 * `null` where none of the canvas is on screen, so the hint keeps its place
 * below the block rather than judging room against an empty band.
 */
function shownPart(space: OverlaySpace): Shown | null {
  const band = onScreenOf(space);
  if (band.height <= 0) return null;
  return { top: band.y, bottom: band.y + band.height };
}

/** The container's text color as it is now, to put back on Undo. */
function colorOf(document: BlockDocument, id: string): StyleValue | undefined {
  const node = findNode(document.nodes, id);
  const base = node?.styles?.base?.[BASE_BREAKPOINT];
  return base?.color;
}

/**
 * The edit that takes the light text back off the container, where later
 * edits have moved the page on and undoing the newest step would take back
 * theirs: the color it had before, or none.
 */
function revertOp(
  document: BlockDocument,
  painter: string,
  before: StyleValue | undefined
): BuilderOp | null {
  const node = findNode(document.nodes, painter);
  if (node === undefined) return null;
  const write =
    before === undefined
      ? styleClearOp(painter, node.styles, COLOR_ADDRESS)
      : styleWriteOp(painter, node.styles, COLOR_ADDRESS, before);
  return write.ok ? write.op : null;
}

/**
 * Where the block the hint is for is drawn, in the overlay's pixels, kept
 * current as the canvas moves (`watchCanvasFor`) and as what of it is on
 * screen moves (`watchScreenBand`); `null` while it isn't drawn.
 */
function useHintPlace(
  layer: React.RefObject<HTMLDivElement | null>,
  shownId: string | undefined,
  document: BlockDocument
): { readonly rect: Rect; readonly shown: Shown | null } | null {
  const [place, setPlace] = React.useState<{
    readonly rect: Rect;
    readonly shown: Shown | null;
  } | null>(null);
  const measure = React.useCallback(() => {
    const element = layer.current;
    const space =
      element === null ? null : overlaySpaceOf(element, CANVAS_ROOT_CLASS);
    const block =
      space === null || shownId === undefined
        ? null
        : nodeElement(space.root, shownId);
    const drawn =
      space !== null &&
      block !== null &&
      layoutFragments(block) > 0 &&
      !renderSkips(block);
    setPlace(
      drawn
        ? {
            rect: space.place(canvasContentRect(block, space.root)),
            shown: shownPart(space),
          }
        : null
    );
  }, [layer, shownId]);
  const canvasFrame = useCanvasFrame();
  React.useLayoutEffect(() => {
    measure();
  }, [measure, document, canvasFrame]);
  React.useEffect(
    () => watchCanvasFor(() => layer.current, measure),
    [layer, measure, canvasFrame]
  );
  // And when what of the canvas is on screen moves without the page moving:
  // a scroll of the canvas's scroller or of the host's around a zoomed frame,
  // or one of them resizing. The room above and below the block is judged
  // against that band, so it is heard from the same scrollers it is read from.
  React.useEffect(() => {
    if (shownId === undefined) return;
    const element = layer.current;
    const space =
      element === null ? null : overlaySpaceOf(element, CANVAS_ROOT_CLASS);
    if (space === null) return;
    return watchScreenBand(space.root, space.frame, measure);
  }, [layer, measure, shownId, canvasFrame]);
  return place;
}

/** The hint and its button, under the block that just landed. */
export function LightTextHint({
  editor,
  site: given,
  hidden = false,
}: LightTextHintProps): React.JSX.Element {
  // Held by what it carries, not by the object: a host may build a fresh one
  // each render, which would judge the page again every time.
  const { tokens, classes } = given;
  const site = React.useMemo(
    (): LightTextSite => ({
      ...(tokens === undefined ? {} : { tokens }),
      ...(classes === undefined ? {} : { classes }),
    }),
    [tokens, classes]
  );
  const layer = React.useRef<HTMLDivElement | null>(null);
  const [landed, setLanded] = useLandedBlock(editor, site);
  // The first landed block that still needs help: once it is fixed, the
  // next one is offered.
  const fix: LightTextFix | undefined = React.useMemo(() => {
    for (const id of landed) {
      const found = lightTextFix(editor.document, id, site);
      if (found !== undefined) return found;
    }
    return undefined;
  }, [editor.document, landed, site]);
  // Not offered where a lock refuses the edit, as no other control is.
  const offered =
    fix !== undefined && editor.lockRefusalFor([fix.op]) === undefined
      ? fix
      : undefined;

  // The block card's warning, while the block offered for is the one selected.
  const warn = useLightTextWarningSetter();
  const selectedHere =
    offered !== undefined && editor.selection.primary === offered.nodeId;
  const offeredId = offered?.nodeId;
  React.useEffect(() => {
    warn(selectedHere && offeredId !== undefined ? offeredId : null);
    return () => warn(null);
  }, [warn, selectedHere, offeredId]);

  const latest = React.useRef(editor);
  latest.current = editor;
  const place = useHintPlace(layer, offered?.nodeId, editor.document);

  const applyLightText = (): void => {
    if (offered === undefined) return;
    const before = colorOf(editor.document, offered.painter);
    const applied = editor.apply(offered.op);
    if (applied === null) return;
    const lit = JSON.stringify(colorOf(applied, offered.painter));
    focusCanvas(layer.current);
    const name =
      blockNameOf(applied, offered.painter) ?? LIGHT_TEXT_WORDS.container;
    toast.success(LIGHT_TEXT_WORDS.done(name), {
      duration: TOAST_MS,
      action: {
        label: LIGHT_TEXT_WORDS.undo,
        onClick: () => {
          const now = latest.current;
          // Takes back the color alone, as its own step, never by undoing
          // the newest step, which may be another change (a site style)
          // made since. Only while the container still has the color this
          // set: a color the author chose since is theirs, and stays.
          if (JSON.stringify(colorOf(now.document, offered.painter)) !== lit) {
            return;
          }
          const op = revertOp(now.document, offered.painter, before);
          if (op === null || now.apply(op) === null) return;
          // The dark text is back, and so is the hint, on its block.
          now.select(offered.nodeId);
          // Back in the queue, ahead of the rest of what landed with it.
          setLanded(queue =>
            queue.includes(offered.nodeId) ? queue : [offered.nodeId, ...queue]
          );
        },
      },
    });
  };

  return (
    <div
      ref={layer}
      // Over the canvas without taking its pointer, but for the hint itself.
      className="pointer-events-none absolute inset-0"
      // Always drawn, so the hint is announced when it appears in it. No
      // chrome marker here: the marker claims presses back with a rule that
      // outranks the utility above, and this layer covers the whole canvas.
      aria-live="polite"
    >
      {offered === undefined || place === null || hidden ? null : (
        <div
          data-light-text-hint={offered.nodeId}
          // The hint alone takes presses, as chrome over the canvas does.
          {...{ [CHROME_ATTRIBUTE]: "" }}
          className="pointer-events-auto absolute flex max-w-xs flex-col gap-2 rounded-md border border-border bg-background p-3 text-sm text-foreground shadow-md"
          // At the block's foot, measured from the canvas.
          style={hintBox(place.rect, place.shown)}
          // Kept off the canvas, which would select what lies under it.
          onClick={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
        >
          <p>{LIGHT_TEXT_WORDS.hint}</p>
          <button
            type="button"
            className="self-start rounded-md border border-border bg-primary px-3 py-1 text-sm font-medium text-primary-foreground"
            onClick={applyLightText}
          >
            {LIGHT_TEXT_WORDS.action}
          </button>
        </div>
      )}
    </div>
  );
}
