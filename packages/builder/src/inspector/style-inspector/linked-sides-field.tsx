"use client";

/**
 * A value set on four sides as one: a border's width, drawn as one field
 * with a link toggle, "Same on all sides", pressed by default. Pressed, the
 * field's value is written to all four sides at once (and its Reset clears
 * them together); turned off, the four sides are listed Top, Right, Bottom,
 * Left, each its own field. While the sides differ the toggle is off, and
 * pressing it again gives every side the first one's value, in one step.
 *
 * Drawing only. The sides are stored as they always were, one value each,
 * so a page draws the same whichever way the panel shows them.
 *
 * @module linked-sides-field
 */
import {
  getStyleProperty,
  isTokenRef,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import { Link2, Link2Off, Scan, Square, type LucideIcon } from "lucide-react";
import * as React from "react";

import { SIDE_LINK_WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import type { SideOrientation } from "../../styles/side-orientation";
import {
  styleControlsFor,
  type StyleControl,
  type StyleControlVariants,
} from "../../styles/style-controls";
import {
  linkedValueOf,
  physicalCornerName,
  sidesAgree,
  sidesAroundTheBox,
  type LinkedSides,
} from "../../styles/style-sides";
import { readStyleValue } from "../../styles/style-values";
import { fieldLabel } from "../inspector";

import {
  StyleTargetContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import {
  fieldStyles,
  LinkedPathsContext,
  type LinkedPaths,
  targetKey,
  targetReadOnly,
  useFieldTarget,
} from "./style-field-target";

/** A side's field, drawn by the property's own fields with this label. */
export type SideField = (
  control: StyleControl,
  label: string
) => React.JSX.Element;

/**
 * What each side shows, going round the box: its own value at the edited
 * address, or else the one reaching it from elsewhere. Two sides that show
 * the same are the same to the author, wherever each value comes from.
 */
function shownValues(
  sides: readonly StyleControl[],
  surroundings: StyleFieldSurroundings,
  styles: Parameters<typeof readStyleValue>[0]
): { shown: (StyleValue | undefined)[]; owned: boolean[] } {
  const owned: boolean[] = [];
  const shown = sides.map(control => {
    const own = readStyleValue(styles, {
      state: surroundings.state,
      breakpoint: surroundings.breakpoint,
      property: control.property,
      path: control.path,
    });
    owned.push(own !== undefined);
    if (own !== undefined) return own;
    const provenance = surroundings.provenanceOf(control.leaf)?.provenance;
    return provenance?.kind === "inherited"
      ? provenance.entry.value
      : undefined;
  });
  return { shown, owned };
}

export function LinkedSidesField({
  group,
  surroundings,
  sideLabel,
  field,
}: {
  group: LinkedSides;
  surroundings: StyleFieldSurroundings;
  /** A side's name, as the property's other fields name its positions. */
  sideLabel: (control: StyleControl) => string;
  field: SideField;
}): React.JSX.Element {
  const { editor, nodeId, state, breakpoint, policy, orientation } =
    surroundings;
  const target = React.useContext(StyleTargetContext);
  const sides = sidesAroundTheBox(group.sides, orientation);
  const [first] = sides;
  const label = fieldLabel(group.path[group.path.length - 1] ?? "");
  const { styles } = fieldStyles(target, editor, nodeId);
  const { shown: values, owned } = shownValues(sides, surroundings, styles);
  // One value only where all four show it and all four are set here, or
  // none are: the one field's Reset and Move then take all four together.
  const agree = sidesAgree(values) && owned.every(each => each === owned[0]);
  // Off by the author's choice; sides that differ are off whatever it says.
  const [split, setSplit] = React.useState(!agree);
  const linked = agree && !split;
  // The one write path every field here uses, for relinking the sides.
  const writes = useFieldTarget({
    editor,
    nodeId,
    address: {
      state,
      breakpoint,
      property: first?.property ?? "",
      path: first?.path ?? [],
    },
    policy,
  });
  const readOnly = targetReadOnly(target, editor, nodeId) !== undefined;
  const paths = sides.map(control => control.path);
  const press = () => {
    if (linked) {
      setSplit(true);
      return;
    }
    // Linked again: every side takes the first one's value, as one edit.
    const value = linkedValueOf(values);
    if (!agree && value !== undefined) {
      if (writes.commitSides(paths, value) === "refused") return;
    }
    setSplit(false);
  };
  const toggle = (
    <LinkToggle
      pressed={linked}
      name={SIDE_LINK_WORDS.sameOnAllSides}
      disabled={readOnly}
      onPress={press}
    />
  );
  if (linked && first !== undefined) {
    return (
      <div className="nx-linked-sides" data-linked="">
        <LinkedPathsContext.Provider value={{ paths, group: group.path }}>
          {field(first, label)}
        </LinkedPathsContext.Provider>
        {toggle}
      </div>
    );
  }
  return (
    <div className="nx-linked-sides" data-linked="false">
      <div className="nx-inspector__field nx-linked-sides__head">
        <span className="nx-inspector__field-name">{label}</span>
        {/* The row's control: what the sides do, and the toggle at its end. */}
        <span className="nx-linked-sides__state">
          <span className="nx-linked-sides__differ">
            {agree ? "" : SIDE_LINK_WORDS.sidesDiffer}
          </span>
          {toggle}
        </span>
      </div>
      {sides.map(control => (
        <React.Fragment key={control.path.join(".")}>
          {field(control, sideLabel(control))}
        </React.Fragment>
      ))}
      {writes.issue === null ? null : (
        <p className="nx-inspector__error" role="alert">
          {writes.issue}
        </p>
      )}
    </div>
  );
}

/**
 * The link toggle: pressed while one value sets every side. A button with
 * `aria-pressed`, named for what pressed means, its name its tooltip too.
 */
function LinkToggle({
  pressed,
  name,
  disabled,
  onPress,
}: {
  pressed: boolean;
  name: string;
  disabled: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const Icon = pressed ? Link2 : Link2Off;
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content={name}>
        <button
          type="button"
          className="nx-link-toggle"
          aria-pressed={pressed}
          aria-label={name}
          disabled={disabled}
          onClick={onPress}
        >
          <Icon size={14} aria-hidden="true" />
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}

/**
 * "All | Corners" drawn as icons, each named by its word: one rounded square
 * for one radius on every corner, four corners for a radius on each.
 */
const CORNER_FORM_ICONS: readonly [LucideIcon, LucideIcon] = [Square, Scan];

/** A radius's corners as one value or four: its "All | Corners" form choice. */
export interface LinkedCorners {
  /** The form shown: 0 for All, 1 for Corners. */
  readonly active: number;
  /** The icon each form is drawn as, All's then Corners', named by its word. */
  readonly icons: readonly [LucideIcon, LucideIcon];
  /** Choose a form, keeping the value: see {@link useLinkedCorners}. */
  readonly choose: (arm: number) => void;
  /** Why the last switch could not be written, said beside the choice. */
  readonly issue: string | null;
  /**
   * Where All is drawn over four equal corners: the one-value control, and
   * the corners its value is read from and written to.
   */
  readonly allOverCorners?: {
    readonly control: StyleControl;
    readonly linked: LinkedPaths;
  };
}

/** Whether a form choice is a length beside four corners: "All | Corners". */
export function isAllOrCorners(variant: StyleControlVariants): boolean {
  return (
    variant.path.length === 0 &&
    variant.kinds.length === 2 &&
    variant.kinds[0] === "dimension" &&
    variant.kinds[1] === "logicalCorners"
  );
}

/** The four corners' keys, top left first as the element's axes name it. */
function cornersFromTopLeft(
  orientation: SideOrientation | undefined
): readonly string[] {
  const keys = ["startStart", "startEnd", "endEnd", "endStart"];
  if (orientation === undefined) return keys;
  const topLeft = keys.find(
    key => physicalCornerName(key, orientation) === "top left"
  );
  return topLeft === undefined
    ? keys
    : [topLeft, ...keys.filter(key => key !== topLeft)];
}

/**
 * A radius's "All | Corners", working as the border width's toggle does:
 * switching keeps the value, and four equal corners read as All.
 *
 * - All to Corners: one radius set here becomes the same radius on each
 *   corner, in one edit, so the four corner fields show it.
 * - Corners to All: corners that differ all take the top left one's value,
 *   in one edit; equal ones are shown as their one value.
 * - Four equal corners open as All, the one value read from the corners and
 *   written to all four, so a stored shape never changes by being looked at.
 *
 * Nothing stored: the choice is the panel's own (`onChooseForm`), as before.
 * Inert (`undefined`) for any other form choice.
 */
export function useLinkedCorners(
  property: string,
  variant: StyleControlVariants | undefined,
  surroundings: StyleFieldSurroundings
): LinkedCorners | undefined {
  const { editor, nodeId, state, breakpoint, policy, orientation } =
    surroundings;
  const target = React.useContext(StyleTargetContext);
  // Split by the author, for the block, device and state it was split on.
  const at = [targetKey(target), nodeId, state, breakpoint].join(" ");
  const [splitAt, setSplitAt] = React.useState<string | undefined>();
  const split = splitAt === at;
  const setSplit = (on: boolean) => setSplitAt(on ? at : undefined);
  const writes = useFieldTarget({
    editor,
    nodeId,
    address: { state, breakpoint, property, path: [] },
    policy,
  });
  if (variant === undefined || !isAllOrCorners(variant)) return undefined;
  const stored = writes.stored;
  const order = cornersFromTopLeft(orientation);
  // Four corners are a record of corners; a variable is one radius.
  const corners =
    stored !== undefined &&
    typeof stored === "object" &&
    !Array.isArray(stored) &&
    !isTokenRef(stored)
      ? order.map(key => (stored as Record<string, StyleValue>)[key])
      : undefined;
  const agree = corners !== undefined && sidesAgree(corners);
  const readOnly = targetReadOnly(target, editor, nodeId) !== undefined;
  const choose = (arm: number) => {
    if (readOnly) return;
    if (arm === 1) {
      setSplit(true);
      // One radius kept on every corner; with none, the panel's own choice.
      if (stored !== undefined && corners === undefined) {
        writes.commit(Object.fromEntries(order.map(key => [key, stored])));
      } else if (stored === undefined) {
        surroundings.onChooseForm(property, [], 1);
      }
      return;
    }
    setSplit(false);
    if (corners !== undefined && !agree) {
      const value = linkedValueOf(corners);
      if (value !== undefined) {
        writes.commitPaths(order.map(key => ({ path: [key], value })));
      }
    } else if (stored === undefined) {
      surroundings.onChooseForm(property, [], 0);
    }
  };
  if (corners !== undefined && agree && !split) {
    const catalog = getStyleProperty(property);
    const all =
      catalog === undefined
        ? undefined
        : styleControlsFor(catalog).controls.find(
            control => control.path.length === 0
          );
    if (all !== undefined) {
      return {
        active: 0,
        icons: CORNER_FORM_ICONS,
        choose,
        issue: writes.issue,
        allOverCorners: {
          control: all,
          linked: {
            paths: order.map(key => [key]),
            group: [],
            shownFrom: [order[0] ?? "startStart"],
          },
        },
      };
    }
  }
  return {
    active: variant.active,
    icons: CORNER_FORM_ICONS,
    choose,
    issue: writes.issue,
  };
}
