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
import { EDITOR_WORDS } from "./editor-words";

/**
 * How a variable's usage reads where the count is a floor: while the site's
 * pages are still being counted, or for good where some pages no count can
 * cover (a blocks field the usage index cannot address, or a page too large
 * to read whole). "Still checking" only while counting goes on.
 */
export const USAGE_COUNT_WORDS = {
  // Said of a count under way with nothing found so far: never "0", which
  // reads as unused.
  stillChecking: "Still checking",
  stillCheckingOthers: "Still checking the other pages.",
  someCannotBeCounted: "Some pages can't be counted.",
  noUseFound: "No use found in the pages that can be counted",
  // The Colours tab's clean-up and its Unused filter, where the pages no
  // count covers could not be read for the colours in time.
  unusedNotListable:
    "Some pages can't be counted, so unused colors can't be listed safely.",
} as const;

/**
 * Which rows the Design panel's Colors and Styles tabs list, by what uses
 * them: the filter above each list.
 */
export const USAGE_FILTER_WORDS = {
  all: "All",
  unused: "Unused",
  page: "Used on this page",
} as const;

/** A choice of the usage filter. */
export type UsageFilter = keyof typeof USAGE_FILTER_WORDS;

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

/** How many blocks the gap's override line names before counting the rest. */
const OVERRIDES_NAMED = 3;

/**
 * Said beside a container's gap where blocks inside it have a margin of their
 * own, which wins over the gap, so the gap does not reach them: "Heading has
 * its own margin, which overrides this gap." Three blocks are named, then the
 * rest are counted.
 */
export function ownMarginOverridesGap(names: readonly string[]): string {
  const named = names.slice(0, OVERRIDES_NAMED);
  const rest = names.length - named.length;
  const listed = rest > 0 ? [...named, `${String(rest)} more`] : named;
  const who =
    listed.length === 1
      ? (listed[0] ?? "")
      : `${listed.slice(0, -1).join(", ")} and ${listed.at(-1) ?? ""}`;
  return names.length === 1
    ? `${who} has its own margin, which overrides this gap.`
    : `${who} have their own margins, which override this gap.`;
}

/** The site's widths in Design › Spacing. */
export const WIDTH_WORDS = {
  // Beside Content width, the width a page's content takes unless a block
  // says otherwise.
  siteDefault: "Site default",
} as const;

/**
 * Under a block's Width while a site width holds it: picked in Width, it is
 * kept in Max width, where it is changed and taken away.
 */
export function heldInMaxWidth(name: string): string {
  return `No wider than ${name}, set in Max width.`;
}

/**
 * Said under a block's Margin where its own margin overrides the gap of the
 * container holding it, the same rule the container's gap names it by
 * ({@link ownMarginOverridesGap}), told from the block's side: "This block's
 * own margin overrides the 24 px gap from Section." Without a size where the
 * gap's is not known.
 */
export function marginOverridesGapFrom(
  gap: string | undefined,
  container: string
): string {
  const named = gap === undefined ? "gap" : `${gap} gap`;
  return `This block's own margin overrides the ${named} from ${container}.`;
}

/** A block's size, set in one place. */
export const SIZE_WORDS = {
  width: "Width",
  insideItsParent: "Inside its parent",
  // A container's width for its content, on a block that is not a Section.
  contentWidth: "Content width",
  // A shrink so large the block gives way before anything beside it in a
  // Row, said in place of the number.
  givesWayFirst: "Gives way first",
  // How big a part is drawn, such as a Button's icon, beside its own Gap.
  size: "Size",
} as const;

/**
 * "Change for this box": a block's own value against its kind's, named by
 * the block's own name in lower case. A Section says "section".
 */
export function changeForThis(blockName: string): string {
  return `Change for this ${blockName.toLowerCase()}`;
}

/**
 * A setting the site's code sets that an admin can change too: the mark
 * beside one changed here, the way back to the code's value, and what a
 * setting the code locks says instead of offering a change.
 */
export const CODE_VALUE_WORDS = {
  changedHere: "Changed here",
  useCodeValue: "Use the code value",
  setByDeveloper: "Set by your developer",
} as const;

/** "Your code says 1024px": the code's value beside the one changed here. */
export function yourCodeSays(value: string): string {
  return `Your code says ${value}`;
}

/** The width ranges a page is designed at. "Breakpoint" is a search word only. */
export const SCREEN_SIZE_WORDS = {
  screenSizes: "Screen sizes",
  screenSize: "Screen size",
  // Under the Screen sizes heading in Settings, in one sentence.
  intro: "The widths at which your styles can change.",
  edit: "Edit screen sizes",
  add: "Add screen size",
  save: "Save screen sizes",
  needsLargestWidth: "Give this screen size a largest width.",
  // Desktop's range on a site with no other screen size.
  everyWidth: "every width",
  // The width field's label, read with its row: "Tablet · up to [1024] px".
  upTo: "up to",
  // A device's width on the canvas, after its screen size: "previewed at 820px".
  previewedAt: "previewed at",
  // The device buttons keep their names.
  desktop: "Desktop",
  tablet: "Tablet",
  mobile: "Mobile",
} as const;

/**
 * The widths a block's own box answers to, apart from the screen's: their
 * editor says "container width" wherever it would say "screen size".
 */
export const CONTAINER_WIDTH_WORDS = {
  containerWidths: "Container widths",
  containerWidth: "Container width",
  add: "Add container width",
  namePlaceholder: "Container width name",
} as const;

/** Desktop's range, from just above the widest other screen size: "1025px and wider". */
export function screenSizeFrom(from: number): string {
  return `${String(from)}px and wider`;
}

/** Every other screen size's range, from its own width down: "up to 1024px". */
export function screenSizeUpTo(width: number): string {
  return `${SCREEN_SIZE_WORDS.upTo} ${String(width)}px`;
}

/**
 * A screen size described the one way every surface says it: "Desktop ·
 * 1025px and wider", "Tablet · up to 1024px".
 */
export function describeScreenSize(label: string, range: string): string {
  return `${label} · ${range}`;
}

/**
 * A device button's name and tooltip: its screen size, then the width the
 * canvas previews it at, a sample inside that range rather than its edge:
 * "Tablet · up to 1024px · previewed at 820px".
 */
export function describeDevicePreview(
  screenSize: string,
  width: number
): string {
  return `${screenSize} · ${SCREEN_SIZE_WORDS.previewedAt} ${String(width)}px`;
}

/**
 * The one limit the screen size editor states, for both lists: "A site can
 * have up to 7 screen sizes and 7 container widths."
 */
export function screenSizeLimits(
  screenSizes: number,
  containerWidths: number
): string {
  return `A site can have up to ${String(screenSizes)} ${SCREEN_SIZE_WORDS.screenSizes.toLowerCase()} and ${String(containerWidths)} ${CONTAINER_WIDTH_WORDS.containerWidths.toLowerCase()}.`;
}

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

/**
 * A component's block style property: a copy wearing another of its block's
 * styles. A component varies a block's look through its block style only.
 */
export const STYLE_PROPERTY_WORDS = {
  // The property's name, as "Let each page change Style" and the copy's
  // panel say it.
  style: "Style",
  // In the component's own view, beside the toggle.
  sameOnEveryPage: "Same on every page",
  eachUseChooses: "Each use chooses",
  turnOnTip:
    "Turn this on to let each use of the component, on any page, choose its own block style.",
  turnOffTip:
    "Each use can choose its block style. Turn off to use the component’s style everywhere.",
  // On a copy's panel, for people who may edit the component.
  noVariants: "No variants yet · Add one in the component",
} as const;

/**
 * What a copy's Style says when the style it names is gone, or isn't one of
 * its block's: it shows the component's own.
 */
export function styleNoLongerOffered(componentStyle: string): string {
  return `This style no longer exists for this block, so it shows the component’s style, ${componentStyle}.`;
}

/**
 * The one line under a copy's Style row when the style it holds isn't
 * worn; why, in `styleNoLongerOffered` or `styleCannotBeWornHere`, is its
 * detail.
 */
export function styleShownInstead(componentStyle: string): string {
  return `Shows the component’s style, ${componentStyle}.`;
}

/**
 * What a copy's Style says when the style it names can't be added: the
 * block already wears as many styles as a block can.
 */
export function styleCannotBeWornHere(
  style: string,
  componentStyle: string
): string {
  return `${style} can’t be added: this block already wears as many styles as it can, so it shows the component’s style, ${componentStyle}.`;
}

/** A block's value read from a content field. */
export const CONNECT_WORDS = {
  connect: "Connect to a field",
  disconnect: "Disconnect",
  // The connections that no longer fit their field, named for what the
  // author sees: the field the block showed is missing.
  toFix: "Missing fields",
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

/**
 * Under Position, on a linked Box, Card or Column whose Position is Default:
 * its link is laid over it, so the page draws it as Relative.
 */
export function drawnRelativeAsLink(block: string): string {
  return `Drawn as Relative, because this ${block} is a link.`;
}

/**
 * Under Position, on a linked Box, Card or Column that a shared style draws
 * as Default: its link's click area reaches past it.
 */
export function sharedStyleDrawsDefault(block: string): string {
  return `A shared style draws this ${block} as Default, so only part of it is clickable.`;
}

/** What the panel says when a locked parent could not be made the frame. */
export function parentLockedNotFrame(name: string): string {
  return `Its parent ${name} is locked, so it can't be its frame: the block is placed against a box further up.`;
}

/** How a picture fills its box. */
export const IMAGE_FIT_WORDS = {
  imageFit: "Image fit",
  // The same control on a block drawing a frame or a video: an Embed may
  // hold a video, a map or a page, which "Image" would misname.
  mediaFit: "Fit",
  cover: "Cover",
  contain: "Contain",
  stretch: "Stretch",
  originalSize: "Original size",
  shrinkIfTooBig: "Shrink if too big",
} as const;

/**
 * The Advanced tab's switch that marks a container `data-nosnippet`, said as
 * what it does: Google leaves the text out of its search snippets, and the
 * page stays in search.
 */
export const SEARCH_SNIPPET_WORDS = {
  leaveOut: "Leave this text out of Google's search snippets",
} as const;

/**
 * The two colours selected words can have, each with the way back to having
 * none: the words then take the color of the text they are in again, with
 * nothing behind them.
 */
export const WORD_COLOUR_WORDS = {
  textColour: "Text color",
  ownColour: "The text's own color",
  highlight: "Highlight",
  noHighlight: "No highlight",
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
  addSavedSection: "Add a section",
  browseAll: "Browse all blocks and sections →",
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

/**
 * A page's own header and footer, each chosen on its own: the rows in Page
 * settings and the offer on a header selected on the canvas.
 */
export const PAGE_PART_WORDS = {
  header: "Header",
  footer: "Footer",
  siteDefault: "Site default",
  none: "None",
  useAnotherHeader: "Use another header on this page",
  useAnotherFooter: "Use another footer on this page",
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
  // The Components panel's one line under its heading; its ⓘ says more.
  componentsLine: "Change one, every page follows.",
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

/**
 * The Components panel's tabs, by the part of the page a component is made
 * for ("Use as"), as the admin's Components list names them; the tab list's
 * own name; and what a tab holding none says.
 */
export const COMPONENT_TAB_WORDS = {
  all: "All",
  headers: "Headers",
  footers: "Footers",
  other: "Other",
  tabsName: "Components by use",
  none: {
    all: "No components yet.",
    headers: "No headers yet.",
    footers: "No footers yet.",
    other: "No other components yet.",
  },
} as const;

/**
 * A component's ⋯ menu in the Components panel. Delete names how many pages
 * use a component it can't delete, and opens where it is used instead:
 * a component is deleted only while nothing uses it.
 */
export const COMPONENT_MENU_WORDS = {
  edit: "Edit",
  rename: "Rename",
  duplicate: "Duplicate",
  whereUsed: "Where it's used",
  /** Where it's used, for a component every page was counted for and none uses. */
  notUsed: "Not used",
  delete: "Delete",
  /** The ⋯ button's name, for one component. */
  more: (name: string) => `More actions for ${name}`,
} as const;

/** "2 pages", "1 page", "at least 500 pages". */
export function pagesWords(count: number, complete: boolean): string {
  return `${complete ? "" : "at least "}${count} ${count === 1 ? "page" : "pages"}`;
}

/**
 * The Add panel's line under a search that matches components, which Add no
 * longer lists: how many match, and the link that opens Components on that
 * search. "1 component matches", "2 components match".
 */
export const ADD_COMPONENTS_LINE_WORDS: { readonly open: string } = {
  open: `Open ${EDITOR_WORDS.components}`,
};

/**
 * The Add panel's place line, while it names a place other than the end of
 * the page: the link that sends the next block to the end of the page, and
 * what it does, for a screen reader.
 */
export const ADD_PLACE_LINE_WORDS = {
  endOfPage: "End of page",
  endOfPageDoes: "Adds the next block at the end of the page.",
} as const;

/** "1 component matches" / "3 components match". */
export function componentsMatch(count: number): string {
  return count === 1 ? "1 component matches" : `${count} components match`;
}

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

/**
 * "Content this page loads: 430 of 500" in its two parts: the words before
 * the count, and the count, "430 of 500" or, on a site with no limit,
 * "12 (no limit)". A place that draws the count alone reads it from here.
 */
export function pageLoadsParts(
  count: number | string,
  limit?: number | string
): { readonly prefix: string; readonly count: string } {
  return {
    prefix: `${PAGE_LOADS_WORDS.name}: `,
    count: limit === undefined ? `${count} (no limit)` : `${count} of ${limit}`,
  };
}

/**
 * "Content this page loads: 430 of 500", or with no limit given,
 * "Content this page loads: 12 (no limit)".
 */
export function contentThisPageLoads(
  count: number | string,
  limit?: number | string
): string {
  const parts = pageLoadsParts(count, limit);
  return `${parts.prefix}${parts.count}`;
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
  // When the host could not say what disconnecting keeps.
  disconnectFailed: "Couldn't disconnect it. Try again.",
  // An anchor name copied or saved that still clashes after renaming.
  anchorClashes:
    "An anchor name here clashes with another. Change it in Advanced and try again.",
  // Typed into Advanced › Anchor, when another block on the page has it.
  anchorTaken:
    "Another block already uses this anchor. Pick another so links jump to the right place.",
  // Turning a selection that already holds the new component into it.
  componentInSelection:
    "This selection already uses the component being made. Remove that component from your selection first.",
  // A stored value this build of the editor draws no field for.
  settingNotEditable: "This setting can't be edited here. You can clear it.",
  // The editor's ⋯ menu: the way to the page's content editor.
  openInContentEditor: "Open in the content editor",
  // Where a template being made falls back to typing the collection: named
  // where an author can see it, the admin's address for its entries.
  typeCollectionAddressName:
    "Couldn't list the collections. Type the collection's name from its admin address, like “posts” in /admin/collections/posts, or reload the page to try again.",
  // A component's slot, where each copy adds its own blocks.
  slotWhereEachPageAdds: "Space where each page adds its own blocks",
  // The mark in the editor's top bar for someone who may look at the page
  // but not change it, and why, by cause.
  viewOnly: "View only",
  viewOnlyForAccess:
    "Your access lets you view this page, but not change it. If you need to change it, ask an admin.",
  viewOnlyRemovedFromCode:
    "This page's collection or Single was removed from the site's code, so it can't be changed.",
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
  // Google's own name for the mark, and the switch's earlier words.
  [SEARCH_SNIPPET_WORDS.leaveOut]: {
    keywords: ["nosnippet", "search preview"],
  },
};

/**
 * A Menu's words in the right panel and Layers. "Collapse at", "Never" and
 * "All screen sizes" are the Menu's own setting and choice labels, read from
 * its block; a screen size is called by the site's own name for it.
 */
export const MENU_WORDS = {
  // "Tablet and smaller": a screen size with every smaller one.
  andSmaller: "and smaller",
  // The phone menu as the canvas shows it, never stored.
  preview: "Preview",
  closed: "Closed",
  open: "Open",
  noLinks: "No links",
  // The style groups for the link to the page a visitor is on, and for the
  // link to the part of the site that page is in (a link the page sits
  // under: /blog while /blog/hello is read). Named for what each marks, so
  // the two read apart; the stored keys and CSS variables keep their names.
  currentPage: "Current page",
  currentSection: "Current section",
} as const;

/** "5 links", "1 link", "No links": how many links a Menu holds. */
export function menuLinkCount(count: number): string {
  if (count === 0) return MENU_WORDS.noLinks;
  return count === 1 ? "1 link" : `${String(count)} links`;
}

/**
 * What a Layers row's eye and padlock say they do, in the words of what
 * happens on the live site: the eye hides a block from the visitors on one
 * screen size, and the padlock keeps everyone from changing or moving it.
 * Each tooltip also says the way back, in the same plain words.
 */
export const LAYERS_ROW_WORDS = {
  lock: "Lock · nobody can change or move it",
  unlock: "Unlock · it can be changed and moved again",
  // The row menu's item that takes a name away, so the row is named by what
  // it holds again.
  resetName: "Reset name",
  // The row's ⋯ button, which opens the menu a right-click opens.
  moreActions: "More actions",
} as const;

/**
 * Who a screen size's visitors are, by the name the device buttons give it.
 * A size a site names for itself reads as its own screens.
 */
function visitorsOn(screenSize: string): string {
  switch (screenSize) {
    case SCREEN_SIZE_WORDS.mobile:
      return "visitors on phones";
    case SCREEN_SIZE_WORDS.tablet:
      return "visitors on tablets";
    case SCREEN_SIZE_WORDS.desktop:
      return "visitors on computers";
    default:
      return `visitors on ${screenSize} screens`;
  }
}

/** "Hide on Mobile · visitors on phones won't see it". */
export function hideOnScreenSize(screenSize: string): string {
  return `Hide on ${screenSize} · ${visitorsOn(screenSize)} won't see it`;
}

/** "Show on Mobile · visitors on phones will see it again". */
export function showOnScreenSize(screenSize: string): string {
  return `Show on ${screenSize} · ${visitorsOn(screenSize)} will see it again`;
}

/**
 * Why a control is held for a person whose role lacks the switch its change
 * needs, one sentence per kind of change the server judges a page write by,
 * each saying what the role can do and who to ask.
 */
export const ROLE_RIGHT_WORDS = {
  content:
    "Your role can't change words and images. Ask your designer to change them.",
  structure:
    "Your role can change words and images. Ask your designer to add or move blocks.",
  layout:
    "Your role can change words and images. Ask your designer to change the layout.",
  customValues:
    "Your role can pick the site's named values. Ask your designer to type a value of your own.",
  code: "Your role can't edit code. Ask your designer to change it.",
} as const;

/** Why the Design panel is read-only for a role that can't change the site's design. */
export const DESIGN_SYSTEM_RIGHT_WORDS =
  "Your role can't change the site's design. Ask your designer to change it.";
