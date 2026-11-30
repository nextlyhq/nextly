/**
 * The editor's words for its settings and the things an author makes, one
 * word per idea, beside the places' own names in `editor-words`.
 *
 * Each group is the word an author reads for one idea wherever it is drawn:
 * the right panel, the Design panel, the Add panel, the Page Builder plugin's
 * screens. A place drawing one of these reads it from here, so a rename is
 * one edit, and the retired-words test keeps the word it replaced from coming
 * back. Stored names, slugs, API keys and CSS names stay as they are; these
 * are only what an author reads.
 *
 * Several words here are not drawn yet: the place that draws the old word
 * switches to the glossary's when it is renamed, and the retired-words
 * test's list of texts still to rename shrinks with it.
 *
 * It imports only the places' names, so the scripts suite loads it with no
 * build.
 *
 * @module glossary/words
 */
import { EDITOR_WORDS } from "../editor-words";

/** The space between a container's blocks, and how they spread. */
export const GAP_WORDS = {
  gap: "Gap",
  rowGap: "Row gap",
  columnGap: "Column gap",
  hint: "Space between the blocks inside",
  // The Spread choice that pushes the blocks apart to fill the row.
  spreadOut: "Spread out",
  // Under Align while Spread is on, which then places the blocks along the
  // line it spreads them on: across a row, or from top to bottom.
  spreadHoldsAcross:
    "Spread is on, so blocks are spread along the row. Choose Packed to place them left, center or right.",
  spreadHoldsDown:
    "Spread is on, so blocks are spread from top to bottom. Choose Packed to place them top, middle or bottom.",
  // After an Align press that changes only the place Spread holds: CSS has
  // one slot there, which Spread fills, so nothing moves and nothing is kept.
  nothingMovesAcross:
    "Nothing moves: Spread is on. Choose Packed, then pick left, center or right.",
  nothingMovesDown:
    "Nothing moves: Spread is on. Choose Packed, then pick top, middle or bottom.",
  // The built-in gap variables. "Space between paragraphs" is not a gap and
  // keeps its name.
  defaultGap: "Default gap",
  gapBetweenColumns: "Gap between columns",
} as const;

/** A block's size, set in one place. */
export const SIZE_WORDS = {
  width: "Width",
  insideItsParent: "Inside its parent",
  // A container's width for its content, on a block that is not a Section.
  contentWidth: "Content width",
} as const;

/**
 * "Change for this box": a block's own value against its kind's, named by
 * the block's own name in lower case. A Section says "section".
 */
export function changeForThis(blockName: string): string {
  return `Change for this ${blockName.toLowerCase()}`;
}

/** The width ranges a page is designed at. "Breakpoint" is a search word only. */
export const SCREEN_SIZE_WORDS = {
  screenSizes: "Screen sizes",
  screenSize: "Screen size",
  edit: "Edit screen sizes",
  add: "Add screen size",
  save: "Save screen sizes",
  needsLargestWidth: "Give this screen size a largest width.",
  // The device buttons keep their names.
  desktop: "Desktop",
  tablet: "Tablet",
  mobile: "Mobile",
} as const;

/**
 * What each copy of a component may change. "Field" means a content field
 * only.
 */
export const PROPERTY_WORDS = {
  properties: "Properties",
  // The Page settings tab of a page's own extra fields.
  moreDetails: "More details",
  // Inside a component: what turns a block's setting into a property.
  makeProperty: "Make this a property of the component",
} as const;

/** "2 properties", or "1 property". */
export function propertiesCount(count: number): string {
  return `${count} ${count === 1 ? "property" : "properties"}`;
}

/** "Feature card · 2 properties". */
export function propertyCount(componentName: string, count: number): string {
  return `${componentName} · ${propertiesCount(count)}`;
}

/** "Let each page change Title". */
export function letEachPageChange(propertyName: string): string {
  return `Let each page change ${propertyName}`;
}

/** A block's value read from a content field. */
export const CONNECT_WORDS = {
  connect: "Connect to a field",
  disconnect: "Disconnect",
  toFix: "Connected fields to fix",
  // The note a disconnect leaves under the field, before what it kept.
  disconnected: "Disconnected.",
  // What a connection that no longer fits asks of the author.
  reconnectOrDisconnect: "Reconnect it, or disconnect it.",
  // An image's fallback, where the connection's own words aren't given.
  imageFallbackShown: "Shown when the connected field has no image.",
} as const;

/** "Connected to Title". */
export function connectedTo(fieldName: string): string {
  return `Connected to ${fieldName}`;
}

/** "Connect Title to a field": the button beside a setting, by its name. */
export function connectToAField(settingName: string): string {
  return `Connect ${settingName} to a field`;
}

/** "Disconnect Title": a connected setting's own Disconnect, by its name. */
export function disconnectNamed(settingName: string): string {
  return `${CONNECT_WORDS.disconnect} ${settingName}`;
}

/** "Disconnect, keep the title": the menu item that keeps the value shown. */
export function disconnectKeeping(settingName: string): string {
  return `${CONNECT_WORDS.disconnect}, keep the ${settingName.toLowerCase()}`;
}

/** "Title: connected to Post › Title": a connected setting, as it is named. */
export function settingConnectedTo(
  settingName: string,
  fieldName: string
): string {
  return `${settingName}: connected to ${fieldName}`;
}

/** "Connected field no longer fits: Heading › Text": a page check's line. */
export function connectionNoLongerFits(where: string): string {
  return `Connected field no longer fits: ${where}`;
}

/**
 * The site's design values, which are "Variables" (`EDITOR_WORDS`). "CSS
 * variables" is said only where the CSS is copied ("Copy CSS variables", in
 * `DESIGN_ACTION_WORDS`).
 */
export const VARIABLE_WORDS = {
  import: "Import variables…",
  export: "Export variables (.json)",
  exported: "Variables exported",
} as const;

/** Position's choices, in their standard names, and the order blocks overlap in. */
export const POSITION_WORDS = {
  default: "Default",
  relative: "Relative",
  absolute: "Absolute",
  fixed: "Fixed",
  sticky: "Sticky",
  // The line under each choice, saying what it does.
  defaultHint: "Sits in the page's flow, where it falls.",
  relativeHint:
    "Stays in the flow; its offsets nudge it, and blocks inside can be pinned to it.",
  absoluteHint: "Placed on top of its parent, out of the flow.",
  fixedHint: "Stays in the same spot on the screen as the page scrolls.",
  stickyHint: "Scrolls with the page, then holds at its offset.",
  overlapOrder: "Overlap order",
  overlapOrderHint: "Higher numbers sit in front.",
  // "Pin to": the nine points of a block's frame, and offsets set another way.
  pinTo: "Pin to",
  topLeft: "Top left",
  topCenter: "Top center",
  topRight: "Top right",
  middleLeft: "Middle left",
  center: "Center",
  middleRight: "Middle right",
  bottomLeft: "Bottom left",
  bottomCenter: "Bottom center",
  bottomRight: "Bottom right",
  custom: "Custom",
  // Where the block's lines run down the page, so it has no plain top and
  // left to pin to.
  pinUnavailable:
    "Pin to works where lines run across the block. Set the offsets below instead.",
  // Before the canvas has measured the block, which way its lines run.
  pinWaitsForCanvas: "Pin to is ready once the canvas has drawn the block.",
  // A middle point writes margins and a size, which some blocks don't offer.
  middleNeedsSpacing:
    "This block doesn't offer spacing and size, so it can't be pinned to a middle point.",
  // A shared style is worn by blocks of either text direction.
  sharedPinFollowsText:
    "In a shared style, left and right follow each block's text direction: on a right-to-left page they swap.",
  // In a block or shared style, which has no parent of its own.
  framedOnlyIfPositioned:
    "The block's parent becomes its frame only if it is positioned.",
} as const;

/** What the panel says when choosing Absolute made a block's parent its frame. */
export function parentIsNowItsFrame(name: string): string {
  return `Its parent ${name} is now its frame. Undo puts it back.`;
}

/** What the panel says when a parent offering no Position can't be the frame. */
export function parentOffersNoPosition(name: string): string {
  return `Its parent ${name} doesn't offer Position, so it can't be its frame: the block is placed against a box further up.`;
}

/** What the panel says when a locked parent could not be made the frame. */
export function parentLockedNotFrame(name: string): string {
  return `Its parent ${name} is locked, so it can't be its frame: the block is placed against a box further up.`;
}

/** How a picture fills its box. */
export const IMAGE_FIT_WORDS = {
  imageFit: "Image fit",
  cover: "Cover",
  contain: "Contain",
  stretch: "Stretch",
  originalSize: "Original size",
  shrinkIfTooBig: "Shrink if too big",
} as const;

/**
 * Where a click goes, against a page's own web address. "URL" is said only in
 * hints.
 */
export const LINK_WORDS = {
  link: "Link",
  linkPlaceholder: "Search pages or paste a link",
  // A link box with no pages to search.
  pasteLink: "Paste a link",
  noPagesPasteLink: "No pages yet. Paste a link.",
  address: "Address",
  tellSearchEngines: "Tell search engines",
  // Each `rel` flag under "Tell search engines", with the code word in
  // brackets for people who know it, and the line under it saying what it
  // tells them.
  dontFollow: "Don't follow (nofollow)",
  dontFollowHint:
    "Search engines don't count this link toward the page it points to.",
  paidLink: "Paid link (sponsored)",
  paidLinkHint: "For ads and other links you were paid for.",
  postedByVisitors: "Posted by visitors (UGC)",
  postedByVisitorsHint: "For links in comments and posts other people wrote.",
  // Stored values the flags above don't name, listed so they can be removed.
  alsoTells: "Also tells search engines",
  // Where an image comes from: the library, or a link to one.
  imageLink: "Link",
  enterImageLink:
    "Enter an image link: one starting https:// or http://, or a path on this site such as /media/spring.jpg.",
  findImageOrPasteLink: "Find an image, or paste a link",
  useThisLink: "Use this link",
} as const;

/** "Use “https://example.com” as the link": the typed link, offered as a row. */
export function offerAsTheLink(href: string): string {
  return `Use “${href}” as the link`;
}

/** One verb per act; adding anything is "Add" (`EDITOR_WORDS`). */
export const VERB_WORDS = {
  saveDraft: "Save draft",
  addSavedSection: "Add a saved section",
  browseAll: "Browse all blocks and saved sections →",
} as const;

/** How much of a page a saved section is. "Section" means the Section block. */
export const SAVED_SECTION_SIZE_WORDS = {
  oneBlock: "One block",
  aFewBlocks: "A few blocks",
  fullWidthBand: "A full-width band",
  fullWidthBandHint: "A band across the page, like a hero.",
  // A stored size no longer offered, shown only on a row that holds it.
  wholePage: "A whole page",
} as const;

/**
 * The header and footer around pages. The site's own is "Site default"
 * wherever it is picked or listed.
 */
export const HEADER_FOOTER_WORDS = {
  headerAndFooter: "Header & footer",
  headersAndFooters: "Headers & footers",
  siteDefault: "Site default",
  // The two pickers of a header & footer's form, and its parts' names.
  header: "Header",
  footer: "Footer",
} as const;

/** "Header & footer: Landing", for any but the site default. */
export function headerAndFooterNamed(name: string): string {
  return `${HEADER_FOOTER_WORDS.headerAndFooter}: ${name}`;
}

/**
 * What a header & footer is called where it is picked or listed: "Site
 * default" for the site's own, whatever its stored name, and "Header &
 * footer: Landing" for any other.
 */
export function headerAndFooterLabel(name: string, isDefault: boolean): string {
  return isDefault
    ? HEADER_FOOTER_WORDS.siteDefault
    : headerAndFooterNamed(name);
}

/**
 * A site with one header & footer, its default, shown as the site's own
 * rather than one of a list: a page's menu offers it, None, and a different
 * header for this page alone; the Pages panel says when a page's choice of
 * one is not saved yet.
 */
export const ONE_HEADER_WORDS = {
  siteHeaderAndFooter: "Site header & footer",
  sameOnEveryPage: "The same on every page",
  noneOnThisPage: "No header or footer on this page",
  differentHeader: "Use a different header on this page",
  startsAsCopy: "Starts as a copy of the site header",
  notSavedYet: "Not saved yet",
} as const;

/** "Pricing now has its own header, a copy of the site header." */
export function ownHeaderMade(page: string): string {
  return `${page} now has its own header, a copy of the site header.`;
}

/**
 * "The Pricing header stays in Components because another page uses it
 * now.": an Undo that took the page's own header & footer back but kept its
 * header, which something else places by then.
 */
export function ownHeaderKeptInUse(page: string): string {
  return `The ${page} header stays in Components because another page uses it now.`;
}

/**
 * "The Pricing header stays in Components because its other uses couldn't be
 * checked.": an Undo that kept the copied header because whether anything
 * else places it could not be read to the end.
 */
export function ownHeaderKeptUnchecked(page: string): string {
  return `The ${page} header stays in Components because its other uses couldn't be checked.`;
}

/**
 * "The Pricing header's delete stopped part-way. Delete it from Components
 * to finish.": an Undo whose delete of the copied header started and could
 * not be carried to its end; the author's own delete resumes from there.
 */
export function ownHeaderDeleteUnfinished(page: string): string {
  return `The ${page} header's delete stopped part-way. Delete it from Components to finish.`;
}

/**
 * Whether a reusable thing is linked or a copy, the two families an author
 * meets it in.
 *
 * Linked: Components, the header & footer and Collection templates, which
 * change everywhere they are used. Copy: Saved sections and Starter pages,
 * copied once and then the page's own. Each mark says its family as an icon
 * and one of these words, with its tip; the lines are what the hover cards,
 * the Components panel, the overview and "Turn into component" say of them.
 */
export const REUSE_FAMILY_WORDS = {
  linked: "Linked",
  copy: "Copy",
  copies: "Copies",
  linkedTip: "Linked: change it once, and every page that uses it changes.",
  copyTip:
    "Copy: added to a page as a copy. Changing it changes only that page.",
  // The hover card's line beside the mark.
  linkedLine: "Edit it once and every page updates.",
  copyLine: "Added as a copy. Change it freely; nothing else changes.",
  // The Components panel's line under its heading, and the list's.
  componentsLine: "Linked: change one, and every page that uses it changes.",
  // The overview's two groups.
  linkedGroup: "Change it once, and every page that uses it changes.",
  copiesGroup:
    "Added to a page as a copy. Change it there freely; nothing else changes. Starter pages work the same way.",
  turnIntoComponentLine:
    "Linked: this page and every page you add it to show the same component.",
  // The admin lists' column of marks.
  reuse: "Reuse",
} as const;

/** The two families a reusable thing is in. */
export type ReuseFamily = "linked" | "copy";

/** "Saved a copy as “Pricing cards”. Adding it to a page adds a copy." */
export function savedACopy(name: string): string {
  return `Saved a copy as “${name}”. Adding it to a page adds a copy.`;
}

/**
 * "Turned “Pricing table” into a component. It stays linked: edit it once
 * and every page updates."
 */
export function turnedIntoComponent(name: string): string {
  return `Turned “${name}” into a component. It stays linked: edit it once and every page updates.`;
}

/**
 * "Style changed to Hero": said when a block style changes from the keyboard,
 * beside an Undo, so a key pressed on a style tile by mistake is seen.
 */
export function styleChangedTo(name: string): string {
  return `Style changed to ${name}`;
}

/** The plain names for choices whose CSS names say nothing to an author. */
export const CHOICE_WORDS = {
  // background-attachment: fixed
  staysPutWhileScrolling: "Stays put while scrolling",
  // display: none
  noneHidden: "None (hidden)",
  // overflow: hidden
  cutOff: "Cut off",
  // A Button style drawn as a link.
  linkStyle: "Link style",
  // A block style tile a block no longer offers.
  notOffered: "Not offered",
} as const;

/** The Add panel's headings that were "Text". */
export const ADD_PANEL_WORDS = {
  textAndLists: "Text & lists",
  collections: "Collections",
  collectionTemplates: "Collection templates",
} as const;

/** The Box block's description. */
export const BOX_DESCRIPTION = "An empty box that holds other blocks.";

/** The top bar's toggles. */
export const PANEL_TOGGLE_WORDS = {
  rightPanel: "Right panel",
  showCssNames: "Show CSS names",
} as const;

/**
 * How much content a page loads against the site's limit: the top bar's
 * meter, its panel and the page checks.
 */
export const PAGE_LOADS_WORDS = {
  name: "Content this page loads",
  counting: "Content this page loads: counting…",
  countFailed: "Content this page loads: couldn’t count",
  overLimit: "This page loads more content than the site allows",
} as const;

/** "Content this page loads: 430 of 500". */
export function contentThisPageLoads(
  count: number | string,
  limit: number | string
): string {
  return `${PAGE_LOADS_WORDS.name}: ${count} of ${limit}`;
}

/** "Content this page loads: 12 (no limit)", on a site with no limit. */
export function contentThisPageLoadsNoLimit(count: number | string): string {
  return `${PAGE_LOADS_WORDS.name}: ${count} (no limit)`;
}

/**
 * "Over the limit of content this page loads: Its list doesn't load", or
 * with the part of the site it is in, "…, in Site header · Main: Gallery".
 */
export function overTheLoadLimit(what: string, where?: string): string {
  const over = "Over the limit of content this page loads";
  return where === undefined
    ? `${over}: ${what}`
    : `${over}, in ${where}: ${what}`;
}

/** Messages in the words above, for the places that said them in code words. */
export const MESSAGE_WORDS = {
  sideUsesVariable: "This side uses a variable. Change it in the Style tab.",
  duplicateAnchor:
    "Two blocks have the same anchor name. Change one in Advanced.",
  connectionChanged: "This connection changed. Try disconnecting again.",
} as const;

/**
 * The industry words that still find a renamed thing in "Find a setting",
 * the Add panel search and the command search, by the glossary word they
 * find.
 */
export const INDUSTRY_KEYWORDS: Readonly<
  Record<string, { readonly keywords: readonly string[] }>
> = {
  [EDITOR_WORDS.sharedStyles]: { keywords: ["class"] },
  [SCREEN_SIZE_WORDS.screenSizes]: { keywords: ["breakpoint"] },
  [POSITION_WORDS.overlapOrder]: { keywords: ["z-index"] },
  [IMAGE_FIT_WORDS.imageFit]: { keywords: ["object-fit"] },
  [EDITOR_WORDS.layers]: { keywords: ["navigator", "structure"] },
  [CONNECT_WORDS.connect]: { keywords: ["dynamic data", "bind"] },
  [ADD_PANEL_WORDS.collectionTemplates]: { keywords: ["template"] },
  [EDITOR_WORDS.variables]: { keywords: ["token"] },
  [EDITOR_WORDS.add]: { keywords: ["insert"] },
};
