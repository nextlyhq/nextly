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
import type { EditorState } from "../editor-state";
import { CONNECT_WORDS } from "../glossary/words";
import type { Rect } from "../geometry";
import type { ContentServices } from "../inspector/content/content-controls";
import { inspectSelection, type EditableProp } from "../inspector/inspector";
import { blockNameOf } from "../panels/layers/layers";
import { CANVAS_ROOT_CLASS, type PreferenceStore } from "../shell-state";

import { nodeElement } from "./canvas-addressing";
import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { useCanvasFrame } from "./canvas-frame-context";
import { watchCanvasFor } from "./canvas-geometry-watch";
import { isElement } from "./dom-kind";
import {
  canvasContentRect,
  layoutFragments,
  onScreenOf,
  overlaySpaceOf,
  renderSkips,
} from "./geometry-dom";
import {
  EDITING_ATTRIBUTE,
  elementWords,
  type InlineTextEditing,
} from "./use-inline-text";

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
  /** The plain value open for typing on the canvas, or `null`. */
  readonly editing: InlineTextEditing | null;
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

/** The room the hint needs below a block before it is drawn above instead. */
const HINT_ROOM_PX = 140;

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
  editing: InlineTextEditing | null,
  seen: PreferenceStore | undefined
): readonly [Offered | null, (next: Offered | null) => void] {
  const [offered, setOffered] = React.useState<Offered | null>(null);
  const { document: canvasDocument } = useCanvasFrame();
  const latest = React.useRef(editor);
  latest.current = editor;
  const plain = editing !== null && editing.exposure === undefined;
  const nodeId = editing?.nodeId;
  const prop = editing?.prop;
  const listening = plain && offered === null && !seenBy(seen);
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
      remember(seen);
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
            block: space.place(canvasContentRect(block, space.root)),
            screen: onScreenOf(space),
          }
        : null
    );
  }, [layer, shownId]);
  const canvasFrame = useCanvasFrame();
  React.useLayoutEffect(() => {
    measure();
  }, [measure, editor.document, canvasFrame]);
  React.useEffect(
    () => watchCanvasFor(() => layer.current, measure),
    [layer, measure, canvasFrame]
  );
  return place;
}

/**
 * Where the hint is drawn: under the block, its right edge at the block's;
 * above the block where the canvas shows too little below it and enough
 * above.
 */
function hintBox(
  block: Rect,
  screen: Rect
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly transform?: string;
} {
  const left = Math.max(block.x, block.x + block.width - HINT_WIDTH_PX);
  const below = block.y + block.height + GAP_PX;
  if (
    below + HINT_ROOM_PX > screen.y + screen.height &&
    block.y - HINT_ROOM_PX > screen.y
  ) {
    return {
      left,
      top: block.y - GAP_PX,
      width: HINT_WIDTH_PX,
      transform: "translateY(-100%)",
    };
  }
  return { left, top: below, width: HINT_WIDTH_PX };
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
  const [offered, setOffered] = useFirstTyping(editor, editing, seen);
  const [picking, setPicking] = React.useState(false);
  const place = useHintPlace(layer, offered?.nodeId, editor);
  const prop =
    offered === null ? undefined : connectableProp(editor, offered);
  const close = () => {
    setPicking(false);
    setOffered(null);
  };
  const connect: React.ComponentProps<typeof BindingPicker>["onPick"] =
    picked => {
      if (offered === null) return;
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
      close();
      if (op === null || editor.apply(op) === null) {
        toast.error(REPEATED_TEXT_WORDS.refused);
        return;
      }
      toast.success(REPEATED_TEXT_WORDS.connected(picked.label));
    };
  const shown =
    offered !== null && prop !== undefined && place !== null && !hidden;
  return (
    <div
      ref={layer}
      // Over the canvas without taking its pointer, but for the hint itself.
      className="pointer-events-none absolute inset-0"
      // Always drawn, so the hint is announced when it appears in it.
      aria-live="polite"
    >
      {!shown ? null : (
        <div
          data-repeated-text-hint={offered.nodeId}
          // The hint alone takes presses, as chrome over the canvas does.
          {...{ [CHROME_ATTRIBUTE]: "" }}
          {...(picking
            ? {
                role: "dialog",
                "aria-label": REPEATED_TEXT_WORDS.pickerHeading,
              }
            : {})}
          className="pointer-events-auto absolute flex flex-col gap-2.5 rounded-lg border border-info-border bg-info-surface p-3 text-xs text-foreground shadow-md"
          style={hintBox(place.block, place.screen)}
          // Kept off the canvas, which would select what lies under it.
          onClick={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
        >
          {picking ? (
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
                  onPick={connect}
                />
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPicking(false)}
                >
                  {REPEATED_TEXT_WORDS.back}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="flex items-start gap-2 font-medium text-info-text">
                <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                <span>{REPEATED_TEXT_WORDS.hint(entry)}</span>
              </p>
              <div className="flex justify-end gap-1.5">
                <Button type="button" variant="ghost" size="sm" onClick={close}>
                  {REPEATED_TEXT_WORDS.keep}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setPicking(true)}
                >
                  <Link2 aria-hidden="true" className="size-3.5" />
                  {REPEATED_TEXT_WORDS.connect}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
