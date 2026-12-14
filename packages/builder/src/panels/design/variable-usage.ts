/**
 * How widely a variable is used, and what the Variables tab says about it:
 * the host's reads, the count at the end of each row, the editor's status
 * line, whether Remove may go ahead, and what a shared style using the
 * variable sets with it.
 *
 * Rules here, presentation in {@link variable-usage-view}, so each is tested
 * without a DOM.
 *
 * ## Places
 *
 * A variable is used in documents (pages, components, sections, layouts)
 * whose blocks or settings name it, in shared styles whose own styles name
 * it, and in block types whose default styles name it. The places it is used
 * are the three together. While some pages are
 * still being counted the documents are a floor, and so are the places.
 *
 * @module variable-usage
 */
import {
  isLook,
  isPlainRecord,
  isTokenRef,
  type NamedClass,
} from "@nextlyhq/blocks-engine";

import { USAGE_COUNT_WORDS } from "../../glossary/words";
import { storedContexts } from "../../styles/class-library";
import {
  listedWords,
  type SharedStyleKind,
  type SharedStylesCount,
  type SharedStyleUsesPage,
} from "../../styles/shared-style-library";

/**
 * How widely one variable is used across the site.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export interface VariableReach {
  /** How many documents use it. */
  readonly documents: number;
  /** The same documents, by kind. */
  readonly byKind: Readonly<Record<SharedStyleKind, number>>;
  /** The ids of the shared styles whose own styles name it. */
  readonly sharedStyles: readonly string[];
  /**
   * The block types (`core/button`) whose own default styles name it: each
   * a place, though there is no document to open.
   */
  readonly blockDefaults: readonly string[];
  /**
   * The site's variables whose own values name it through `var()`, by
   * identity: a shadow variable keeps its colour that way. Absent where the
   * host does not say.
   */
  readonly variables?: readonly string[];
  /** The Site text rows using it (`link`, `h2`). Absent where not said. */
  readonly siteText?: readonly string[];
  /** False makes `documents`, and so the places, a floor: "at least". */
  readonly complete: boolean;
  /**
   * Whether a floor may still become whole: false where nothing is counting
   * and some pages no count can cover keep it a floor for good. Absent where
   * the host does not say, read as still counting.
   */
  readonly counting?: boolean;
}

/**
 * One read of how widely some variables are used.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export interface VariablesUsage {
  /** Whether every page has been counted, so counts can be exact. */
  readonly whole: boolean;
  /** Whether counts that are not whole may still become whole. */
  readonly counting?: boolean;
  /** Whether this author may ask for the pages to be counted now. */
  readonly mayCount?: boolean;
  /** Each variable asked about, by identity (`tokenIdentity`). */
  readonly variables: ReadonlyMap<string, VariableReach>;
}

/**
 * How many documents some variables are used in together, each document
 * once however many of them it names: the host's own count, numbers alone.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export interface VariablesTogether {
  /** How many documents use any of the variables. */
  readonly documents: number;
  /** The same documents, by kind. */
  readonly byKind: Readonly<Record<SharedStyleKind, number>>;
  /** False makes `documents`, and so the places, a floor: "at least". */
  readonly complete: boolean;
}

/**
 * Which kind of place a variable is used in: a document's kind, a shared
 * style, or a block type's default style.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export type VariableUseKind =
  | SharedStyleKind
  | "shared-style"
  | "block-default";

/**
 * One place a variable is used.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export interface VariableUse {
  /**
   * A document's id, unique within its collection; a shared style's id; or a
   * block type (`core/button`).
   */
  readonly id: string;
  readonly title: string;
  /** The collection holding the document, the site style's, or empty for a block type. */
  readonly collection: string;
  readonly kind: VariableUseKind;
  /**
   * For a shared style that is a block look, the block type it is bound to:
   * two types' own looks may share an id, so a look is named by the pair.
   */
  readonly blockType?: string;
  /**
   * Where a document opens, when the host can say. A shared style and a
   * block type's default style have none.
   */
  readonly href?: string;
}

/**
 * One page of the places a variable is used: the shared styles first, then
 * the documents this author may open.
 *
 * @experimental Settles with the Variables tab's usage.
 */
export interface VariableUsesPage extends Omit<SharedStyleUsesPage, "items"> {
  readonly items: readonly VariableUse[];
}

/**
 * The host's reads of how widely variables are used, and the way to a shared
 * style that uses one.
 *
 * @experimental Settles with the Variables tab's usage.
 */
/**
 * What the pages no count can cover say of some variables: the ones used
 * there, by identity; or `checked` false where they could not all be read in
 * time, so none can be called unused.
 *
 * @experimental Settles with the Colours tab's clean-up.
 */
export type VariablesUncounted =
  | { readonly checked: true; readonly used: readonly string[] }
  | { readonly checked: false };

export interface VariablesAccess {
  /** How widely each of these variables is used: at most fifty per read. */
  readonly usage: (
    identities: readonly string[],
    signal: AbortSignal
  ) => Promise<VariablesUsage>;
  /**
   * How many documents each group of variables is used in together, each
   * document once, answered in the order asked: at most fifty groups, naming
   * at most fifty variables in all, per read. Optional: without it, or while
   * it fails, a group's documents are its variables' added up.
   */
  readonly usageTogether?: (
    groups: readonly (readonly string[])[],
    signal: AbortSignal
  ) => Promise<readonly VariablesTogether[]>;
  /** One page, from 1, of the places a variable is used. */
  readonly uses: (
    identity: string,
    page: number,
    signal: AbortSignal
  ) => Promise<VariableUsesPage>;
  /**
   * Count the site's pages now, for a bounded time, rather than waiting for
   * the site's background jobs. Optional: without it the tab says the jobs
   * count them.
   */
  readonly count?: () => Promise<SharedStylesCount>;
  /**
   * Which of these variables the pages no count can cover use, read from
   * those pages for a bounded time: on a site whose counts stay floors with
   * nothing counting. Optional: without it, nothing is called unused there.
   *
   * @experimental Settles with the Colours tab's clean-up.
   */
  readonly uncounted?: (
    identities: readonly string[],
    signal: AbortSignal
  ) => Promise<VariablesUncounted>;
  /**
   * Open a shared style in the Design panel's Shared styles tab. Optional:
   * without it a shared style using a variable is named, not opened.
   */
  readonly openSharedStyle?: (classId: string) => void;
  /**
   * Edit a block look in the inspector: a look is a shared style bound to
   * one block type, which the Shared styles tab does not list. Optional:
   * without it a look using a variable is named, not opened.
   */
  readonly openLook?: (look: {
    readonly id: string;
    readonly blockType: string;
  }) => void;
}

/**
 * One reach for the variables a row stands for, or a removal takes away
 * together: a type size and its line height. Each variable's places are
 * counted, so a block naming both counts once for each; shared styles and
 * block types are named by id, so each counts once. A floor when any part
 * is; nothing until every part is read.
 */
export function combinedReach(
  reaches: readonly (VariableReach | undefined)[]
): VariableReach | undefined {
  const read = reaches.filter(
    (reach): reach is VariableReach => reach !== undefined
  );
  if (read.length === 0 || read.length !== reaches.length) return undefined;
  const [only] = read;
  if (read.length === 1) return only;
  const sum = (count: (reach: VariableReach) => number): number =>
    read.reduce((total, reach) => total + count(reach), 0);
  return {
    documents: sum(reach => reach.documents),
    byKind: {
      pages: sum(reach => reach.byKind.pages),
      components: sum(reach => reach.byKind.components),
      patterns: sum(reach => reach.byKind.patterns),
      layouts: sum(reach => reach.byKind.layouts),
    },
    sharedStyles: [...new Set(read.flatMap(reach => reach.sharedStyles))],
    blockDefaults: [...new Set(read.flatMap(reach => reach.blockDefaults))],
    complete: read.every(reach => reach.complete),
    ...countingOfFloors(read),
  };
}

/**
 * Whether the floors among some reaches may still grow: still counting where
 * any of them is, for good only where every one says so; unsaid where one
 * does not say and none is counting.
 */
function countingOfFloors(
  reaches: readonly VariableReach[]
): Pick<VariableReach, "counting"> {
  const floors = reaches.filter(reach => !reach.complete);
  if (floors.length === 0) return {};
  if (floors.some(reach => reach.counting === true)) return { counting: true };
  return floors.every(reach => reach.counting === false)
    ? { counting: false }
    : {};
}

/**
 * One reach for variables counted together: {@link combinedReach}, with the
 * documents the host counted for them together, each once, in place of
 * their sum. The sum where the host gave no count of its own.
 */
export function reachTogether(
  reaches: readonly (VariableReach | undefined)[],
  together: VariablesTogether | undefined
): VariableReach | undefined {
  const combined = combinedReach(reaches);
  if (combined === undefined || together === undefined) return combined;
  return {
    ...combined,
    documents: together.documents,
    byKind: together.byKind,
    complete: together.complete,
  };
}

/**
 * How many places use a variable: its documents, its shared styles, and the
 * block types whose default styles name it.
 */
function variablePlaces(reach: VariableReach): number {
  return (
    reach.documents + reach.sharedStyles.length + reach.blockDefaults.length
  );
}

/** "1 place", "14 places". */
function placesWords(count: number): string {
  return `${String(count)} ${count === 1 ? "place" : "places"}`;
}

/**
 * Whether a reach is a floor for good: not whole, and nothing counting that
 * could make it whole.
 */
export function countedForGood(reach: VariableReach | undefined): boolean {
  return reach !== undefined && !reach.complete && reach.counting === false;
}

/** What a floor adds: why the number is a minimum. */
function floorWords(reach: VariableReach): string {
  return countedForGood(reach)
    ? USAGE_COUNT_WORDS.someCannotBeCounted
    : USAGE_COUNT_WORDS.someNotCountedYet;
}

/** What a floor of no places says: nothing found, or not counted yet. */
function noPlacesWords(reach: VariableReach): string {
  return countedForGood(reach)
    ? USAGE_COUNT_WORDS.noUseFound
    : USAGE_COUNT_WORDS.notCountedYet;
}

/**
 * How widely a variable is used, in the words its row's tooltip says and
 * its name says to a screen reader: "Used in 14 places", "Not used", or,
 * while some pages are not counted, "Not counted yet" or a floor ("Used in
 * at least 2 places").
 */
export function variableCountWords(reach: VariableReach): string {
  const places = variablePlaces(reach);
  if (!reach.complete) {
    return places === 0
      ? noPlacesWords(reach)
      : `Used in at least ${placesWords(places)}. ${floorWords(reach)}`;
  }
  return places === 0 ? "Not used" : `Used in ${placesWords(places)}`;
}

/** What an unused variable's row and editor say. */
const NOT_USED = "Not used anywhere";

/**
 * What Remove does for a variable the site added: go ahead behind the
 * confirm (`free`), or refuse while a use is known (`in-use`). `unread` while
 * nothing has been read, when Remove confirms as well. A zero not counted
 * across every page is `free` too: the save counts the pages before it
 * decides, and refuses a use it finds, so the editor never refuses one for
 * want of a count.
 */
export type VariableRemoval = "free" | "in-use" | "unread";

export function variableRemoval(
  reach: VariableReach | undefined
): VariableRemoval {
  if (reach === undefined) return "unread";
  return variablePlaces(reach) > 0 ? "in-use" : "free";
}

/**
 * Whether a variable is used, for the usage filter: "counting" until the
 * site's documents are all counted, since an absence proves nothing before.
 *
 * Used means something the site stores names it: a document, a shared or
 * block style, a Site text row, or another variable through `var()`. A block type's own
 * built-in look does not count: a built-in colour only a core block uses is
 * one the site never chose.
 */
export type UsageState = "used" | "unused" | "counting";

export function usageState(reach: VariableReach | undefined): UsageState {
  if (reach === undefined) return "counting";
  const named =
    (reach.variables?.length ?? 0) > 0 || (reach.siteText?.length ?? 0) > 0;
  if (named || reach.documents > 0 || reach.sharedStyles.length > 0) {
    return "used";
  }
  // A count that says nothing of the variables or rows naming it, as an
  // older host's does, has not shown it unused.
  const said = reach.variables !== undefined && reach.siteText !== undefined;
  return reach.complete && said ? "unused" : "counting";
}

/** The editor's line beside Remove: how widely the variable is used. */
export function variableStatus(reach: VariableReach | undefined): string {
  if (reach === undefined) return "";
  const places = variablePlaces(reach);
  if (places > 0) {
    return `Used in ${reach.complete ? "" : "at least "}${placesWords(places)}`;
  }
  // Not "counting": nothing may be counting, and the row says the same.
  return reach.complete ? NOT_USED : noPlacesWords(reach);
}

/** "It's used in 14 places, and they would lose this colour:". */
export function variableLossSentence(
  reach: VariableReach,
  loss: string
): string {
  const floor = reach.complete ? "" : "at least ";
  return `It's used in ${floor}${placesWords(variablePlaces(reach))}, and they would lose this ${loss}:`;
}

/**
 * What a shared style sets with a variable, in the author's words, by the
 * style property that names it. A property not listed is said as "uses it".
 */
const PROPERTY_WORDS: Readonly<Record<string, string>> = {
  color: "text color",
  linkColor: "link color",
  linkColorHover: "hovered link color",
  backgroundColor: "background color",
  background: "background",
  backgroundGradient: "background gradient",
  border: "border",
  borderRadius: "corner radius",
  boxShadow: "shadow",
  textShadow: "text shadow",
  padding: "padding",
  margin: "margin",
  gap: "gap",
  rowGap: "row gap",
  columnGap: "column gap",
  width: "width",
  height: "height",
  minWidth: "minimum width",
  minHeight: "minimum height",
  maxWidth: "maximum width",
  maxHeight: "maximum height",
  fontFamily: "font",
  fontSize: "text size",
  fontWeight: "font weight",
  lineHeight: "line height",
  letterSpacing: "letter spacing",
  wordSpacing: "word spacing",
  transition: "transition",
};

/** Whether a style value names this variable, inside a structured value too. */
function namesVariable(value: unknown, identity: string): boolean {
  if (isTokenRef(value)) return value.$token === identity;
  if (!isPlainRecord(value)) return false;
  return Object.values(value).some(inner => namesVariable(inner, identity));
}

/**
 * The style properties of a shared style that name a variable, under any
 * state or breakpoint, each once, in the order first met.
 */
function propertiesNaming(style: NamedClass, identity: string): string[] {
  const found = new Set<string>();
  for (const { values } of storedContexts(style.styles)) {
    for (const [property, value] of Object.entries(values)) {
      if (namesVariable(value, identity)) found.add(property);
    }
  }
  return [...found];
}

/** The block type a class is a look of, or nothing for a shared style. */
function lookTypeOf(entry: NamedClass): string | undefined {
  return isLook(entry) && typeof entry.blockType === "string"
    ? entry.blockType
    : undefined;
}

/**
 * What a shared style does with a variable, said in a list of places:
 * "sets text colour", "sets padding and margin", or "uses it" when the style
 * is not in hand or names it only in properties without plainer words.
 */
export function sharedStyleSets(
  classes: readonly NamedClass[] | undefined,
  classId: string,
  identity: string,
  /** A look's block type: two types' own looks may share an id. */
  blockType?: string
): string {
  const style = classes?.find(
    entry => entry.id === classId && lookTypeOf(entry) === blockType
  );
  if (style === undefined) return "uses it";
  const words = [
    ...new Set(
      // Read as own entries: a property key is stored data, and
      // `__proto__` must not read the table's prototype.
      propertiesNaming(style, identity).flatMap(property =>
        Object.hasOwn(PROPERTY_WORDS, property)
          ? [PROPERTY_WORDS[property] ?? ""]
          : []
      )
    ),
  ];
  return words.length === 0 ? "uses it" : `sets ${listedWords(words)}`;
}
