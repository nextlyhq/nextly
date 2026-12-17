/**
 * The help each builder panel gives: at most one short line under its title,
 * anything longer behind the ⓘ beside the title, and an empty state that
 * teaches the panel's first use with a button that does the first step.
 *
 * Kept together so the rule can be read, and tested, in one place: a line is
 * one short sentence, an ⓘ holds a few sentences of background and nothing an
 * author must know to finish a task, and an empty state's title is short.
 *
 * @module glossary/panel-help-words
 */
import { CONVERSION_WORDS, EDITOR_WORDS } from "./editor-words";
import { REUSE_FAMILY_WORDS } from "./words";

/** One panel's help: the line under its title, if any, and its ⓘ. */
export interface PanelHelp {
  /** The ⓘ button's name: "About Layers". */
  readonly about: string;
  /** What the ⓘ opens: background an author may skip. */
  readonly info: string;
  /** The one short line under the title, where the panel needs one. */
  readonly line?: string;
}

/** The ⓘ button's name for a panel: "About Layers". */
function aboutOf(panel: string): string {
  return `About ${panel}`;
}

/**
 * A menu item as a path to it names it: "Turn into component", without the
 * "…" that says the item asks something first.
 */
function itemName(label: string): string {
  return label.replace(/…$/, "");
}

/** Each builder panel's line and ⓘ. */
export const PANEL_HELP_WORDS: {
  readonly add: PanelHelp;
  readonly layers: PanelHelp;
  readonly components: PanelHelp & { readonly line: string };
  readonly variants: PanelHelp;
  readonly blockStyles: PanelHelp & { readonly line: string };
  readonly sharedStyles: PanelHelp & { readonly line: string };
  readonly textStyles: PanelHelp;
} = {
  add: {
    about: aboutOf(EDITOR_WORDS.add),
    info: "Click a block to add it where the Adding line says, or drag it to any spot on the page. Sections you made are in the Sections tab.",
  },
  layers: {
    about: aboutOf(EDITOR_WORDS.layers),
    info: "Every block on the page, in order. Drag a row to move its block. The eye hides a block on this screen size; the padlock stops anyone changing or moving it.",
  },
  components: {
    about: aboutOf(EDITOR_WORDS.components),
    line: REUSE_FAMILY_WORDS.componentsLine,
    info: "A component is a group of blocks made once and placed on many pages. A change to it reaches every page that places it.",
  },
  // A component's Variants, in the right panel while the component is edited.
  variants: {
    about: aboutOf("Variants"),
    info: "A variant is a named set of property values, like “Featured” or “Compact”, that each use of the component can choose.",
  },
  // Design › Styles: its two sections.
  blockStyles: {
    about: aboutOf(EDITOR_WORDS.blockStyles),
    line: "Saved styles for each kind of block.",
    info: "★ marks the default, the style a block has until you pick another. Pick one for a block in its Style tab.",
  },
  sharedStyles: {
    about: aboutOf(EDITOR_WORDS.sharedStyles),
    line: "Your own styles for any block.",
    info: "Save a block's styles once, then use them on any block. A change to a shared style reaches every block that uses it.",
  },
  // Design › Text: its text styles.
  textStyles: {
    about: aboutOf(EDITOR_WORDS.textStyles),
    info: "A text style sets a text's font, size and spacing together. Any block with text can use it from its Style tab.",
  },
};

/** One panel's empty state: what is missing, and how to start. */
export interface PanelEmptyWords {
  /** What the panel has none of yet. */
  readonly title: string;
  /** How to make the first one, where it takes more than the button. */
  readonly line?: string;
}

/**
 * The builder's panels' empty states, and the buttons that do the first step.
 * The Page Builder plugin's Pages panel keeps its own, beside it.
 */
export const PANEL_EMPTY_WORDS: {
  readonly layers: PanelEmptyWords;
  readonly components: Required<PanelEmptyWords>;
  readonly sections: Required<PanelEmptyWords>;
  readonly sharedStyles: Required<PanelEmptyWords>;
  readonly textStyles: PanelEmptyWords;
  readonly addABlock: string;
  readonly openLayers: string;
} = {
  layers: { title: "This page has no blocks yet." },
  components: {
    title: `No ${EDITOR_WORDS.components.toLowerCase()} yet.`,
    line: `Select a block, then ⋯ › ${itemName(CONVERSION_WORDS.turnIntoComponent)}.`,
  },
  sections: {
    title: `No ${EDITOR_WORDS.sections.toLowerCase()} yet.`,
    line: `Select blocks, then ⋯ › ${itemName(CONVERSION_WORDS.saveAsSection)}.`,
  },
  sharedStyles: {
    title: `No ${EDITOR_WORDS.sharedStyles.toLowerCase()} yet.`,
    line: `Select a block, then ⋯ › ${itemName(CONVERSION_WORDS.saveAsSharedStyle)}.`,
  },
  // Its "+ Add text style", right under it, is the first step.
  textStyles: { title: `No ${EDITOR_WORDS.textStyles.toLowerCase()} yet.` },
  /** Layers' button: opens Add. */
  addABlock: "Add a block",
  /** Where a first step needs a block chosen first: opens Layers. */
  openLayers: `Open ${EDITOR_WORDS.layers}`,
};

/** What an edited region's Layers says with no blocks: "Site header has no blocks yet." */
export function regionHasNoBlocks(region: string): string {
  return `${region} has no blocks yet.`;
}
