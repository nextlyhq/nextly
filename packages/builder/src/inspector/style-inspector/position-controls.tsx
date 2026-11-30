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
  type BreakpointId,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { chainedStyleOp } from "../../canvas/columns-layout";
import type { EditorState } from "../../editor-state";
import { parentIsNowItsFrame, POSITION_WORDS } from "../../glossary/words";
import { layerLabel } from "../../panels/layers/layers";
import { radioGroupStep } from "../../roving-radios";
import { frameWriteFor } from "../../styles/position-frame";
import {
  PIN_POINTS,
  pinPointOf,
  pinWrites,
  type PinnedValues,
  type PinPoint,
} from "../../styles/position-pin";
import { sharedStyleChanges } from "../../styles/shared-style-target";
import type { SideOrientation } from "../../styles/side-orientation";
import { readStyleValue, type StyleAddress } from "../../styles/style-values";
import { designIsWritable, lockViewOf } from "../inspector";

import { StyleTargetContext } from "./style-field-surroundings";
import {
  targetReadOnly,
  useFieldTarget,
  type FrameFor,
} from "./style-field-target";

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
 * Tells the Position group which parent an edit just made a block's frame,
 * by name, so it can say so. `null` where no Position group is drawn.
 */
const FramedBy = React.createContext<((parentName: string) => void) | null>(
  null
);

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
  if (framedBy === null) return undefined;
  return value => {
    const framed = frameWriteFor(editor.document, nodeId, address, value, id =>
      designIsWritable(editor.document, id, lockViewOf(editor))
    );
    if (framed === undefined) return undefined;
    return {
      op: framed.op,
      applied: () => framedBy(layerLabel(framed.parent)),
    };
  };
}

/**
 * The Position group's frame: hands its scheme field `useFrameFor`, and
 * holds the name of the parent an edit made the block's frame, for the block
 * it was made for, so another block's group never says it.
 */
export function PositionFrame({
  nodeId,
  children,
}: {
  nodeId: string;
  children: (framed: string | undefined) => React.ReactNode;
}): React.JSX.Element {
  const [framed, setFramed] = React.useState<
    { nodeId: string; parentName: string } | undefined
  >(undefined);
  const framedBy = React.useCallback(
    (parentName: string) => setFramed({ nodeId, parentName }),
    [nodeId]
  );
  return (
    <FramedBy.Provider value={framedBy}>
      {children(framed?.nodeId === nodeId ? framed.parentName : undefined)}
    </FramedBy.Provider>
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
 * the frame notes, and "Pin to" while the block is Absolute.
 */
export function PositionExtras({
  nodeId,
  state,
  breakpoint,
  editor,
  orientation,
  framed,
}: {
  nodeId: string;
  state: StyleState;
  breakpoint: BreakpointId;
  editor: EditorState;
  orientation: SideOrientation | undefined;
  /** The parent an edit just made this block's frame, by name. */
  framed: string | undefined;
}): React.JSX.Element {
  const target = React.useContext(StyleTargetContext);
  const inset: StyleAddress = {
    state,
    breakpoint,
    property: "position",
    path: ["inset"],
  };
  const field = useFieldTarget({
    editor,
    nodeId,
    address: inset,
    policy: undefined,
  });
  const scheme = readStyleValue(field.styles, { ...inset, path: ["type"] });
  // Nothing set draws as the default scheme, so that is the line shown.
  const shown = typeof scheme === "string" ? scheme : "static";
  const absolute = shown === "absolute";
  const stillThere = findNode(editor.document.nodes, nodeId) !== undefined;
  const readOnly = targetReadOnly(field.target, editor, nodeId);
  return (
    <div className="nx-position" data-scheme={shown}>
      <p className="nx-inspector__note" data-position-hint="">
        {SCHEME_HINTS[shown] ?? POSITION_WORDS.defaultHint}
      </p>
      {absolute && target.kind === "shared" ? (
        <p className="nx-inspector__note" data-position-frame="shared">
          {POSITION_WORDS.framedOnlyIfPositioned}
        </p>
      ) : null}
      {absolute && target.kind === "block" && framed !== undefined ? (
        <p className="nx-inspector__note" role="status" data-position-frame="">
          {parentIsNowItsFrame(framed)}
        </p>
      ) : null}
      {absolute && stillThere ? (
        <PinTo
          values={{
            inset: field.stored as PinnedValues["inset"],
            alignSelf: readStyleValue(field.styles, {
              ...inset,
              property: "alignSelf",
              path: [],
            }),
            justifySelf: readStyleValue(field.styles, {
              ...inset,
              property: "justifySelf",
              path: [],
            }),
          }}
          orientation={orientation}
          readOnly={readOnly !== undefined}
          onPin={point => {
            const writes = pinWrites(point, orientation);
            if (writes === undefined || readOnly !== undefined) return;
            // Every value at the edited state and device, as one step.
            const steps = writes.map(write => ({
              address: {
                state,
                breakpoint,
                property: write.property,
                path: write.path,
              },
              value: write.value,
            }));
            if (field.target.kind === "shared") {
              void field.target.write(sharedStyleChanges(steps));
              return;
            }
            const node = findNode(editor.document.nodes, nodeId);
            const op = node === undefined ? null : chainedStyleOp(node, steps);
            if (op !== null) editor.apply(op);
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
  readOnly,
  onPin,
}: {
  values: PinnedValues;
  orientation: SideOrientation | undefined;
  readOnly: boolean;
  onPin: (point: PinPoint) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  const grid = React.useRef<HTMLDivElement>(null);
  const pinned = pinPointOf(values, orientation);
  const chosen = pinned === "custom" ? undefined : pinned;
  const focusable = chosen ?? "top-left";
  const choose = (point: PinPoint) => {
    if (readOnly) return;
    onPin(point);
  };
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
              aria-disabled={readOnly ? true : undefined}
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
    </div>
  );
}
