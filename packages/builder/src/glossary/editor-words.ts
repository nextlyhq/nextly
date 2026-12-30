/**
 * The editor's words: what an author calls each place in it, spelled once.
 *
 * Every surface that names one of these places reads it from here — the rail,
 * the inspector's tabs, the Add panel, the Design panel — so a rename is one
 * edit and two surfaces cannot call one place by two names. The words are
 * the author's, not the code's: "Shared styles" rather than classes,
 * "Variables" rather than tokens, "Sections" rather than patterns.
 *
 * The words for what a variable gives the places using it are here too, by
 * kind, for the same reason, in US spelling: "color", and "size" rather than
 * dimension, said one way wherever a variable's loss is.
 *
 * @module editor-words
 */
import type { ContrastLevel, TokenKind } from "@nextlyhq/blocks-engine";

export const EDITOR_WORDS = {
  add: "Add",
  layers: "Layers",
  pages: "Pages",
  components: "Components",
  design: "Design",
  // The Design panel's tabs, by kind.
  colours: "Colors",
  type: "Text",
  spacing: "Spacing",
  styles: "Styles",
  variables: "Variables",
  sharedStyles: "Shared styles",
  blockStyles: "Block styles",
  fonts: "Fonts",
  // The Text tab's section setting every page's text.
  siteText: "Default text",
  // The Text tab's named looks of text, which any block can wear.
  textStyles: "Text styles",
  sections: "Sections",
  content: "Content",
  style: "Style",
  advanced: "Advanced",
  settings: "Settings",
  help: "Help",
  blocks: "Blocks",
  // The page editor's two views of one page: the page itself, on the canvas,
  // and its fields; and the switch between them, by its name.
  page: "Page",
  details: "Details",
  editorView: "View",
  // The page's own line among its fields in Details, and the way back to it.
  pageContent: "Page content and layout",
  editOnPage: "Edit on page",
  // What the right panel shows on a page: the page's own settings or the
  // selected block's; and the choice between them, by its name.
  pageSettings: "Page settings",
  block: "Block",
  panelShows: "Panel shows",
} as const;

/**
 * What each Design tab's search box says while it is empty: the search is
 * one across the tabs, and each says what the tab it sits on lists.
 */
export const DESIGN_SEARCH_WORDS = {
  colours: "Search colors",
  type: "Search text",
  spacing: "Search spacing",
  styles: "Search styles",
} as const;

/** One place the editor names, by its key in {@link EDITOR_WORDS}. */
export type EditorWord = keyof typeof EDITOR_WORDS;

/**
 * The verb for each conversion between a selection, a saved section and a
 * component, spelled once. The bar, its ⋯ menu, the right-click menu and the
 * command palette all name these three with these words, so an author meets
 * one verb for one act wherever they look for it.
 */
export const CONVERSION_WORDS = {
  saveAsSection: "Save as section…",
  turnIntoComponent: "Turn into component…",
  detachFromComponent: "Detach from component",
  // A block's own styles, made a shared style any block can use.
  saveAsSharedStyle: "Save as shared style…",
} as const;

/**
 * The colour picker's words, the same in every picker a block's settings
 * draw: its search, its rows in the order they are listed, and what it says
 * while it has nothing to show. "Use" and the trigger's "Color for" are
 * followed by the colour or the setting they name.
 */
export const COLOUR_PICKER_WORDS = {
  trigger: "Color for",
  search: "Search colors",
  list: "Site colors",
  noMatch: "No colors match this search.",
  reading: "Reading this site’s colors…",
  noColours: "This site has no colors yet.",
  recent: "Recent",
  recentEmpty: "Colors you apply show here.",
  notSet: "Not set",
  none: "None (transparent)",
  use: "Use",
  saveAs: "Save as color",
  saving: "Saving…",
  saveRefused: "This color could not be saved. Try again.",
  custom: "Custom color…",
  unrepresented:
    "This value cannot be shown on the picker. Choosing here replaces it.",
} as const;

/**
 * The top bar's light and dark preview: its name for assistive technology,
 * which stays the same pressed or not, and its tooltip, which says that
 * nothing a visitor sees changes with it.
 */
export const DARK_PREVIEW_WORDS = {
  name: "Preview in dark mode",
  tooltip: "Preview only. Visitors see what their own device is set to.",
} as const;

/**
 * The Type tab's two site-wide fonts: their names, and what each says while
 * it writes nothing.
 */
export const FONT_ROLE_WORDS = {
  body: "Body font",
  heading: "Headings font",
  ownFont: "Your site's own font",
  sameAsBody: "Same as body",
  mixed: "Set per heading",
} as const;

/**
 * The jobs the site's fonts do, as the Fonts screen names them above its
 * table of fonts: what headings and body text are set in, each with
 * "Change". The same setting Design → Type's rows show as "Headings font"
 * and "Body font".
 */
export const FONT_JOB_WORDS = {
  heading: "Headings",
  body: "Body text",
  change: "Change",
  jobs: "What each font is for",
} as const;

/**
 * What a place using a variable would lose with it, by the variable's kind:
 * "they would lose this colour". The author's words for each kind, not the
 * engine's, so a dimension is a size and anything without a plainer word is
 * a value.
 */
export const VARIABLE_LOSS_WORDS: Readonly<
  Record<TokenKind | "lineHeight", string>
> = {
  color: "color",
  dimension: "size",
  fontFamily: "font",
  fontWeight: "font weight",
  number: "value",
  shadow: "shadow",
  duration: "value",
  custom: "value",
  // A type size's line height, removed on its own beside a size the site's
  // code supplies: a dimension, but what the places lose is its line height.
  lineHeight: "line height",
};

/**
 * The Design panel's ⋯ menu of site-wide actions, and the words of what an
 * export reports. Each item says what it makes; "DTCG" is only ever the hint
 * beside the one that writes that format.
 */
export const DESIGN_ACTION_WORDS = {
  more: "More design actions",
  // Import and export are the glossary's VARIABLE_WORDS.
  exportTokensHint: "DTCG 2025.10",
  exportFigma: "Export for Figma",
  copyCss: "Copy CSS variables",
  notExported: "What wasn't exported",
  kept: "Kept for Nextly only",
  leftOut: "Left out",
  withoutData: "Exported without its extra data",
  textStyles: "Text styles",
  alsoInFile: "Also in the file",
  missingFonts: "Fonts this site doesn't have",
  addFromGoogle: "Add from Google Fonts",
  fontAdded: "Added",
  uploadFont: "Upload its font file in Fonts to use it.",
  /** Why a shadow or a text style is not in the Figma files. */
  figmaStyles:
    "Figma keeps these as effect styles and text styles; the variables they use are in the file",
} as const;

/**
 * The Style tab's words for what a block's kind keeps out of view: the button
 * that brings a background image's rows back on a block holding no other
 * blocks, and the heading of a menu's rarer choices.
 */
export const STYLE_FOLD_WORDS = {
  addImage: "+ Image",
  addImageHint: "Add a background image",
  more: "More",
} as const;

/**
 * The block panel's marks for what is set on the block: the filter that
 * keeps only those values, the way back to every setting while it is on, how
 * many a section holds ("Spacing · 2 set"), and where a value set elsewhere
 * comes from ("from Hero style", "from site").
 */
export const SET_HERE_WORDS = {
  /** The filter's name, and the dot beside a value set where it is edited. */
  setHere: "Set here",
  /** Offered while the filter is on: turns it off. */
  showAllSettings: "Show all settings",
  /** While it is on, where the block holds nothing of its own here. */
  nothingSetHere: "Nothing set here yet.",
  /** While it is on, before the devices and states holding values. */
  alsoSetOn: "Also set on",
  /** A section heading's count of the values set in it. */
  sectionCount: (count: number): string => `· ${String(count)} set`,
  /** A value from elsewhere, by where it comes from. */
  from: (source: string): string => `from ${source}`,
} as const;

/**
 * The top of a block's settings: the header's search and the ⓘ that holds the
 * block's one-line description, and on Style the row naming the block style
 * the block wears, whose "Change" opens the block style cards.
 */
export const PANEL_TOP_WORDS = {
  /** The header's search button, named as the field it opens is. */
  findSetting: "Find a setting",
  /** The ⓘ beside the block's name, which holds its description. */
  aboutBlock: "About this block",
  /** The row's label, before the block style's name. */
  appliedStyle: "Applied style",
  /** Opens the block style cards. */
  change: "Change",
  /** Change's name: its word first, then what it changes and the style worn. */
  changeApplied: (style: string): string => `Change applied style: ${style}`,
} as const;

/**
 * Design's previews of text: the Body row's sample, and what a Default text
 * row that writes nothing says beside the size the canvas measures for it
 * ("16 / 1.5 · site's own"), with its tooltip.
 */
export const TEXT_PREVIEW_WORDS = {
  bodySample: "Body text reads like this.",
  siteOwn: "site's own",
  measuredTip:
    "Not set here. Measured on the page; your site's own CSS sets it.",
} as const;

/**
 * The hint beside text that has just landed on a dark container and is too
 * dark to read there, its one button, the block card's warning while it shows,
 * and the toast that says what the button changed, with its Undo.
 */
export const LIGHT_TEXT_WORDS = {
  hint: "The background here is dark, and the new text is dark too.",
  action: "Use light text",
  warning: "Text contrast is too low: dark text on a dark background.",
  done: (container: string) => `Text in ${container} is now light`,
  container: "the block around it",
  undo: "Undo",
} as const;

/**
 * How the panel says linking is done. Under a Text's words: how to link some
 * of them, followed by the Link key as this keyboard spells it, in brackets
 * ("(⌘K)" on Apple, "(Ctrl+K)" elsewhere).
 */
export const LINK_HINT_WORDS = {
  linkWords: "To link words, select them on the page and press Link",
} as const;

/**
 * Putting Design's values and text styles in order: the ⋯ menu's moves, why
 * one is grayed at either end of its list, and Spacing's second group, which
 * holds the spacing steps a site keeps as a scale.
 */
export const DESIGN_ORDER_WORDS = {
  moveUp: "Move up",
  moveDown: "Move down",
  moveToGroup: "Move to group…",
  atTop: "Already at the top",
  atBottom: "Already at the bottom",
  spacingSteps: "Spacing steps",
  noSpacingSteps: "No spacing steps yet.",
} as const;

/**
 * The form every "+ Add …" of the Design panel opens: what it is titled, what
 * its button says, the name it suggests, and what it says while it can't add.
 */
export const DESIGN_ADD_WORDS = {
  name: "Name",
  value: "Value",
  size: "Size",
  lineHeight: "Line height",
  cancel: "Cancel",
  another: "Add another",
  added: (name: string): string => `${name} added`,
  addedTo: (name: string, group: string): string => `${name} added to ${group}`,
  /** A value the form has none of yet. */
  noValue: "Type a value first.",
  /** A field left showing a value that can't be used. */
  markedValue: "Correct the marked value first.",
  noFont: "Choose a font first.",
  chooseFont: "Choose a font",
  groupNeedsName: "Type a name for the group first.",
  groupTaken: (name: string): string =>
    `Another group is already called "${name}".`,
  forms: {
    colour: { title: "New color", add: "Add color", example: "Accent" },
    "type size": {
      title: "New type size",
      add: "Add type size",
      example: "Large",
    },
    spacing: { title: "New spacing", add: "Add spacing", example: "Gutter" },
    radius: { title: "New radius", add: "Add radius", example: "Pill" },
    width: { title: "New width", add: "Add width", example: "Wide" },
    shadow: { title: "New shadow", add: "Add shadow", example: "Soft" },
    dimension: { title: "New size", add: "Add size", example: "Sidebar" },
    number: { title: "New number", add: "Add number", example: "Columns" },
    duration: { title: "New duration", add: "Add duration", example: "Quick" },
    custom: {
      title: "New custom value",
      add: "Add custom value",
      example: "Page grid",
    },
    // A font goes by its own family's name, so its form asks for none.
    fontFamily: { title: "New font", add: "Add font", example: "" },
    fontWeight: {
      title: "New font weight",
      add: "Add font weight",
      example: "Strong",
    },
    group: { title: "New group", add: "Add group", example: "Accent" },
    "text style": {
      title: "New text style",
      add: "Add text style",
      example: "Intro",
    },
  },
  example: (name: string): string => `For example, ${name}`,
} as const;

/** Several colours chosen on the Colors tab, and the bar that acts on them. */
export const COLOUR_SELECTION_WORDS = {
  region: "Selected colors",
  clear: "Clear",
  moveToGroup: "Move to group ▸",
  remove: "Remove…",
  newGroup: "New group…",
  groupName: "Group name",
  move: "Move",
  cancel: "Cancel",
  close: "Close",
  hintMac: "Shift-click for a range · Cmd-click for one more",
  hint: "Shift-click for a range · Ctrl-click for one more",
  selected: (count: number): string => `${String(count)} selected`,
  moveHeading: (count: number): string => `Move ${String(count)} colors to`,
  moveNewHeading: (count: number): string =>
    `Move ${String(count)} colors to a new group`,
  allIn: (group: string): string => `They're all in ${group} already`,
  moved: (count: number, group: string): string =>
    `Moved ${String(count)} ${count === 1 ? "color" : "colors"} to ${group}.`,
  undo: "Undo",
  removeHeading: (count: number): string => `Remove ${String(count)} colors?`,
  // With nothing to remove the button is disabled and says what it does:
  // "Remove colors", never "Remove 0 colors".
  removeGo: (count: number): string =>
    count === 0
      ? "Remove colors"
      : `Remove ${String(count)} ${count === 1 ? "color" : "colors"}`,
  builtInStays: (name: string): string => `${name} is built in, so it stays.`,
  pageStays: (name: string): string =>
    `${name} is used on this page, so it stays.`,
  usedStays: (name: string, used: string): string =>
    `${name} is ${used}, so it stays.`,
  removed: (count: number): string =>
    `Removed ${String(count)} ${count === 1 ? "color" : "colors"}.`,
  removeFailed: "The colors could not be removed. Try again.",
  /** Said after a chosen row's name, as a screen reader reads it. */
  chosenSuffix: ", selected",
} as const;

/**
 * The WCAG detail behind a block's contrast readout, in its tooltip: the
 * readout itself says the Design panel's words and the ratio ("Readable as
 * text · 8.60:1"), and this says which level of the guidelines that meets.
 */
export const CONTRAST_DETAIL_WORDS: Readonly<Record<ContrastLevel, string>> = {
  AAA: "Meets AAA for body text (7:1 and up).",
  AA: "Meets AA for body text (4.5:1 and up), not AAA (7:1).",
  "AA-large":
    "Meets AA for large text only (3:1 and up). Body text needs 4.5:1.",
  fail: "Below AA, even for large text, which needs 3:1.",
};

/**
 * A new colour's contrast badge: the pair it checked, then a short verdict
 * per mode. `large` and `low` are cut short to fit the badge, and their
 * `Rest` is said after them by a screen reader, so both hear the whole words
 * the table uses.
 */
export const CONTRAST_BADGE_WORDS = {
  contrast: "Contrast",
  onBackground: "Text on Page background",
  underText: "Text on this color",
  light: "Light",
  dark: "Dark",
  pass: "AA ✓",
  large: "Large",
  largeRest: " text only",
  low: "Low",
  lowRest: " contrast",
  unmeasured: "Can't be measured",
  close: "Close",
} as const;

/**
 * The note under a colour written as a value rather than through a variable:
 * what it says in its row, and the advice its tooltip adds.
 */
export const DARK_MODE_NOTE_WORDS = {
  note: "Not adapted to dark mode.",
  advice: "Choose a variable to follow light and dark.",
} as const;

/**
 * Under a linked Box, Card or Column's Link, where neither a "Screen reader
 * label" nor a heading inside names the link, so a screen reader would read
 * its address; Page checks list the same block.
 */
export const LINK_NAME_WORDS = {
  addLinkText: "Add link text so screen readers can name this link.",
} as const;

/**
 * Under a linked Box, Card or Column's Link, where a block inside it scrolls
 * and so keeps its clicks; "Show me" selects that block.
 */
export const LINK_SCROLL_WORDS = {
  showMe: "Show me",
} as const;

/** The line naming the block that scrolls inside a linked container. */
export function scrollKeepsClicks(block: string, container: string): string {
  return `${block} scrolls, so a click on it doesn't open this ${container}'s link.`;
}

/**
 * The link toggle of a value set on four sides as one, a border's width:
 * pressed, one value sets all four; not pressed, each side is set on its
 * own, and the row says when they differ.
 */
export const SIDE_LINK_WORDS = {
  sameOnAllSides: "Same on all sides",
  sidesDiffer: "Sides differ",
} as const;

/**
 * Padding and Margin in Style › Spacing: two linked rows, top and bottom
 * then the sides, split into four with "Set each side". Each row picks one
 * of the site's named steps or a custom number.
 */
export const SPACING_ROW_WORDS = {
  topAndBottom: "Top & bottom",
  sides: "Sides",
  top: "Top",
  right: "Right",
  bottom: "Bottom",
  left: "Left",
  setEachSide: "Set each side",
  linkSides: "Link sides",
  none: "None",
  // A Section's own steps, sized by the site's section spacing.
  compact: "Compact",
  normal: "Normal",
  roomy: "Roomy",
  custom: "Custom…",
  // What "Custom…" is for, beside it in the list.
  typeANumber: "type a number",
  // A value written as CSS that no step, variable or number names.
  cssValue: "CSS value",
  // Two sides of one row that hold different values.
  mixed: "Mixed",
  // The dot inside a row's picker, for a value set where it is edited.
  setHere: "Set on this block",
  // The reset beside a row's picker.
  backToDefault: "Back to the site's default",
  // The value in force where nothing else names a source: CSS's own none.
  siteDefault: "site default",
  // A Section's own stored step, in force on another device or state.
  thisBlock: "this block",
} as const;

/** A row holding a number of its own: "Custom · 24 px". */
export function customSpacing(value: string): string {
  return `Custom · ${value}`;
}

/** A row's value in force, greyed, with where it comes from. */
export function spacingInForce(name: string, source: string): string {
  return `${name} · ${source}`;
}

/**
 * Said under the rows for a step that grows with the screen, at the size
 * the canvas shows it now.
 */
export function spacingGrows(
  name: string,
  small: string,
  large: string,
  now: string
): string {
  return `${name} grows with the screen: ${small} px on phones to ${large} px on desktop. Now ${now} px.`;
}

/**
 * How a size is set in Design: "Fixed", one number and its unit, or
 * "Fluid", two sizes the size grows between across the site's fluid range,
 * and the Text tab's box for that range. Not "screen sizes": those are the
 * widths styles change at, a different setting. A fluid value no editor
 * made is named for what it is, never shown as its code.
 */
export const FLUID_WORDS = {
  size: "Size",
  fixed: "Fixed",
  fluid: "Fluid",
  onSmall: "On small screens",
  onLarge: "On large screens",
  custom: "Custom fluid size",
  changeRange: "Change range",
  range: "Fluid text range",
  startsAt: "Starts growing at",
  stopsAt: "Stops growing at",
  aboutPhone: "About a phone",
  aboutLaptop: "About a laptop",
  spacingToo: "Fluid spacing uses the same range.",
  typeTwo: "Type two sizes in px.",
  rangeRefused: "Starts growing at must be the smaller width, both in px.",
} as const;

/**
 * A growing size switched to Fixed, before it applies: the one size it will
 * keep, its large-screen end, said first and applied only when pressed.
 */
export const FIXED_KEEPS_WORDS = {
  note: (size: string): string => `Fixed keeps ${size} on every screen.`,
  keep: (size: string): string => `Keep ${size}`,
  cancel: "Cancel",
} as const;

/** What a fluid size makes: "32px at 360px, growing to 48px at 1280px". */
export function fluidSentence(
  small: number,
  large: number,
  range: { readonly min: number; readonly max: number }
): string {
  return `${String(small)}px at ${String(range.min)}px, growing to ${String(large)}px at ${String(range.max)}px`;
}

/**
 * A fluid value the way people say it, wherever the panel shows one: in
 * brief, "32 → 48 px", and in full in its tooltip, "32 px on small screens,
 * growing to 48 px on large ones" (or shrinking, where it gets smaller).
 */
export const FLUID_READING_WORDS = {
  short: (small: string, large: string): string => `${small} → ${large} px`,
  full: (small: string, large: string, shrinks: boolean): string =>
    `${small} px on small screens, ${shrinks ? "shrinking" : "growing"} to ${large} px on large ones`,
} as const;

/** A fluid value no editor made, by its smallest and largest sizes. */
export function customFluidSizes(smallest: number, largest: number): string {
  return `${String(smallest)}px to ${String(largest)}px`;
}

/**
 * The screen-sizes box's example, from one of the site's fluid type sizes,
 * in parts so its two sizes can stand out: "For example, Heading 1 is 32px
 * on a 360px screen and grows to 48px on a 1280px screen".
 */
export function fluidExampleParts(
  name: string,
  small: number,
  large: number,
  range: { readonly min: number; readonly max: number }
): readonly [string, string, string, string, string] {
  return [
    `For example, ${name} is `,
    `${String(small)}px`,
    ` on a ${String(range.min)}px screen and grows to `,
    `${String(large)}px`,
    ` on a ${String(range.max)}px screen`,
  ];
}

/**
 * The import preview's words for a file's colors: the groups it adds, the
 * question where its colors without a group go, and the panel's message
 * about what an import skipped, which stays until dismissed.
 */
export const IMPORT_COLOR_WORDS = {
  newGroup: "New group",
  withoutGroup: "Colors without a group",
  putInto: "Put colors without a group in:",
  newGroupOption: "New group…",
  groupName: "Group name",
  dismiss: "Dismiss",
} as const;

/** "s" after a count other than one. */
const plural = (n: number): string => (n === 1 ? "" : "s");

/**
 * Paste colors: the box that takes a list of colors, one per line, reads
 * each back with what will happen to it, and adds them in one step.
 */
export const PASTE_COLOR_WORDS = {
  open: "Paste colors…",
  title: "Paste colors",
  onePerLine: "One color per line",
  hint: "A name and a value, or a value alone. Values as hex, rgb() or hsl().",
  putInto: "Put new colors in:",
  isNew: "New",
  unreadable: "Can't read this line",
  cancel: "Cancel",
  undo: "Undo",
  notLoaded: "This site's variables are not loaded, so nothing can be added.",
  updates: (name: string): string => `Updates ${name}`,
  linesRead: (n: number): string => `${String(n)} line${plural(n)} read`,
  nameFor: (value: string): string => `Name for ${value}`,
  // With nothing to add the button is disabled and says what it does:
  // "Add colors", never "Add 0 colors".
  add: (n: number): string =>
    n === 0 ? "Add colors" : `Add ${String(n)} color${plural(n)}`,
  summary: (adds: number, updates: number, skipped: number): string =>
    [
      `${String(adds)} new`,
      `${String(updates)} update${plural(updates)}`,
      ...(skipped === 0 ? [] : [`${String(skipped)} skipped`]),
    ].join(" · "),
  added: (adds: number, updates: number): string =>
    adds === 0
      ? `Updated ${String(updates)} color${plural(updates)}.`
      : `Added ${String(adds)} color${plural(adds)}${
          updates === 0 ? "" : ` and updated ${String(updates)}`
        }.`,
} as const;

/**
 * A style editor's sample: the style drawn on its block in each state, under
 * a header naming the device and the page's mode it is drawn at.
 */
export const STYLE_SAMPLE_WORDS = {
  title: "Sample",
  light: "Light",
  dark: "Dark",
  placeHint: "The device being edited and the page preview",
} as const;

/**
 * A text style's editor in Design: its parts' names, the four cases as
 * their buttons are named on hover and to assistive technology, and what a
 * device with no size of its own says it draws.
 */
export const TEXT_STYLE_EDITOR_WORDS = {
  name: "Name",
  size: "Size",
  lineHeight: "Line height",
  letterSpacing: "Letter spacing",
  weight: "Weight",
  font: "Font",
  case: "Case",
  asTyped: "As typed",
  uppercase: "Uppercase",
  lowercase: "Lowercase",
  capitalize: "Capitalize",
  sample: "Sample",
} as const;

/**
 * A block's Text group and its text style, each reaching the other: the
 * picker's menu item that makes a text style from the block, the tag that
 * opens the one it wears, and the text style editor's list of the blocks
 * wearing it.
 */
export const TEXT_STYLE_FROM_BLOCK_WORDS = {
  create: "Create text style from this block",
  /** What a text style made from a block is first named: "Heading text". */
  nameFor: (block: string): string => `${block} text`,
  noName:
    "Every name for a text style from this block is taken. Rename one first.",
  edit: "Edit",
  /** The tag's name, its word first: "Edit Display in Design › Text". */
  open: (name: string): string => `Edit ${name} in Design › Text`,
  /** Made, but the block could not be changed to wear it. */
  notWorn: (name: string): string =>
    `${name} was saved, but this block could not be changed to use it.`,
  showBlocks: "Show blocks that use it",
  /** The list's name: "Blocks that use Display". */
  listOf: (name: string): string => `Blocks that use ${name}`,
  noBlocks: "No block on this page uses it.",
} as const;

/**
 * What a device's empty size field says it draws: "Same as Desktop (13)",
 * or "Same as Desktop" where that device sets no size either.
 */
export function sameAsDevice(device: string, size: string | undefined): string {
  return size === undefined || size === ""
    ? `Same as ${device}`
    : `Same as ${device} (${size})`;
}

/**
 * A shared style opened in the style editor from Design: what it is, and
 * what its edit reaches, as the bar says it ("Changes every block using
 * Card look, on every page").
 */
export const SHARED_STYLE_EDITOR_WORDS = {
  kind: "A shared style",
  block: "block",
} as const;

/**
 * A shared style row's ⋯ menu in Design. Rename, Lock, Where it's used and
 * Remove open the style's details beside the row, where each is done.
 */
export const SHARED_STYLE_MENU_WORDS = {
  edit: "Edit",
  rename: "Rename",
  lock: "Lock",
  unlock: "Unlock",
  duplicate: "Duplicate",
  whereUsed: "Where it’s used…",
  remove: "Remove…",
} as const;

/**
 * The word a copy of a style is named with: "Card look copy", then "Card
 * look copy 2"; one for block styles, shared styles and text styles alike.
 */
export const STYLE_COPY_WORDS = {
  copy: "copy",
} as const;

/**
 * A Button's "No icon", under its Icon where the style it wears carries
 * one: the switch, and what each side of it does.
 */
export const NO_ICON_WORDS = {
  label: "No icon",
  off: "Shows its style's icon.",
  on: "Its style's icon is hidden on this button.",
} as const;

/**
 * A list's items in the Content tab: what an item with no text shows in its
 * field (the panel's word only, never stored or published; on the canvas the
 * block keeps its own placeholder), and what a screen reader hears once an
 * item is moved, by Move up, Move down or a drag.
 */
export const LIST_ITEM_WORDS = {
  empty: "Empty item",
  movedTo: (position: number): string => `Moved to position ${position}`,
} as const;

/**
 * A block's short text held to its declared limit (a button's words, a form
 * field's label): how many characters are left once it nears the limit, why
 * it is refused past it, and the advice for a button's words too long for
 * one line. In the words the page title fields use for the same count, so
 * the admin counts one way everywhere.
 */
export const TEXT_LIMIT_WORDS = {
  /** The count under a field, once it nears its limit or passes it. */
  left: (left: number): string => {
    const count = Math.abs(left);
    const noun = count === 1 ? "character" : "characters";
    return left >= 0
      ? `${count.toLocaleString("en-US")} ${noun} left`
      : `${count.toLocaleString("en-US")} ${noun} over the limit`;
  },
  /** Why a text over its limit is refused: on the field, and by the save. */
  tooLong: (label: string, max: number): string =>
    `${label} must be ${max.toLocaleString("en-US")} characters or less.`,
  shorterAction:
    "Consider a shorter action label. Put extra details beside the button.",
} as const;

/**
 * Design's font pickers and weight menus: the sections every font picker
 * lists after "Your site's own font" (`FONT_ROLE_WORDS.ownFont`), and what
 * a weight menu says of a weight the chosen font has no file for.
 */
export const FONT_PICK_WORDS = {
  onThisSite: "On this site",
  system: "System",
  search: "Search fonts",
  noMatch: "No fonts match this search.",
  manage: "Manage fonts…",
  notInFont: "Not in this font",
  fakedWeight: "Browsers fake this weight",
} as const;

/** A site-wide font named with the font it is: "Body font (Inter)". */
export function fontRoleNamed(
  role: keyof Pick<typeof FONT_ROLE_WORDS, "body" | "heading">,
  font: string | undefined
): string {
  const name = FONT_ROLE_WORDS[role];
  return font === undefined || font === "" ? name : `${name} (${font})`;
}

/**
 * The starter spacing steps and corner sizes a new site starts with: the
 * empty Radius group's add for a site that has none, the import preview's
 * offer to drop them while they are unchanged and unused, and how a corner
 * large enough to round any block reads.
 */
export const STARTER_VALUE_WORDS = {
  add: "Add the starter spacing and radius",
  removeOnImport: "Remove the starter spacing steps and corners",
  removeOnImportNote:
    "The file brings its own spacing and radius. The starter 2XS … 3XL steps and Small … Round corners are unchanged and unused.",
  startersHeading: "Starter values",
  // Before they are added: what is left out, and the two ways on.
  skipped: "Already on this site, left as they are",
  cancel: "Cancel",
  addCount: (n: number): string => `Add ${String(n)} value${plural(n)}`,
  pill: "pill",
} as const;

/**
 * The import preview's dark values: the Dark row of a colour the file changes
 * while stating no dark value for it, and the offer, unticked until the
 * author ticks it, to drop those dark values with the import.
 */
export const DARK_VALUE_WORDS = {
  kept: "kept (the file has none)",
  heading: "Dark values",
  removeOnImport:
    "Remove this site's dark values from the colors this file changes",
  removeOnImportNote: (names: readonly string[]): string =>
    `The file has no dark values, so ${names.join(", ")} would keep this site's. Without one, dark mode uses the light value.`,
} as const;

/**
 * A text size, line height or other text setting a block takes from the
 * text around it (`inherit`), said in words, with the size it comes to
 * where the canvas has measured it: "Same as the text around it · 16 px".
 */
export const INHERIT_WORDS = {
  sameAsAround: "Same as the text around it",
  withSize: (size: string): string => `Same as the text around it · ${size} px`,
} as const;

/**
 * A size field's unit menu: the heading the less common units sit under,
 * after px, %, Auto and, on a width, Fit content.
 */
export const UNIT_MENU_WORDS = {
  more: "More",
} as const;

/**
 * A size field's saved-values button and its list: the button shows a ◇ and
 * how many saved values fit the field ("◇ 4", the ◇ drawn by its style), and
 * is named for a screen reader by what they are ("Saved spacing: 4"), a
 * name that holds the count it shows; the list ends with the way
 * to where those values are kept ("Manage in Design › Spacing").
 */
export const SAVED_VALUES_WORDS = {
  name: (kind: string, count: number): string =>
    `Saved ${kind}: ${String(count)}`,
  manage: (tab: string): string => `Manage in Design › ${tab}`,
  kinds: {
    spacing: "spacing",
    radius: "corner sizes",
    content: "widths",
    typeSizes: "type sizes",
    lineHeights: "line heights",
    shadows: "shadows",
    colours: "colors",
    fonts: "fonts",
    weights: "weights",
    other: "values",
  },
} as const;

/**
 * What a saved spacing value is for: the choice in Design › Spacing, and the
 * end of a padding, margin or gap list, which offers the values for its kind
 * and then the way to the rest.
 */
export const PURPOSE_WORDS = {
  label: "What it's for",
  uses: { any: "Any", padding: "Padding", margin: "Margin", gap: "Gap" },
  showAll: "Show all spacing values…",
  /** What choosing "Show all spacing values…" does, for a screen reader. */
  showAllHint: "Adds the other spacing values to this list.",
} as const;

/**
 * The style guide: the site's whole kit on the canvas, read-only, from the
 * Design panel's header and its ⋯ menu. Its sections are named as Design's
 * tabs are, and its groups as Design's groups are.
 */
export const STYLE_GUIDE_WORDS = {
  title: "Style guide",
  /** The header button's tooltip. */
  open: "Style guide: the whole kit on the canvas",
  line: "Your whole kit, read-only. Click anything to edit it in Design.",
  sections: "Style guide sections",
  close: "Close",
  closeHint: "Close style guide (Esc)",
  typeSizes: "Type sizes",
  radius: "Radius",
  shadows: "Shadows",
  sharedStyles: "Shared styles",
  /** The ★ style a block of its type has until another is picked. */
  default: "Default",
  /** What a Default text row draws its sample in. */
  bodySample: "Body text reads like this, at the size your page uses.",
  /** Beside the Captions row, whose words are drawn without a picture. */
  captionsNote: "Captions show under pictures",
  /** Said while the canvas's inputs aren't drawn yet. */
  loading: "Reading your kit…",
  empty: "Nothing here yet.",
} as const;

/**
 * What a style edit reaches, said while it lasts (R-60): the state other
 * than Normal being edited and the way back to Normal; a shared style
 * chosen in the target menu, said while it is the target, and the way back
 * to the block; and the Content tab's note on a narrower screen size, whose
 * settings are not kept per size.
 */
export const EDIT_REACH_WORDS = {
  /** The pinned line's words: "Editing Hover". */
  editingState: (state: string): string => `Editing ${state}`,
  backToNormal: "Back to Normal",
  /**
   * A worn shared style's item in the target menu: "Edit Card style", and
   * "Edit Button style" for one already named "Button style".
   */
  editShared: (name: string): string =>
    /\bstyle\s*$/i.test(name) ? `Edit ${name}` : `Edit ${name} style`,
  /** The bar's line while a shared style is the target. */
  editingShared: (name: string): string => `Editing shared style: ${name}`,
  backToBlock: "Back to this block",
  /** The Content tab's note while Tablet or Phone is chosen. */
  contentEverySize: "Content settings apply on every screen size.",
} as const;
