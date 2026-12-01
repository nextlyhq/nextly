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
  DESIGN_ACTION_WORDS,
  EDITOR_WORDS,
  GAP_WORDS,
  HEADER_FOOTER_WORDS,
  IMAGE_FIT_WORDS,
  INDUSTRY_KEYWORDS,
  LINK_WORDS,
  MESSAGE_WORDS,
  ONE_HEADER_WORDS,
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
  changeForThis,
  connectedTo,
  contentThisPageLoads,
  headerAndFooterLabel,
  headerAndFooterNamed,
  letEachPageChange,
  ownHeaderDeleteUnfinished,
  ownHeaderKeptInUse,
  ownHeaderKeptUnchecked,
  ownHeaderMade,
  propertiesCount,
  propertyCount,
  savedACopy,
  turnedIntoComponent,
} from "./index";
import {
  MENU_WORDS,
  menuLinkCount,
  parentIsNowItsFrame,
  parentLockedNotFrame,
  parentOffersNoPosition,
  STYLE_PROPERTY_WORDS,
  styleCannotBeWornHere,
  styleNoLongerOffered,
  styleShownInstead,
} from "./words";

/** The groups of words the glossary sets, by name. */
const GROUPS = {
  ADD_PANEL_WORDS,
  CHOICE_WORDS,
  CONNECT_WORDS,
  GAP_WORDS,
  HEADER_FOOTER_WORDS,
  IMAGE_FIT_WORDS,
  LINK_WORDS,
  MENU_WORDS,
  MESSAGE_WORDS,
  ONE_HEADER_WORDS,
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
};

/** Every text the glossary's words and its phrase builders produce. */
function glossaryTexts(): string[] {
  return [
    ...Object.values(GROUPS).flatMap(group => Object.values(group)),
    BOX_DESCRIPTION,
    changeForThis("Box"),
    connectedTo("Title"),
    contentThisPageLoads(430, 500),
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

  it("calls the width ranges screen sizes, and keeps the device names", () => {
    expect(SCREEN_SIZE_WORDS).toEqual({
      screenSizes: "Screen sizes",
      screenSize: "Screen size",
      edit: "Edit screen sizes",
      add: "Add screen size",
      save: "Save screen sizes",
      needsLargestWidth: "Give this screen size a largest width.",
      desktop: "Desktop",
      tablet: "Tablet",
      mobile: "Mobile",
    });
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
      componentsLine:
        "Linked: change one, and every page that uses it changes.",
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
      toFix: "Connected fields to fix",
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
      cover: "Cover",
      contain: "Contain",
      stretch: "Stretch",
      originalSize: "Original size",
      shrinkIfTooBig: "Shrink if too big",
    });
    expect(LINK_WORDS).toEqual({
      link: "Link",
      linkPlaceholder: "Search pages or paste a link",
      address: "Address",
      tellSearchEngines: "Tell search engines",
    });
    expect(VERB_WORDS).toEqual({
      saveDraft: "Save draft",
      addSavedSection: "Add a saved section",
      browseAll: "Browse all blocks and saved sections →",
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
    });
  });
});
