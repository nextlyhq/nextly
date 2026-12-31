/**
 * The value a style control shows while nothing is set here.
 *
 * @module inherited-value
 */
import type {
  BreakpointId,
  StyleState,
  StyleTraceEntry,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { INHERIT_WORDS } from "../../glossary/editor-words";
import { SIZE_WORDS } from "../../glossary/words";
import { readableNumber } from "../../styles/fluid-size";
import type { StyleProvenance } from "../../styles/style-provenance";

import type { RenderedLengthsValue } from "./rendered-lengths";
import type { SourceTagWords } from "./source-tag";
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
 * Where that inherited value comes from in the source tag's words, for a
 * field whose box shows the value in force alone and so draws the tag after
 * it there (a list, a font, a short plain number): `undefined` where nothing
 * reaches the field, or where its row offers a jump to the source instead,
 * which names it.
 */
export const InheritedTag: React.Context<SourceTagWords | undefined> =
  React.createContext<SourceTagWords | undefined>(undefined);

/**
 * The id of the words said under a size field for the value in force, where
 * its box has no room for them ("Same as the text around it · 16 px"), so
 * the field is described by them; `undefined` where none are said.
 */
export const InheritedNoteId: React.Context<string | undefined> =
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
  /**
   * Words said on a line under a size field, whose box stays empty, where
   * they would not fit in it: "Same as the text around it · 16 px".
   */
  readonly note?: string;
}

/**
 * The sizes among them, drawn as a number field whose box has no room for
 * the words: they are said under it instead.
 */
const SAID_UNDER: ReadonlySet<string> = new Set([
  "font-size",
  "letter-spacing",
  "line-height",
  "word-spacing",
]);

/**
 * The text settings a block can take from the text around it, which
 * `inherit` is said for in words.
 */
const FROM_TEXT_AROUND: ReadonlySet<string> = new Set([
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "line-height",
  "word-spacing",
]);

/** A length in px, a fraction included, as the canvas measures one. */
const PX_LENGTH = /^(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)px$/i;

/**
 * An inherited value in the words a field shows it in: a shrink that gives
 * way first by name; a text setting taken from the text around it as "Same
 * as the text around it", with the size the canvas measured where it has
 * ("· 16 px"), said under a size field rather than in it; a length in px as people say it ("48px", not "47.9997px");
 * every other value as written. The declaration stays in the field's
 * tooltip and its CSS names. `undefined` while nothing is inherited.
 */
export function plainInherited(
  cssProperty: string,
  value: string | undefined,
  rendered: RenderedLengthsValue = {}
): PlainInherited | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const written = `${cssProperty}: ${trimmed}`;
  const number = Number(trimmed);
  if (cssProperty === "flex-shrink" && number >= GIVES_WAY_FIRST) {
    return { shown: SIZE_WORDS.givesWayFirst, written };
  }
  if (
    trimmed.toLowerCase() === "inherit" &&
    FROM_TEXT_AROUND.has(cssProperty)
  ) {
    const size = PX_LENGTH.exec(rendered[cssProperty] ?? "")?.[1];
    const words =
      size === undefined
        ? INHERIT_WORDS.sameAsAround
        : INHERIT_WORDS.withSize(readableNumber(Number(size)));
    return SAID_UNDER.has(cssProperty)
      ? { shown: words, note: words, written }
      : { shown: words, written };
  }
  const px = PX_LENGTH.exec(trimmed)?.[1];
  if (px !== undefined && px.includes(".")) {
    return { shown: `${readableNumber(Number(px))}px`, written };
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
  writes: ReadonlySet<string>,
  editing: OwnStyleAddress
): ProvenanceOf {
  return leaf => {
    const answer = block(leaf);
    if (answer === undefined) return answer;
    const provenance = asOwnStyle(
      answer.provenance,
      writes,
      editing,
      leaf.descendant
    );
    return provenance === answer.provenance
      ? answer
      : { ...answer, provenance };
  };
}

/**
 * One declaration as the compile wrote it, by where it applies: its state,
 * device, CSS property and the element inside the block it styles.
 */
export function declarationKey(entry: StyleTraceEntry): string {
  return JSON.stringify([
    entry.state,
    entry.breakpoint,
    entry.property,
    (entry.descendant ?? "").trim(),
  ]);
}

function asOwnStyle(
  provenance: StyleProvenance,
  writes: ReadonlySet<string>,
  editing: OwnStyleAddress,
  descendant: string | undefined
): StyleProvenance {
  if (!fromOwnStyle(provenance, writes)) return provenance;
  const { entry } = provenance;
  return isHere(entry, editing, descendant)
    ? { kind: "authored", entry }
    : { kind: "inherited", entry, from: { kind: "node", id: editing.nodeId } };
}

/** Whether a value is the type's defaults' and the own style writes it. */
function fromOwnStyle(
  provenance: StyleProvenance,
  writes: ReadonlySet<string>
): provenance is Extract<StyleProvenance, { kind: "inherited" }> {
  if (provenance.kind !== "inherited") return false;
  const { from } = provenance;
  if (from.kind !== "blockType" || from.part !== undefined) return false;
  return writes.has(declarationKey(provenance.entry));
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
