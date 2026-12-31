"use client";

/**
 * What the Position group draws under its scheme: a line saying what the
 * chosen scheme does, the note that a block made Absolute took its parent as
 * its frame, and, while it is Absolute, "Pin to": nine points that write the
 * offsets for a corner of the frame. The four offsets stay below, editable.
 *
 * The frame itself is written with the block's own edit, in one step
 * (`frameWriteFor`, through the field's `frameFor`); this module only says it.
 *
 * @module position-controls
 */
import {
  findNode,
  getBlock,
  type BlockDocument,
  type BreakpointId,
  type BreakpointSet,
  type NodeStyles,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { drawsStretchedLink } from "@nextlyhq/blocks-react";
import * as React from "react";

import {
  drawnRelativeAsLink,
  parentIsNowItsFrame,
  parentLockedNotFrame,
  parentOffersNoPosition,
  POSITION_WORDS,
  sharedStyleDrawsDefault,
} from "../../glossary/words";
import { layerLabel } from "../../panels/layers/layers";
import { radioGroupStep } from "../../shared/roving-radios";
import type { EditorState } from "../../store/editor-state";
import {
  BASE_BREAKPOINT,
  compiledViewportOrder,
} from "../../styles/breakpoints";
import { keywordOf } from "../../styles/css-keyword";
import { ownCascade } from "../../styles/plain-layout";
import { frameWriteFor } from "../../styles/position-frame";
import {
  LEFT_TO_RIGHT,
  PIN_POINTS,
  pinPointOf,
  pinSizesOf,
  pinWrites,
  type PinPoint,
} from "../../styles/position-pin";
import type { SideOrientation } from "../../styles/side-orientation";
import {
  readStyleValue,
  type StyleAddress,
  type StylePolicy,
} from "../../styles/style-values";
import { designIsWritable, lockViewOf } from "../inspector";

import {
  AppliedAtTier,
  AppliedToBlocks,
  StyleTargetContext,
  type CascadeAt,
} from "./style-field-surroundings";
import {
  fieldStyles,
  targetReadOnly,
  useFieldTarget,
  type FrameFor,
} from "./style-field-target";
import { offeredStyleProperties } from "./style-inspector";
import type { StyleTarget } from "./style-target";

/** Each point's name, as "Pin to" says it. */
const POINT_NAMES: Readonly<Record<PinPoint, string>> = {
  "top-left": POSITION_WORDS.topLeft,
  "top-center": POSITION_WORDS.topCenter,
  "top-right": POSITION_WORDS.topRight,
  "middle-left": POSITION_WORDS.middleLeft,
  "middle-center": POSITION_WORDS.center,
  "middle-right": POSITION_WORDS.middleRight,
  "bottom-left": POSITION_WORDS.bottomLeft,
  "bottom-center": POSITION_WORDS.bottomCenter,
  "bottom-right": POSITION_WORDS.bottomRight,
};

/** The line under each scheme, saying what it does. */
const SCHEME_HINTS: Readonly<Record<string, string>> = {
  static: POSITION_WORDS.defaultHint,
  relative: POSITION_WORDS.relativeHint,
  absolute: POSITION_WORDS.absoluteHint,
  fixed: POSITION_WORDS.fixedHint,
  sticky: POSITION_WORDS.stickyHint,
};

/**
 * What an Absolute edit did to the block's parent, for the Position group to
 * say, by its name: made it the frame, or left it, locked or offering no
 * Position.
 */
export interface FrameNote {
  readonly name: string;
  readonly kind: "framed" | "locked" | "unoffered";
}

/**
 * Tells the Position group what an edit just did to a block's parent, so it
 * can say so. `null` where no Position group is drawn.
 */
const FramedBy = React.createContext<((note: FrameNote) => void) | null>(null);

/**
 * The frame a write of this field brings with it: where the field is the
 * Position group's scheme, choosing Absolute for a block whose parent isn't
 * positioned makes the parent Relative in the same step (`frameWriteFor`),
 * and the group says so. `undefined` for every other field.
 */
export function useFrameFor(
  editor: EditorState,
  nodeId: string,
  address: StyleAddress
): FrameFor | undefined {
  const framedBy = React.useContext(FramedBy);
  const blocks = React.useContext(AppliedToBlocks);
  if (framedBy === null) return undefined;
  return value => {
    const framed = frameWriteFor(editor.document, nodeId, address, value, {
      writable: id => designIsWritable(editor.document, id, lockViewOf(editor)),
      // Device by device, widest first; the base alone outside a Style tab.
      devices: blocks?.devices ?? [BASE_BREAKPOINT],
      // Whether the parent frames the block, and whether it draws a box at
      // all, read through the cascade where there is one: a shared style or
      // one device's value counts as surely as its own Normal value.
      ...(blocks?.applied === undefined ? {} : { applied: blocks.applied }),
      // Asked of the parent's supports, as its own Style tab's rows are.
      offersPosition: id =>
        offeredStyleProperties(
          findNode(editor.document.nodes, id)?.type ?? ""
        ).has("position"),
    });
    if (framed === undefined) return undefined;
    // A parent left as it is brings no write, and the group says why the
    // block is not framed by it.
    return {
      op: framed.kind === "framed" ? framed.op : undefined,
      applied: () =>
        framedBy({ name: layerLabel(framed.parent), kind: framed.kind }),
    };
  };
}

/** The parent an edit made a block's frame, and the document it made. */
interface Framed {
  readonly nodeId: string;
  readonly note: FrameNote;
  /**
   * The document the edit left, once drawn: the note holds only while it is
   * the one on screen, since after any other edit one Undo no longer takes
   * the frame back.
   */
  readonly document?: BlockDocument;
}

/**
 * The Position group's frame: hands its scheme field `useFrameFor`, and
 * holds the name of the parent an edit made the block's frame, for the block
 * it was made for and only until the next change to the document, so the
 * note's "Undo puts it back" is never said of a different step.
 */
export function PositionFrame({
  nodeId,
  document,
  children,
}: {
  nodeId: string;
  /** The document now: a change to it ends the note. */
  document: BlockDocument;
  children: (framed: FrameNote | undefined) => React.ReactNode;
}): React.JSX.Element {
  const [framed, setFramed] = React.useState<Framed | undefined>(undefined);
  const framedBy = React.useCallback(
    (note: FrameNote) => setFramed({ nodeId, note }),
    [nodeId]
  );
  // The first document drawn after the edit is the one it made; any later
  // one (another edit, an Undo, a redo) is a different step.
  React.useEffect(() => {
    setFramed(held => {
      if (held === undefined) return held;
      if (held.document === undefined) return { ...held, document };
      return held.document === document ? held : undefined;
    });
  }, [document, framed]);
  const holds =
    framed !== undefined &&
    framed.nodeId === nodeId &&
    framed.document === document;
  return (
    <FramedBy.Provider value={framedBy}>
      {children(holds ? framed.note : undefined)}
    </FramedBy.Provider>
  );
}

/** What Position reads at the edited state and device, by its CSS name. */
const POSITION_VALUES = {
  scheme: { css: "position", property: "position", path: ["type"] },
  blockStart: {
    css: "inset-block-start",
    property: "position",
    path: ["inset", "blockStart"],
  },
  blockEnd: {
    css: "inset-block-end",
    property: "position",
    path: ["inset", "blockEnd"],
  },
  inlineStart: {
    css: "inset-inline-start",
    property: "position",
    path: ["inset", "inlineStart"],
  },
  inlineEnd: {
    css: "inset-inline-end",
    property: "position",
    path: ["inset", "inlineEnd"],
  },
  marginBlockStart: {
    css: "margin-block-start",
    property: "margin",
    path: ["blockStart"],
  },
  marginBlockEnd: {
    css: "margin-block-end",
    property: "margin",
    path: ["blockEnd"],
  },
  marginInlineStart: {
    css: "margin-inline-start",
    property: "margin",
    path: ["inlineStart"],
  },
  marginInlineEnd: {
    css: "margin-inline-end",
    property: "margin",
    path: ["inlineEnd"],
  },
  width: { css: "width", property: "width", path: [] },
  height: { css: "height", property: "height", path: [] },
} as const;

type PositionKey = keyof typeof POSITION_VALUES;
type PositionValues = Readonly<Partial<Record<PositionKey, string>>>;

const POSITION_KEYS = Object.keys(POSITION_VALUES) as PositionKey[];

/** What a target stores for Position at one state and device, as text. */
function ownPositionAt(
  styles: NodeStyles | undefined,
  state: StyleState,
  device: string
): PositionValues {
  const values: Partial<Record<PositionKey, string>> = {};
  for (const key of POSITION_KEYS) {
    const { property, path } = POSITION_VALUES[key];
    const value = readStyleValue(styles, {
      state,
      breakpoint: device,
      property,
      path,
    });
    if (typeof value === "string") values[key] = value;
    // A variable set here is a value too, though no point's.
    else if (value !== undefined) values[key] = JSON.stringify(value);
  }
  return values;
}

/**
 * What is in force for Position at the edited state and device, which the
 * hint, whether Pin to shows and its read-back all follow. A block reads
 * what the cascade applies to it (its own values over a shared style it
 * wears, a wider device's and its block's defaults); a shared style, or a
 * block where no cascade is compiled, reads its own values cascading across
 * devices and from the Normal state.
 */
function positionInForce({
  target,
  styles,
  applied,
  state,
  breakpoint,
  breakpoints,
}: {
  target: StyleTarget;
  styles: NodeStyles | undefined;
  applied: CascadeAt | undefined;
  state: StyleState;
  breakpoint: BreakpointId;
  breakpoints: BreakpointSet | undefined;
}): PositionValues {
  if (target.kind === "block" && applied !== undefined) {
    const values: Partial<Record<PositionKey, string>> = {};
    for (const key of POSITION_KEYS) {
      const answer = applied(breakpoint, POSITION_VALUES[key].css);
      if (answer !== undefined) values[key] = answer.value;
    }
    return values;
  }
  return storedPosition(styles, state, breakpoint, breakpoints);
}

/**
 * The scheme in force for Position at the edited state and device, as the
 * group's line reads it: Relative, Absolute, Fixed or Sticky from wherever it
 * comes (the block, a shared style it wears, a wider device), and `static`
 * where nothing sets one. A shared style edited on its own reads its own.
 */
export function useSchemeInForce({
  editor,
  nodeId,
  state,
  breakpoint,
  breakpoints,
}: {
  editor: EditorState;
  nodeId: string;
  state: StyleState;
  breakpoint: BreakpointId;
  breakpoints: BreakpointSet | undefined;
}): string {
  const target = React.useContext(StyleTargetContext);
  const applied = React.useContext(AppliedAtTier);
  const { styles } = fieldStyles(target, editor, nodeId);
  return schemeShown(
    positionInForce({ target, styles, applied, state, breakpoint, breakpoints })
  );
}

/**
 * The scheme a reading of Position draws as: the keyword as the browser
 * reads it (`ABSOLUTE`, escapes), and the default scheme where none is in
 * force.
 */
function schemeShown(inForce: PositionValues): string {
  return keywordOf(inForce.scheme) || "static";
}

/**
 * What a target stores for Position at the edited state and device: its own
 * values cascading across devices and from the Normal state, with nothing a
 * shared style or the page's compile adds.
 */
function storedPosition(
  styles: NodeStyles | undefined,
  state: StyleState,
  breakpoint: BreakpointId,
  breakpoints: BreakpointSet | undefined
): PositionValues {
  return ownCascade<PositionKey>(
    compiledViewportOrder(breakpoints),
    device => ownPositionAt(styles, state, device),
    device => ownPositionAt(styles, "base", device)
  )(breakpoint);
}

/**
 * What a linked Box, Card or Column is called in Position's lines ("card"),
 * while it draws a stretched link (`drawsStretchedLink`, the page compile's
 * own question); `undefined` for any other block.
 */
function linkedBlockName(
  editor: EditorState,
  nodeId: string
): string | undefined {
  const node = findNode(editor.document.nodes, nodeId);
  if (node === undefined) return undefined;
  const definition = getBlock(node.type);
  if (!drawsStretchedLink(definition, node.props)) return undefined;
  return (definition?.editor?.label ?? "block").toLowerCase();
}

/**
 * Which line a linked container's Position draws. Its link is laid over it
 * and fills it while it is positioned: `drawnRelative` where its Position is
 * Default, which the page compiles as Relative for it, and `sharedDefault`
 * where a shared style it wears draws it as Default, which the compile leaves
 * as it is, so the link's click area reaches past it. Nothing for a Position
 * that already frames the link.
 */
function linkedNoteKind(
  stored: PositionValues,
  inForce: ReturnType<CascadeAt>
): "drawnRelative" | "sharedDefault" | undefined {
  const sharedDefault =
    inForce !== undefined &&
    !inForce.own &&
    keywordOf(inForce.value) === "static";
  if (sharedDefault) return "sharedDefault";
  const own = keywordOf(stored.scheme);
  if (own === "static") return "drawnRelative";
  return own === undefined && inForce === undefined
    ? "drawnRelative"
    : undefined;
}

/**
 * Under Position on a linked Box, Card or Column: that its Default is drawn as
 * Relative, or that a shared style draws it as Default. Nothing on another
 * block or on a shared style being edited, which no one link belongs to.
 */
function LinkedPositionNote({
  editor,
  nodeId,
  target,
  styles,
  applied,
  state,
  breakpoint,
  breakpoints,
}: {
  editor: EditorState;
  nodeId: string;
  target: StyleTarget;
  styles: NodeStyles | undefined;
  applied: CascadeAt | undefined;
  state: StyleState;
  breakpoint: BreakpointId;
  breakpoints: BreakpointSet | undefined;
}): React.JSX.Element | null {
  if (target.kind !== "block") return null;
  const block = linkedBlockName(editor, nodeId);
  if (block === undefined) return null;
  const kind = linkedNoteKind(
    storedPosition(styles, state, breakpoint, breakpoints),
    applied?.(breakpoint, POSITION_VALUES.scheme.css)
  );
  if (kind === undefined) return null;
  return (
    <p
      className="nx-inspector__note"
      data-position-linked={kind === "sharedDefault" ? "shared" : ""}
    >
      {kind === "sharedDefault"
        ? sharedStyleDrawsDefault(block)
        : drawnRelativeAsLink(block)}
    </p>
  );
}

/** The point an arrow moves to, wrapping at an edge, as every 3×3 here does. */
function pointAfter(key: string, from: PinPoint): PinPoint | undefined {
  const step = radioGroupStep(key);
  if (step === null) return undefined;
  const at = PIN_POINTS.indexOf(from);
  const across = key === "ArrowLeft" || key === "ArrowRight";
  const column = across ? ((at % 3) + step + 3) % 3 : at % 3;
  const row = across ? Math.floor(at / 3) : (Math.floor(at / 3) + step + 3) % 3;
  return PIN_POINTS[row * 3 + column];
}

/**
 * What the Position group draws under its scheme field: the scheme's line,
 * the frame notes, and "Pin to" while the block is Absolute, all read from
 * what is in force rather than only what is stored here.
 */
export function PositionExtras({
  nodeId,
  state,
  breakpoint,
  breakpoints,
  editor,
  policy,
  orientation,
  offered,
  framed,
}: {
  nodeId: string;
  state: StyleState;
  breakpoint: BreakpointId;
  breakpoints: BreakpointSet | undefined;
  editor: EditorState;
  policy: StylePolicy | undefined;
  orientation: SideOrientation | undefined;
  /**
   * Whether the block offers Position. One that has withdrawn it keeps a
   * stored value only to clear, so Pin to, which would author more, is off.
   */
  offered: boolean;
  /** What an edit just did to this block's parent, while it still holds. */
  framed: FrameNote | undefined;
}): React.JSX.Element {
  const applied = React.useContext(AppliedAtTier);
  const field = useFieldTarget({
    editor,
    nodeId,
    address: { state, breakpoint, property: "position", path: ["inset"] },
    policy,
  });
  const inForce = positionInForce({
    target: field.target,
    styles: field.styles,
    applied,
    state,
    breakpoint,
    breakpoints,
  });
  // Nothing in force draws as the default scheme, so that is the line shown.
  const shown = schemeShown(inForce);
  const absolute = shown === "absolute";
  const shared = field.target.kind === "shared";
  const stillThere = findNode(editor.document.nodes, nodeId) !== undefined;
  const readOnly = targetReadOnly(field.target, editor, nodeId);
  /*
   * The axes a point is said in. A block's own, as the canvas measured them,
   * and none until it has. A shared style is worn by blocks of either
   * direction, so it has no one element's axes: its points are read left to
   * right, which the inline sides follow, and the panel says so.
   */
  const axes = shared ? LEFT_TO_RIGHT : orientation;
  const unmeasured = axes === undefined;
  /*
   * The sizes the block has of its own, by anything but `auto`: a centered
   * axis without one is given Fit, and one the author set is kept.
   */
  const sized = pinSizesOf(inForce);
  /*
   * A point is offered where the block offers everything it writes: a
   * middle point writes margins and, without a size, Width or Height, which
   * a block offering Position alone does not offer. Asked of the selected
   * block's supports, as the Style tab's own rows are.
   */
  const offeredHere = offeredStyleProperties(
    findNode(editor.document.nodes, nodeId)?.type ?? ""
  );
  const pointOffered = (point: PinPoint): boolean =>
    pinWrites(point, axes, sized)?.every(write =>
      offeredHere.has(write.property)
    ) ?? false;
  const someWithheld = PIN_POINTS.some(point => !pointOffered(point));
  // A vertical writing mode has no plain top and left to pin to.
  const pinnable = pinWrites("top-left", axes, sized) !== undefined;
  return (
    <div className="nx-position" data-scheme={shown}>
      <p className="nx-inspector__note" data-position-hint="">
        {SCHEME_HINTS[shown] ?? POSITION_WORDS.defaultHint}
      </p>
      <LinkedPositionNote
        editor={editor}
        nodeId={nodeId}
        target={field.target}
        styles={field.styles}
        applied={applied}
        state={state}
        breakpoint={breakpoint}
        breakpoints={breakpoints}
      />
      {absolute && shared ? (
        <p className="nx-inspector__note" data-position-frame="shared">
          {POSITION_WORDS.framedOnlyIfPositioned}
        </p>
      ) : null}
      {absolute && !shared && framed !== undefined ? (
        <p
          className="nx-inspector__note"
          role="status"
          data-position-frame={framed.kind === "framed" ? "" : framed.kind}
        >
          {framed.kind === "locked"
            ? parentLockedNotFrame(framed.name)
            : framed.kind === "unoffered"
              ? parentOffersNoPosition(framed.name)
              : parentIsNowItsFrame(framed.name)}
        </p>
      ) : null}
      {absolute && stillThere ? (
        <PinTo
          values={{
            inset: {
              blockStart: inForce.blockStart,
              blockEnd: inForce.blockEnd,
              inlineStart: inForce.inlineStart,
              inlineEnd: inForce.inlineEnd,
            },
            margin: {
              blockStart: inForce.marginBlockStart,
              blockEnd: inForce.marginBlockEnd,
              inlineStart: inForce.marginInlineStart,
              inlineEnd: inForce.marginInlineEnd,
            },
            width: inForce.width,
            height: inForce.height,
          }}
          orientation={axes}
          unavailable={readOnly !== undefined || !pinnable || !offered}
          offered={pointOffered}
          note={
            unmeasured
              ? POSITION_WORDS.pinWaitsForCanvas
              : !pinnable
                ? POSITION_WORDS.pinUnavailable
                : someWithheld && offered
                  ? POSITION_WORDS.middleNeedsSpacing
                  : shared
                    ? POSITION_WORDS.sharedPinFollowsText
                    : undefined
          }
          issue={field.issue}
          onPin={point => {
            const writes = pinWrites(point, axes, sized);
            if (!pointOffered(point)) return;
            if (writes === undefined || readOnly !== undefined || !offered) {
              return;
            }
            // Every value at the edited state and device, as one step,
            // through the field's own write path: a lock, a refusal and a
            // shared style's later refusal are each said beside the picker.
            field.commitWrites(
              writes.map(write => ({
                address: {
                  state,
                  breakpoint,
                  property: write.property,
                  path: write.path,
                },
                value: write.value,
              }))
            );
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * "Pin to": nine points in a 3×3 radio group, one tab stop, moved with the
 * arrows, each named ("Top left"). The point the block is pinned to is
 * checked; offsets set any other way read "Custom".
 */
function PinTo({
  values,
  orientation,
  unavailable,
  offered,
  note,
  issue,
  onPin,
}: {
  values: Parameters<typeof pinPointOf>[0];
  orientation: SideOrientation | undefined;
  /** Locked, or with no plain top and left: drawn, but nothing chosen. */
  unavailable: boolean;
  /** Whether one point is offered on this block; one that isn't is off. */
  offered: (point: PinPoint) => boolean;
  /** A line under the points, saying how they read here. */
  note: string | undefined;
  /** The last pin's refusal, said under the points. */
  issue: string | null;
  onPin: (point: PinPoint) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  const noteId = React.useId();
  const issueId = React.useId();
  const grid = React.useRef<HTMLDivElement>(null);
  const pinned = pinPointOf(values, orientation);
  const chosen = pinned === "custom" ? undefined : pinned;
  const focusable = chosen ?? "top-left";
  const choose = (point: PinPoint) => {
    if (unavailable || !offered(point)) return;
    onPin(point);
  };
  const described = [
    note === undefined ? undefined : noteId,
    issue === null ? undefined : issueId,
  ].filter(id => id !== undefined);
  const move = (event: React.KeyboardEvent, from: PinPoint) => {
    const next = pointAfter(event.key, from);
    if (next === undefined) return;
    event.preventDefault();
    // A radio group's arrows choose as they move, as every radio group here
    // does.
    choose(next);
    grid.current?.querySelector<HTMLElement>(`[data-point="${next}"]`)?.focus();
  };
  return (
    <div className="nx-pin">
      <p className="nx-pin__label" id={labelId}>
        {POSITION_WORDS.pinTo}
      </p>
      <div
        ref={grid}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={
          described.length === 0 ? undefined : described.join(" ")
        }
        aria-disabled={unavailable ? true : undefined}
        className="nx-pin__points"
      >
        {PIN_POINTS.map(point => {
          return (
            <button
              key={point}
              type="button"
              role="radio"
              data-point={point}
              aria-checked={point === chosen}
              aria-label={POINT_NAMES[point]}
              aria-disabled={unavailable || !offered(point) ? true : undefined}
              title={POINT_NAMES[point]}
              tabIndex={point === focusable ? 0 : -1}
              className="nx-pin__point"
              onClick={() => choose(point)}
              onKeyDown={event => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  choose(point);
                  return;
                }
                move(event, point);
              }}
            />
          );
        })}
      </div>
      <p className="nx-pin__readout" aria-live="polite">
        {pinned === undefined
          ? ""
          : pinned === "custom"
            ? POSITION_WORDS.custom
            : POINT_NAMES[pinned]}
      </p>
      {note === undefined ? null : (
        <p className="nx-inspector__note" id={noteId} data-pin-note="">
          {note}
        </p>
      )}
      {issue === null ? null : (
        <p className="nx-inspector__error" id={issueId} role="alert">
          {issue}
        </p>
      )}
    </div>
  );
}
