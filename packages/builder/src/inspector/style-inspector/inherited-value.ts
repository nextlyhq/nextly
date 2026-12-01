/**
 * The value a style control shows while nothing is set here.
 *
 * @module inherited-value
 */
import type {
  BreakpointId,
  NodeStyles,
  StyleState,
  StyleTraceEntry,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { SIZE_WORDS } from "../../glossary/words";
import {
  propertiesWriting,
  type StyleProvenance,
} from "../../styles/style-provenance";

import type { ProvenanceOf } from "./style-field-surroundings";

/**
 * The value reaching a style control from another tier, as it was written
 * there, or `undefined` when nothing does or a value is set here.
 *
 * Carried by context rather than as a prop because every control draws its
 * own empty state, the list, the icon group, the swatch and the font picker
 * among them, and a prop would thread through each for the one line that
 * draws the hint.
 */
export const InheritedValue: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * Where that inherited value comes from, in full, as the source tag's
 * tooltip says it ("Comes from Site text: Heading 2"), or `undefined` when
 * nothing reaches the control. For a control that names the source inside
 * itself too: the colour picker's "Not set" row.
 */
export const InheritedSource: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * The name of the site variable that inherited value reads, for a control
 * that names a value rather than showing it: a colour field says "Primary",
 * grayed, with its swatch painted, where the variable reaches it. `undefined`
 * where the value reads no variable of the site's, or nothing reaches it.
 */
export const InheritedName: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * What an unset control says: the inherited value where one reaches it, so
 * the field shows what the canvas draws, and otherwise the control's own hint.
 * Shown as a placeholder, greyed, so it never reads as set here.
 */
export function useUnsetHint(fallback: string): string {
  return React.useContext(InheritedValue) ?? fallback;
}

/**
 * A shrink at least this large gives way before anything beside it in a
 * Row: shown in words, since the number (a Divider's default is a million)
 * says nothing to an author.
 */
const GIVES_WAY_FIRST = 1000;

/** An inherited value as a field shows it, with the CSS it stands for. */
export interface PlainInherited {
  /** What the field shows, greyed. */
  readonly shown: string;
  /** The declaration, where the words stand in for it. */
  readonly written?: string;
}

/**
 * An inherited value in the words a field shows it in: a shrink that gives
 * way first by name, every other value as written. The number stays in the
 * field's tooltip and its CSS names. `undefined` while nothing is inherited.
 */
export function plainInherited(
  cssProperty: string,
  value: string | undefined
): PlainInherited | undefined {
  if (value === undefined) return undefined;
  const number = Number(value.trim());
  if (cssProperty === "flex-shrink" && number >= GIVES_WAY_FIRST) {
    return {
      shown: SIZE_WORDS.givesWayFirst,
      written: `${cssProperty}: ${value.trim()}`,
    };
  }
  return { shown: value };
}

/** Where a type's own style is edited: its stand-in, at a state and device. */
export interface OwnStyleAddress {
  readonly nodeId: string;
  readonly state: StyleState;
  readonly breakpoint: BreakpointId;
}

/**
 * The provenance of a type's own style, edited over a stand-in of its type.
 *
 * The page's compile lays an own style's values over the type's defaults,
 * in the defaults' own tier, so a value the defaults set in Hover still
 * wins over the style's Normal one in Hover, as on every block of the type.
 * The ranking is the compile's and is not touched here. Only the words
 * are: a declaration of the defaults' tier the style itself writes, at its
 * state and device, is the style's own: "Set here" at the position being
 * edited, and its state or device ("Normal") elsewhere, as a block's own
 * value reads.
 */
export function ownStyleProvenance(
  block: ProvenanceOf,
  styles: NodeStyles | undefined,
  editing: OwnStyleAddress
): ProvenanceOf {
  return leaf => {
    const answer = block(leaf);
    if (answer === undefined) return answer;
    const provenance = asOwnStyle(
      answer.provenance,
      styles,
      editing,
      leaf.descendant
    );
    return provenance === answer.provenance
      ? answer
      : { ...answer, provenance };
  };
}

function asOwnStyle(
  provenance: StyleProvenance,
  styles: NodeStyles | undefined,
  editing: OwnStyleAddress,
  descendant: string | undefined
): StyleProvenance {
  if (!fromOwnStyle(provenance, styles)) return provenance;
  const { entry } = provenance;
  return isHere(entry, editing, descendant)
    ? { kind: "authored", entry }
    : { kind: "inherited", entry, from: { kind: "node", id: editing.nodeId } };
}

/** Whether a value is the type's defaults' and the own style writes it. */
function fromOwnStyle(
  provenance: StyleProvenance,
  styles: NodeStyles | undefined
): provenance is Extract<StyleProvenance, { kind: "inherited" }> {
  if (provenance.kind !== "inherited") return false;
  const { from } = provenance;
  if (from.kind !== "blockType" || from.part !== undefined) return false;
  return writesIt(styles, provenance.entry);
}

/** Whether a declaration sits where the field is edited: state, device, element. */
function isHere(
  entry: StyleTraceEntry,
  editing: OwnStyleAddress,
  descendant: string | undefined
): boolean {
  return (
    entry.state === editing.state &&
    entry.breakpoint === editing.breakpoint &&
    (entry.descendant ?? "").trim() === (descendant ?? "").trim()
  );
}

/** Whether a style sets the declaration's property at its state and device. */
function writesIt(
  styles: NodeStyles | undefined,
  entry: StyleTraceEntry
): boolean {
  const values = (
    styles as
      | Record<string, Record<string, Record<string, unknown>>>
      | undefined
  )?.[entry.state]?.[entry.breakpoint];
  if (values === undefined) return false;
  return propertiesWriting(entry.property, entry.descendant).some(
    property => values[property] !== undefined
  );
}
