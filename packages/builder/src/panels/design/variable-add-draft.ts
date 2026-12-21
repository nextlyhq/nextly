/**
 * A variable as an add form holds it before it is made, and the one change
 * that makes it. The form edits a copy of the site's variables with the new
 * one in it, so its fields are the ones a variable's own editor draws; only
 * "Add" writes, and what it writes is the new variable put into the site's
 * variables as they are by then, so a change made meanwhile is kept.
 *
 * A variable left unnamed is named from its kind and its value ("Radius
 * 12 px"), never "New radius": a name that says nothing would be what every
 * list and picker shows from then on.
 *
 * @module variable-add-draft
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  readFamilyList,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";

import {
  DESIGN_ADD_WORDS as WORDS,
  FLUID_READING_WORDS,
} from "../../glossary/editor-words";
import { fluidReading } from "../../styles/fluid-size";
import { colourHexOf } from "../../styles/style-colour";

import type { AddedVariable } from "./adds-host";
import {
  addVariable,
  fluidRangeOf,
  labelNewVariable,
  setFluidRange,
  variableLabelIssue,
  type NewVariable,
} from "./tokens-studio";
import { inAddedGroup } from "./tokens-studio-order";

/** A variable being made: the site's variables with it in them. */
export interface AddDraft extends AddedVariable {
  readonly what: NewVariable;
  /** The fluid range it was begun under, to tell whether the form set one. */
  readonly range: string;
}

/** Why a draft can't be added, and the field it is about. */
export interface DraftIssue {
  readonly issue: string;
  readonly field: "name" | "value";
}

/**
 * The kinds whose form starts on a value to change rather than an empty
 * field: a colour and a shadow are built from one that shows, and a weight
 * is picked from a list.
 */
const STARTS_WITH_A_VALUE: ReadonlySet<NewVariable> = new Set<NewVariable>([
  "colour",
  "shadow",
  "fontWeight",
]);

/** The form's draft as it opens. */
export function startedDraft(
  tokens: SiteTokenSet | undefined,
  what: NewVariable
): AddDraft {
  const made = addVariable(tokens, what);
  const range = JSON.stringify(fluidRangeOf(made.tokens));
  if (STARTS_WITH_A_VALUE.has(what)) return { ...made, what, range };
  return {
    ...made,
    what,
    range,
    tokens: withValue(made.tokens, made.at, ""),
  };
}

/** The set with one variable's light value replaced, as it is. */
function withValue(
  tokens: SiteTokenSet,
  at: number,
  light: string
): SiteTokenSet {
  return {
    ...tokens,
    tokens: tokens.tokens.map((token, index) =>
      index === at ? { ...token, values: { ...token.values, light } } : token
    ),
  };
}

/** The set with one variable holding what another does, under its own name. */
function holding(
  tokens: SiteTokenSet,
  at: number,
  from: SiteToken | undefined
): SiteTokenSet {
  if (from === undefined) return tokens;
  return {
    ...tokens,
    tokens: tokens.tokens.map((token, index) =>
      index === at ? { ...from, name: token.name } : token
    ),
  };
}

/**
 * The site's variables with the draft made in them: named, valued and filed
 * in its group, as one change, so one undo takes it back; or why it can't
 * be, in words, with the field it is about.
 */
export function addedVariable(
  current: SiteTokenSet | undefined,
  draft: AddDraft,
  name: string,
  group: string | undefined
): AddedVariable | DraftIssue {
  const drafted = draft.tokens.tokens[draft.at];
  if (drafted === undefined || drafted.values.light.trim() === "") {
    return {
      issue: draft.what === "fontFamily" ? WORDS.noFont : WORDS.noValue,
      field: "value",
    };
  }
  const made = addVariable(current, draft.what);
  const { at } = made;
  let next = holding(made.tokens, at, drafted);
  // A type size's line height, added right after it.
  if (made.tokens.tokens.length > at + 1) {
    next = holding(next, at + 1, draft.tokens.tokens[draft.at + 1]);
  }
  // "Change range" in a fluid size's fields: the range is the site's, so it
  // is set, and every fluid size remade, with the size it was set from.
  const range = fluidRangeOf(draft.tokens);
  if (JSON.stringify(range) !== draft.range) next = setFluidRange(next, range);
  const named = namedVariable(next, at, draft.what, name);
  if ("issue" in named) return named;
  return { tokens: inAddedGroup(named.tokens, at, group), at };
}

/**
 * A variable just made under the name typed for it, or, with none typed, one
 * made from its kind and value; its code name is made from either.
 */
export function namedVariable(
  tokens: SiteTokenSet,
  at: number,
  what: NewVariable,
  name: string
): { readonly tokens: SiteTokenSet } | DraftIssue {
  if (name.trim() !== "") {
    const issue = variableLabelIssue(tokens, at, name);
    if (issue !== undefined) return { issue, field: "name" };
    return { tokens: labelNewVariable(tokens, at, name) };
  }
  const token = tokens.tokens[at];
  if (token === undefined) return { tokens };
  const value = plainText(valueWords(token));
  const kind = KIND_WORDS[what];
  const label = freeLabel(tokens, at, kind === "" ? value : `${kind} ${value}`);
  return { tokens: labelNewVariable(tokens, at, label, value) };
}

/** What each kind is called before its value, in an unnamed one's name. */
const KIND_WORDS: Readonly<Record<NewVariable, string>> = {
  colour: "Color",
  "type size": "Type size",
  spacing: "Spacing",
  radius: "Radius",
  width: "Width",
  shadow: "Shadow",
  dimension: "Size",
  // A font goes by its family's name alone.
  fontFamily: "",
  fontWeight: "Font weight",
  number: "Number",
  duration: "Duration",
  custom: "Custom value",
};

/** One line, with no character a label refuses. */
function plainText(text: string): string {
  return text.replaceAll(/[\s\p{Cc}]+/gu, " ").trim();
}

/**
 * The name, cut to what a label holds, and with the first free number after
 * it ("Radius 12 px 2") where another variable is shown under it already.
 */
function freeLabel(tokens: SiteTokenSet, at: number, wanted: string): string {
  const numbered = (n: number): string => {
    const tail = n === 1 ? "" : ` ${String(n)}`;
    return `${wanted.slice(0, MAX_TOKEN_LABEL_LENGTH - tail.length).trimEnd()}${tail}`;
  };
  // Each other variable takes one name at most, so one of these is free.
  for (let n = 1; n <= tokens.tokens.length; n += 1) {
    if (variableLabelIssue(tokens, at, numbered(n)) === undefined) {
      return numbered(n);
    }
  }
  return numbered(tokens.tokens.length + 1);
}

/** A number and its unit, as CSS writes a length or a duration. */
const MEASURE = /^([+-]?(?:\d+\.?\d*|\.\d+))([a-z]+)$/i;

/** A value as a name says it: "12 px", "16 → 20 px", "#1D2B6B", "Inter". */
function valueWords(token: SiteToken): string {
  const value = token.values.light.trim();
  switch (token.kind) {
    case "color":
      return colourHexOf(value, undefined)?.toUpperCase() ?? value;
    case "fontFamily":
      return familyWords(value);
    case "shadow":
      return shadowWords(value);
    default:
      return fluidWords(token) ?? measureWords(value);
  }
}

/** "12px" as "12 px"; anything else as it is written. */
function measureWords(value: string): string {
  const [, number, unit] = MEASURE.exec(value) ?? [];
  return number === undefined || unit === undefined
    ? value
    : `${number} ${unit}`;
}

/** A fluid size by its two sizes, or nothing for a size that isn't one. */
function fluidWords(token: SiteToken): string | undefined {
  const { fluid } = token;
  if (fluid === undefined) return fluidReading(token.values.light)?.short;
  return fluid.small === fluid.large
    ? `${String(fluid.small)} px`
    : FLUID_READING_WORDS.short(String(fluid.small), String(fluid.large));
}

/** A font by its first family's own name. */
function familyWords(value: string): string {
  const reading = readFamilyList(value);
  if (reading.kind !== "families") return value;
  return reading.parts[0]?.part.name ?? value;
}

/** A shadow by its first layer's lengths: "0 4 12 px". */
function shadowWords(value: string): string {
  // Without its colours, whose numbers and commas are not the layer's.
  const [layer = ""] = value.replaceAll(/[\w-]+\([^()]*\)/g, "").split(",");
  const lengths = layer
    .trim()
    .split(/\s+/)
    .filter(word => /^[+-]?[\d.]/.test(word));
  if (lengths.length === 0) return value;
  const inPx = lengths.every(word => /^[+-]?[\d.]+(?:px)?$/i.test(word));
  return inPx
    ? `${lengths.map(word => word.replace(/px$/i, "")).join(" ")} px`
    : lengths.join(" ");
}
