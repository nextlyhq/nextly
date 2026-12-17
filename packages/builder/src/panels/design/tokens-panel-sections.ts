/**
 * The sections a Design list is drawn in: the Colours group as its named
 * groups, each holding its own colours, and Spacing as the site's spacing
 * then the Spacing steps; every other group whole. What the panel draws
 * from, kept apart from the panel's components.
 *
 * @module tokens-panel-sections
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";

import { DESIGN_ORDER_WORDS } from "../../glossary/editor-words";

import { colourGroups } from "./colour-groups";
import { colourGroupFoldKey } from "./colours-tab-foot";
import {
  SPACING_STEPS_GROUP,
  isSpacingStep,
  type VariableEntry,
  type VariableGroup,
} from "./tokens-studio";

/** What the Spacing steps keep their fold under. */
export const SPACING_STEPS_FOLD = "spacing-steps";

/** One section of the list: a group, or one named group of colours. */
export interface ListSection {
  readonly key: string;
  readonly group: VariableGroup;
  readonly heading: string;
  readonly entries: readonly VariableEntry[];
  readonly named?: { readonly name: string };
  /** A list of a group drawn apart from the rest of it: Spacing steps. */
  readonly part?: ListPart;
}

/**
 * One of a group's lists drawn apart: what its fold is kept under, the
 * display group its add row puts a new variable in, and what it says empty.
 */
export interface ListPart {
  readonly foldKey: string;
  readonly addTo: string;
  readonly empty: string;
  /**
   * What its add row is named for, beside the words it draws ("Add spacing
   * to Spacing steps"), so it is told apart from the group's own.
   */
  readonly into: string;
}

/**
 * The sections a group is listed in: the Colours group as its named groups,
 * in the site's order, each holding its own colours; any other group whole.
 * A search lists only the named groups it matches in.
 */
export function sectionsOf(
  group: {
    readonly group: VariableGroup;
    readonly heading: string;
    readonly entries: readonly VariableEntry[];
  },
  tokens: SiteTokenSet,
  searching: boolean,
  /** Groups made with "+ New group" that hold no colour yet. */
  pending: readonly string[] = [],
  /** The built-in colours the site hides: a group of only these is left out. */
  hidden: ReadonlySet<string> = new Set()
): ListSection[] {
  const whole: ListSection = { ...group, key: group.group };
  if (group.group === "spacing") {
    return spacingSections(group, tokens, searching);
  }
  if (group.group !== "colours") return [whole];
  if (group.entries.length === 0) {
    // With no colour yet, a group just made with "New group" is still drawn,
    // so it can be named; otherwise the empty line.
    if (searching || pending.length === 0) return [whole];
    return pending.map(name => ({
      key: colourGroupFoldKey(name),
      group: group.group,
      heading: name,
      entries: [],
      named: { name },
    }));
  }
  const byIdentity = new Map(
    group.entries.map(entry => [entry.row.identity, entry])
  );
  const named = colourGroups(tokens)
    .map(colourGroup => ({
      name: colourGroup.name,
      identities: colourGroup.identities,
      entries: colourGroup.identities.flatMap(identity => {
        const entry = byIdentity.get(identity);
        return entry === undefined ? [] : [entry];
      }),
    }))
    .filter(colourGroup => !searching || colourGroup.entries.length > 0)
    .filter(
      colourGroup =>
        colourGroup.identities.length === 0 ||
        !colourGroup.identities.every(identity => hidden.has(identity))
    )
    .concat(
      searching
        ? []
        : pending.map(name => ({ name, identities: [], entries: [] }))
    );
  return named.map(colourGroup => ({
    key: colourGroupFoldKey(colourGroup.name),
    group: group.group,
    heading: colourGroup.name,
    entries: colourGroup.entries,
    named: { name: colourGroup.name },
  }));
}

/**
 * Spacing as two lists: the site's spacing, flat as it always was, then the
 * Spacing steps, the values whose display group says so. The steps show
 * while empty too, so the first can be added there; a search lists only the
 * ones it matches in.
 */
function spacingSections(
  group: {
    readonly group: VariableGroup;
    readonly heading: string;
    readonly entries: readonly VariableEntry[];
  },
  tokens: SiteTokenSet,
  searching: boolean
): ListSection[] {
  const step = (entry: VariableEntry) => isSpacingStep(tokens, entry);
  const sections: ListSection[] = [
    {
      ...group,
      key: group.group,
      entries: group.entries.filter(e => !step(e)),
    },
    {
      key: SPACING_STEPS_FOLD,
      group: group.group,
      heading: DESIGN_ORDER_WORDS.spacingSteps,
      entries: group.entries.filter(step),
      part: {
        foldKey: SPACING_STEPS_FOLD,
        addTo: SPACING_STEPS_GROUP,
        empty: DESIGN_ORDER_WORDS.noSpacingSteps,
        into: DESIGN_ORDER_WORDS.spacingSteps,
      },
    },
  ];
  return sections.filter(section => !searching || section.entries.length > 0);
}
