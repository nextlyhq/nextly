/**
 * The glossary says each idea's agreed word, and none it has retired.
 *
 * The words pinned here are the ones the editor's places read; a rename is
 * one edit in the glossary and one here. Whether the shown text of the
 * builder, the plugin and the admin keeps to them is the repository's
 * retired-words test (`scripts/retired-words.test.mjs`).
 */
import { describe, expect, it } from "vitest";

import {
  ADD_PANEL_WORDS,
  BOX_DESCRIPTION,
  CHOICE_WORDS,
  CONNECT_WORDS,
  CONTAINER_WIDTH_WORDS,
  DESIGN_ACTION_WORDS,
  EDITOR_WORDS,
  GAP_WORDS,
  HEADER_FOOTER_WORDS,
  IMAGE_FIT_WORDS,
  INDUSTRY_KEYWORDS,
  LINK_WORDS,
  MESSAGE_WORDS,
  ONE_HEADER_WORDS,
  PAGE_LOADS_WORDS,
  PANEL_TOGGLE_WORDS,
  POSITION_WORDS,
  PROPERTY_WORDS,
  RETIRED_WORDS,
  REUSE_FAMILY_WORDS,
  SAVED_SECTION_SIZE_WORDS,
  SCREEN_SIZE_WORDS,
  SIZE_WORDS,
  VARIABLE_WORDS,
  VERB_WORDS,
  WORD_COLOUR_WORDS,
  changeForThis,
  connectedTo,
  connectionNoLongerFits,
  connectToAField,
  contentThisPageLoads,
  describeDevicePreview,
  describeScreenSize,
  pageLoadsParts,
  disconnectKeeping,
  disconnectNamed,
  headerAndFooterLabel,
  headerAndFooterNamed,
  letEachPageChange,
  offerAsTheLink,
  ownHeaderDeleteUnfinished,
  ownHeaderKeptInUse,
  ownHeaderKeptUnchecked,
  ownHeaderMade,
  overTheLoadLimit,
  propertiesCount,
  propertyCount,
  savedACopy,
  screenSizeFrom,
  screenSizeLimits,
  screenSizeUpTo,
  settingConnectedTo,
  turnedIntoComponent,
} from "./index";
import {
  heldInMaxWidth,
  hideOnScreenSize,
  LAYERS_ROW_WORDS,
  MENU_WORDS,
  menuLinkCount,
  marginOverridesGapFrom,
  ownMarginOverridesGap,
  showOnScreenSize,
  parentIsNowItsFrame,
  parentLockedNotFrame,
  parentOffersNoPosition,
  STYLE_PROPERTY_WORDS,
  styleCannotBeWornHere,
  styleNoLongerOffered,
  styleShownInstead,
  WIDTH_WORDS,
} from "./words";

/** The groups of words the glossary sets, by name. */
const GROUPS = {
  ADD_PANEL_WORDS,
  CHOICE_WORDS,
  CONNECT_WORDS,
  CONTAINER_WIDTH_WORDS,
  GAP_WORDS,
  HEADER_FOOTER_WORDS,
  IMAGE_FIT_WORDS,
  LINK_WORDS,
  MENU_WORDS,
  MESSAGE_WORDS,
  ONE_HEADER_WORDS,
  PAGE_LOADS_WORDS,
  PANEL_TOGGLE_WORDS,
  POSITION_WORDS,
  PROPERTY_WORDS,
  REUSE_FAMILY_WORDS,
  SAVED_SECTION_SIZE_WORDS,
  SCREEN_SIZE_WORDS,
  SIZE_WORDS,
  STYLE_PROPERTY_WORDS,
  VARIABLE_WORDS,
  VERB_WORDS,
  WIDTH_WORDS,
};

/** Every text the glossary's words and its phrase builders produce. */
function glossaryTexts(): string[] {
  return [
    ...Object.values(GROUPS).flatMap(group => Object.values(group)),
    BOX_DESCRIPTION,
    changeForThis("Box"),
    heldInMaxWidth("Reading width"),
    connectedTo("Title"),
    connectToAField("Title"),
    disconnectNamed("Title"),
    disconnectKeeping("Title"),
    settingConnectedTo("Title", "Post › Title"),
    connectionNoLongerFits("Heading › Text"),
    offerAsTheLink("https://example.com"),
    contentThisPageLoads(430, 500),
    contentThisPageLoads(12),
    overTheLoadLimit("Its list doesn't load"),
    headerAndFooterNamed("Landing"),
    headerAndFooterLabel("Main", true),
    letEachPageChange("Title"),
    propertyCount("Feature card", 2),
    propertiesCount(1),
    savedACopy("Pricing cards"),
    turnedIntoComponent("Pricing table"),
    parentIsNowItsFrame("Section"),
    parentLockedNotFrame("Section"),
    parentOffersNoPosition("Section"),
    styleNoLongerOffered("Dark"),
    styleCannotBeWornHere("Yellow", "Dark"),
    styleShownInstead("Dark"),
    menuLinkCount(5),
    menuLinkCount(1),
    describeScreenSize("Desktop", screenSizeFrom(1025)),
    describeScreenSize("Tablet", screenSizeUpTo(1024)),
    describeDevicePreview(
      describeScreenSize("Tablet", screenSizeUpTo(1024)),
      820
    ),
    screenSizeLimits(7, 7),
    ownMarginOverridesGap(["Heading"]),
    ownMarginOverridesGap(["Heading", "Image"]),
    ownMarginOverridesGap(["Heading", "Image", "Text", "Button", "Box"]),
  ];
}

describe("the glossary", () => {
  it("names the space between blocks Gap, and the built-in gaps after it", () => {
    expect(GAP_WORDS).toEqual({
      gap: "Gap",
      rowGap: "Row gap",
      columnGap: "Column gap",
      hint: "Space between the blocks inside",
      spreadOut: "Spread out",
      spreadHoldsAcross:
        "Spread is on, so blocks are spread along the row. Choose Packed to place them left, center or right.",
      spreadHoldsDown:
        "Spread is on, so blocks are spread from top to bottom. Choose Packed to place them top, middle or bottom.",
      nothingMovesAcross:
        "Nothing moves: Spread is on. Choose Packed, then pick left, center or right.",
      nothingMovesDown:
        "Nothing moves: Spread is on. Choose Packed, then pick top, middle or bottom.",
      defaultGap: "Default gap",
      gapBetweenColumns: "Gap between columns",
    });
  });

  it("names the gap a block's own margin overrides, with its size where it is known", () => {
    expect(marginOverridesGapFrom("24 px", "Section")).toBe(
      "This block's own margin overrides the 24 px gap from Section."
    );
    expect(marginOverridesGapFrom(undefined, "Section")).toBe(
      "This block's own margin overrides the gap from Section."
    );
  });

  it("names the blocks whose own margin overrides a gap, three and then a count", () => {
    expect(ownMarginOverridesGap(["Heading"])).toBe(
      "Heading has its own margin, which overrides this gap."
    );
    expect(ownMarginOverridesGap(["Heading", "Image"])).toBe(
      "Heading and Image have their own margins, which override this gap."
    );
    expect(
      ownMarginOverridesGap(["Heading", "Image", "Text", "Button", "Box"])
    ).toBe(
      "Heading, Image, Text and 2 more have their own margins, which override this gap."
    );
  });

  it("calls the width ranges screen sizes, and keeps the device names", () => {
    expect(SCREEN_SIZE_WORDS).toEqual({
      screenSizes: "Screen sizes",
      screenSize: "Screen size",
      intro: "The widths at which your styles can change.",
      edit: "Edit screen sizes",
      add: "Add screen size",
      save: "Save screen sizes",
      needsLargestWidth: "Give this screen size a largest width.",
      everyWidth: "every width",
      upTo: "up to",
      previewedAt: "previewed at",
      desktop: "Desktop",
      tablet: "Tablet",
      mobile: "Mobile",
    });
  });

  it("describes each screen size one way: Desktop from its width up, the others up to theirs", () => {
    expect(describeScreenSize("Desktop", screenSizeFrom(1025))).toBe(
      "Desktop · 1025px and wider"
    );
    expect(describeScreenSize("Tablet", screenSizeUpTo(1024))).toBe(
      "Tablet · up to 1024px"
    );
  });

  it("names a device's preview width after its screen size, as a sample inside it", () => {
    expect(
      describeDevicePreview(
        describeScreenSize("Tablet", screenSizeUpTo(1024)),
        820
      )
    ).toBe("Tablet · up to 1024px · previewed at 820px");
  });

  it("says container width where the container's editor would say screen size, and states one limit", () => {
    expect(CONTAINER_WIDTH_WORDS).toEqual({
      containerWidths: "Container widths",
      containerWidth: "Container width",
      add: "Add container width",
      namePlaceholder: "Container width name",
    });
    expect(screenSizeLimits(7, 7)).toBe(
      "A site can have up to 7 screen sizes and 7 container widths."
    );
  });

  it("names Position's choices by their standard names, and Overlap order", () => {
    expect(POSITION_WORDS).toEqual({
      default: "Default",
      relative: "Relative",
      absolute: "Absolute",
      fixed: "Fixed",
      sticky: "Sticky",
      defaultHint: "Sits in the page's flow, where it falls.",
      relativeHint:
        "Stays in the flow; its offsets nudge it, and blocks inside can be pinned to it.",
      absoluteHint: "Placed on top of its parent, out of the flow.",
      fixedHint: "Stays in the same spot on the screen as the page scrolls.",
      stickyHint: "Scrolls with the page, then holds at its offset.",
      overlapOrder: "Overlap order",
      overlapOrderHint: "Higher numbers sit in front.",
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
      pinUnavailable:
        "Pin to works where lines run across the block. Set the offsets below instead.",
      pinWaitsForCanvas: "Pin to is ready once the canvas has drawn the block.",
      middleNeedsSpacing:
        "This block doesn't offer spacing and size, so it can't be pinned to a middle point.",
      sharedPinFollowsText:
        "In a shared style, left and right follow each block's text direction: on a right-to-left page they swap.",
      framedOnlyIfPositioned:
        "The block's parent becomes its frame only if it is positioned.",
    });
    expect(parentIsNowItsFrame("Section")).toBe(
      "Its parent Section is now its frame. Undo puts it back."
    );
    expect(parentOffersNoPosition("Section")).toBe(
      "Its parent Section doesn't offer Position, so it can't be its frame: the block is placed against a box further up."
    );
    expect(parentLockedNotFrame("Section")).toBe(
      "Its parent Section is locked, so it can't be its frame: the block is placed against a box further up."
    );
  });

  it("says properties for a component's per-copy settings, and More details in Page settings", () => {
    expect(PROPERTY_WORDS).toEqual({
      properties: "Properties",
      moreDetails: "More details",
      makeProperty: "Make this a property of the component",
    });
    expect(propertyCount("Feature card", 2)).toBe(
      "Feature card · 2 properties"
    );
    expect(propertyCount("Feature card", 1)).toBe("Feature card · 1 property");
    expect(letEachPageChange("Title")).toBe("Let each page change Title");
  });

  it("says Style for a component's block style property, and what a copy shows when its style is gone", () => {
    expect(letEachPageChange(STYLE_PROPERTY_WORDS.style)).toBe(
      "Let each page change Style"
    );
    expect(STYLE_PROPERTY_WORDS.noVariants).toBe(
      "No variants yet · Add one in the component"
    );
    expect(styleNoLongerOffered("Dark")).toBe(
      "This style no longer exists for this block, so it shows the component’s style, Dark."
    );
    // The line under the row; the sentence above is its detail.
    expect(styleShownInstead("Dark")).toBe(
      "Shows the component’s style, Dark."
    );
  });

  it("says whether a reusable thing is linked or a copy, in one word and one line", () => {
    expect(REUSE_FAMILY_WORDS).toEqual({
      linked: "Linked",
      copy: "Copy",
      copies: "Copies",
      linkedTip: "Linked: change it once, and every page that uses it changes.",
      copyTip:
        "Copy: added to a page as a copy. Changing it changes only that page.",
      linkedLine: "Edit it once and every page updates.",
      copyLine: "Added as a copy. Change it freely; nothing else changes.",
      componentsLine: "Change one, every page follows.",
      linkedGroup: "Change it once, and every page that uses it changes.",
      copiesGroup:
        "Added to a page as a copy. Change it there freely; nothing else changes. Starter pages work the same way.",
      turnIntoComponentLine:
        "Linked: this page and every page you add it to show the same component.",
      reuse: "Reuse",
    });
    expect(savedACopy("Pricing cards")).toBe(
      "Saved a copy as “Pricing cards”. Adding it to a page adds a copy."
    );
    expect(turnedIntoComponent("Pricing table")).toBe(
      "Turned “Pricing table” into a component. It stays linked: edit it once and every page updates."
    );
    expect(propertiesCount(2)).toBe("2 properties");
    expect(propertiesCount(1)).toBe("1 property");
  });

  it("says the rename package's words", () => {
    expect(SAVED_SECTION_SIZE_WORDS).toEqual({
      oneBlock: "One block",
      aFewBlocks: "A few blocks",
      fullWidthBand: "A full-width band",
      fullWidthBandHint: "A band across the page, like a hero.",
      wholePage: "A whole page",
    });
    expect(SIZE_WORDS).toEqual({
      width: "Width",
      insideItsParent: "Inside its parent",
      contentWidth: "Content width",
      givesWayFirst: "Gives way first",
      size: "Size",
    });
    expect(changeForThis("Box")).toBe("Change for this box");
    expect(HEADER_FOOTER_WORDS).toEqual({
      headerAndFooter: "Header & footer",
      headersAndFooters: "Headers & footers",
      siteDefault: "Site default",
      header: "Header",
      footer: "Footer",
    });
    expect(headerAndFooterNamed("Landing")).toBe("Header & footer: Landing");
    expect(headerAndFooterLabel("Main", true)).toBe("Site default");
    expect(headerAndFooterLabel("Landing", false)).toBe(
      "Header & footer: Landing"
    );
    expect(CONNECT_WORDS).toEqual({
      connect: "Connect to a field",
      disconnect: "Disconnect",
      toFix: "Missing fields",
      disconnected: "Disconnected.",
      reconnectOrDisconnect: "Reconnect it, or disconnect it.",
      imageFallbackShown: "Shown when the connected field has no image.",
    });
    expect(connectedTo("Title")).toBe("Connected to Title");
    expect(VARIABLE_WORDS).toEqual({
      import: "Import variables…",
      export: "Export variables (.json)",
      exported: "Variables exported",
    });
    expect(DESIGN_ACTION_WORDS.copyCss).toBe("Copy CSS variables");
    expect(IMAGE_FIT_WORDS).toEqual({
      imageFit: "Image fit",
      mediaFit: "Fit",
      cover: "Cover",
      contain: "Contain",
      stretch: "Stretch",
      originalSize: "Original size",
      shrinkIfTooBig: "Shrink if too big",
    });
    expect(LINK_WORDS).toEqual({
      link: "Link",
      linkPlaceholder: "Search pages or paste a link",
      pasteLink: "Paste a link",
      noPagesPasteLink: "No pages yet. Paste a link.",
      address: "Address",
      tellSearchEngines: "Tell search engines",
      dontFollow: "Don't follow (nofollow)",
      dontFollowHint:
        "Search engines don't count this link toward the page it points to.",
      paidLink: "Paid link (sponsored)",
      paidLinkHint: "For ads and other links you were paid for.",
      postedByVisitors: "Posted by visitors (UGC)",
      postedByVisitorsHint:
        "For links in comments and posts other people wrote.",
      alsoTells: "Also tells search engines",
      imageLink: "Link",
      enterImageLink:
        "Enter an image link: one starting https:// or http://, or a path on this site such as /media/spring.jpg.",
      findImageOrPasteLink: "Find an image, or paste a link",
      useThisLink: "Use this link",
    });
    expect(VERB_WORDS).toEqual({
      saveDraft: "Save draft",
      addSavedSection: "Add a section",
      browseAll: "Browse all blocks and sections →",
    });
    // The link to the page a visitor is on, and the link to the part of the
    // site that page is in, each a style group of the Menu block, named so
    // the two read apart.
    expect(MENU_WORDS).toMatchObject({
      currentPage: "Current page",
      currentSection: "Current section",
    });
    expect(BOX_DESCRIPTION).toBe("An empty box that holds other blocks.");
    expect(CHOICE_WORDS).toEqual({
      staysPutWhileScrolling: "Stays put while scrolling",
      noneHidden: "None (hidden)",
      cutOff: "Cut off",
      linkStyle: "Link style",
      notOffered: "Not offered",
    });
    expect(ADD_PANEL_WORDS).toEqual({
      textAndLists: "Text & lists",
      collections: "Collections",
      collectionTemplates: "Collection templates",
    });
    expect(PANEL_TOGGLE_WORDS).toEqual({
      rightPanel: "Right panel",
      showCssNames: "Show CSS names",
    });
    expect(contentThisPageLoads(430, 500)).toBe(
      "Content this page loads: 430 of 500"
    );
  });

  it("says connected fields, links and the content a page loads in whole phrases", () => {
    expect(connectToAField("Title")).toBe("Connect Title to a field");
    expect(disconnectNamed("Title")).toBe("Disconnect Title");
    expect(disconnectKeeping("Title")).toBe("Disconnect, keep the title");
    expect(settingConnectedTo("Title", "Post › Title")).toBe(
      "Title: connected to Post › Title"
    );
    expect(connectionNoLongerFits("Heading › Text")).toBe(
      "Connected field no longer fits: Heading › Text"
    );
    expect(offerAsTheLink("https://example.com")).toBe(
      "Use “https://example.com” as the link"
    );
    expect(PAGE_LOADS_WORDS).toEqual({
      name: "Content this page loads",
      counting: "Content this page loads: counting…",
      countFailed: "Content this page loads: couldn’t count",
      overLimit: "This page loads more content than the site allows",
    });
    expect(contentThisPageLoads("1,200", "1,500")).toBe(
      "Content this page loads: 1,200 of 1,500"
    );
    expect(contentThisPageLoads(12)).toBe(
      "Content this page loads: 12 (no limit)"
    );
    // One phrase in two parts, so a place drawing the count alone reads it
    // from the same words.
    expect(pageLoadsParts(430, 500)).toEqual({
      prefix: "Content this page loads: ",
      count: "430 of 500",
    });
    expect(pageLoadsParts(12)).toEqual({
      prefix: "Content this page loads: ",
      count: "12 (no limit)",
    });
    expect(overTheLoadLimit("Its list doesn't load")).toBe(
      "Over the limit of content this page loads: Its list doesn't load"
    );
    expect(overTheLoadLimit("Gallery", "Site header · Main")).toBe(
      "Over the limit of content this page loads, in Site header · Main: Gallery"
    );
  });

  it("says a one-header site's words as decided", () => {
    expect(ONE_HEADER_WORDS).toEqual({
      siteHeaderAndFooter: "Site header & footer",
      sameOnEveryPage: "The same on every page",
      noneOnThisPage: "No header or footer on this page",
      differentHeader: "Use a different header on this page",
      startsAsCopy: "Starts as a copy of the site header",
      notSavedYet: "Not saved yet",
    });
    expect(ownHeaderMade("Pricing")).toBe(
      "Pricing now has its own header, a copy of the site header."
    );
    expect(ownHeaderKeptInUse("Pricing")).toBe(
      "The Pricing header stays in Components because another page uses it now."
    );
    expect(ownHeaderKeptUnchecked("Pricing")).toBe(
      "The Pricing header stays in Components because its other uses couldn't be checked."
    );
    expect(ownHeaderDeleteUnfinished("Pricing")).toBe(
      "The Pricing header's delete stopped part-way. Delete it from Components to finish."
    );
  });

  it("uses none of the words it retires", () => {
    const path = "packages/builder/src/glossary/words.ts";
    const used = glossaryTexts().flatMap(text =>
      RETIRED_WORDS.filter(
        rule =>
          (rule.where === undefined ||
            rule.where.some(prefix => path.startsWith(prefix))) &&
          rule.test(text, path)
      ).map(rule => `${rule.id}: ${text}`)
    );
    expect(used).toEqual([]);
  });

  it("finds each renamed thing by its industry word", () => {
    expect(
      Object.fromEntries(
        Object.entries(INDUSTRY_KEYWORDS).map(([word, { keywords }]) => [
          word,
          keywords,
        ])
      )
    ).toEqual({
      [EDITOR_WORDS.sharedStyles]: ["class"],
      "Screen sizes": ["breakpoint"],
      "Overlap order": ["z-index"],
      "Image fit": ["object-fit"],
      [EDITOR_WORDS.layers]: ["navigator", "structure"],
      "Connect to a field": ["dynamic data", "bind"],
      "Collection templates": ["template"],
      [EDITOR_WORDS.variables]: ["token"],
      [EDITOR_WORDS.add]: ["insert"],
      "Leave this text out of Google's search snippets": [
        "nosnippet",
        "search preview",
      ],
    });
  });
});

describe("the colors selected words can have", () => {
  it("are named, each with its way back to none", () => {
    expect(WORD_COLOUR_WORDS).toEqual({
      textColour: "Text color",
      ownColour: "The text's own color",
      highlight: "Highlight",
      noHighlight: "No highlight",
    });
  });
});

describe("a Layers row's eye and padlock", () => {
  it("say what they do on the live site, and the way back", () => {
    expect(hideOnScreenSize("Mobile")).toBe(
      "Hide on Mobile · visitors on phones won't see it"
    );
    expect(showOnScreenSize("Mobile")).toBe(
      "Show on Mobile · visitors on phones will see it again"
    );
    expect(hideOnScreenSize("Tablet")).toBe(
      "Hide on Tablet · visitors on tablets won't see it"
    );
    expect(hideOnScreenSize("Desktop")).toBe(
      "Hide on Desktop · visitors on computers won't see it"
    );
    // A screen size the site names for itself is its own screens.
    expect(hideOnScreenSize("Wide")).toBe(
      "Hide on Wide · visitors on Wide screens won't see it"
    );
    expect(LAYERS_ROW_WORDS.lock).toBe("Lock · nobody can change or move it");
    expect(LAYERS_ROW_WORDS.unlock).toBe(
      "Unlock · it can be changed and moved again"
    );
    expect(LAYERS_ROW_WORDS.resetName).toBe("Reset name");
  });
});
