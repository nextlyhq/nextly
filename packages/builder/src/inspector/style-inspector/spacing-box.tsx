/**
 * Which properties the Style tab's Spacing section draws as linked rows
 * (`spacing-box-fields.tsx`), and the keyboard half of a side drawn in a
 * compact box, which no field is drawn in now.
 *
 * A side resets by key rather than by Tab: its reset is out of the Tab order,
 * so typing round the box goes side to side, and Alt+Backspace in the side
 * does what its reset does. The key, the reset leaving the Tab order and the
 * side's description of the key are all decided from one question, whether
 * the field is drawn inside the spacing box, so they cannot disagree.
 *
 * @module spacing-box
 */

import type { StyleValue } from "@nextlyhq/blocks-engine";
import { detectApplePlatform } from "@nextlyhq/ui";
import * as React from "react";

import { spokenKeyHint } from "../../shell/key-hint";
import type { SideOrientation } from "../../styles/side-orientation";
import { sideBoxFor } from "../../styles/style-sides";

import type { InspectedStyleProperty } from "./style-inspector";

/** Padding and margin drawn as rows, and what the section shows besides. */
interface SpacingRings {
  readonly margin: InspectedStyleProperty | undefined;
  readonly padding: InspectedStyleProperty;
  readonly rest: readonly InspectedStyleProperty[];
}

/**
 * Whether the spacing section draws Padding and Margin as linked rows, and
 * from which properties.
 *
 * Drawn when padding is shown, offered and set side by side, and the
 * element's axes are known: the rows name the sides "Top" or "Left", which
 * only the axes can say. Until the canvas reports them each side is drawn
 * as its own field, under its logical name. Margin joins under the same
 * conditions. Anything else the section shows is drawn beneath the rows.
 */
export function spacingRings(
  shown: readonly InspectedStyleProperty[],
  orientation: SideOrientation | undefined
): SpacingRings | undefined {
  const ring = (key: string) =>
    shown.find(
      property =>
        property.property === key &&
        property.offered &&
        sideBoxFor(property.controls, orientation).boxed
    );
  const padding = ring("padding");
  if (padding === undefined) return undefined;
  const margin = ring("margin");
  return {
    margin,
    padding,
    rest: shown.filter(property => property !== padding && property !== margin),
  };
}

/**
 * Fields drawn compact: the spacing box's sides, which take a value typed
 * with its unit, show no unit menu, say "–" while unset rather than a hint
 * there is no room for, and reset by key.
 */
export const CompactSides: React.Context<boolean> = React.createContext(false);

/**
 * The id of a spacing-box side's description, which names its reset key: one
 * spelling for the field that writes it and the input that reads it.
 */
function sideKeysId(fieldId: string): string {
  return `${fieldId}-keys`;
}

/** The side a field draws, when it is drawn inside the spacing box. */
function spacingBoxSide(
  side: string | undefined,
  inSpacingBox: boolean
): string | undefined {
  return inSpacingBox ? side : undefined;
}

/**
 * The key handler of a spacing-box side, which resets by key rather than by
 * Tab: its reset is out of the Tab order, so typing round the box goes side
 * to side, and Alt+Backspace in the side does what the reset does when there
 * is a value here to reset. Named in the side's description. `undefined` for
 * a field that is not a side.
 */
function sideResetKeyDown(
  side: string | undefined,
  stored: StyleValue | undefined,
  readOnly: boolean,
  reset: () => void
): ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined {
  if (side === undefined) return undefined;
  const resettable = stored !== undefined && !readOnly;
  return event => {
    if (!resettable || !isResetKey(event)) return;
    // From this field only. React carries a key press out of a portal to the
    // component that opened it, so Alt+Backspace (delete a word) in the
    // variables list's search would otherwise reset the side behind it.
    if (!event.currentTarget.contains(event.target as Node)) return;
    // Taken from the field, where Alt+Backspace would otherwise delete the
    // word before the caret: here it is the side's reset.
    event.preventDefault();
    reset();
  };
}

/**
 * A spacing-box side's description, which its input names: how to reset it
 * from the keyboard now that its reset is not a Tab stop. Hidden, so it is
 * read as the side's description and not again, between the fields, by a
 * screen reader reading the panel through. Nothing for a field that is not a
 * side.
 */
function SideResetKeys({
  side,
  fieldId,
}: {
  side: string | undefined;
  fieldId: string;
}): React.JSX.Element | null {
  /*
   * The key in words as this keyboard names it (Option+Delete on Apple,
   * Alt+Backspace elsewhere): spoken text, where glyphs are skipped. Resolved after mounting:
   * a server render has no platform to ask, and a hint naming the wrong key
   * is worse than none for the moment before it is known.
   */
  const [apple, setApple] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    setApple(detectApplePlatform());
  }, []);
  if (side === undefined) return null;
  const keys = apple === null ? null : spokenKeyHint(RESET_KEYS, apple);
  return (
    <span id={sideKeysId(fieldId)} hidden>
      {keys === null ? null : `${keys} resets this side.`}
    </span>
  );
}

/** A side's reset key, as the shortcut grammar spells it. */
const RESET_KEYS = "alt+Backspace";

/** Alt+Backspace and no other modifier: a side's reset key. */
function isResetKey(event: React.KeyboardEvent): boolean {
  return (
    event.key === "Backspace" &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

/**
 * What a value field is described by: the refusal of what was typed, if any,
 * and for a side of the spacing box its reset key as well.
 */
export function fieldDescribedBy(
  refusal: string | undefined,
  side: boolean,
  fieldId: string
): string | undefined {
  const ids = side ? [refusal, sideKeysId(fieldId)] : [refusal];
  const joined = ids.filter(id => id !== undefined).join(" ");
  return joined === "" ? undefined : joined;
}

/**
 * A field's side-of-the-spacing-box keys, in one: its key handler, whether its
 * reset leaves the Tab order, and the description naming the key. Decided
 * once, from whether the field is drawn in the spacing box, so the three
 * agree; a side box drawn on its own keeps a reset to Tab to.
 */
export function sideKeysFor(
  side: string | undefined,
  /** Whether the field is drawn in the spacing box: {@link CompactSides}. */
  inSpacingBox: boolean,
  stored: StyleValue | undefined,
  readOnly: boolean,
  fieldId: string,
  /** The field's write, which a reset calls with `null`. */
  commit: (value: null) => unknown
): {
  onKeyDown: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined;
  resetByKey: boolean;
  hint: React.JSX.Element | null;
} {
  const boxSide = spacingBoxSide(side, inSpacingBox);
  return {
    onKeyDown: sideResetKeyDown(boxSide, stored, readOnly, () => commit(null)),
    resetByKey: boxSide !== undefined,
    hint: <SideResetKeys side={boxSide} fieldId={fieldId} />,
  };
}
