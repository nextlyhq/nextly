/**
 * Each held control's kind, asked of the server's own classifier
 * (`pageEditKinds`): the change the control writes is exactly the kind the
 * control is held for, so the editor holds a control where a save would be
 * refused, and nowhere else. A style section's rule reads the classifier
 * too: a value of one's own is layout for spacing and words for colour, and
 * a named value is words whatever the property.
 */
import {
  pageEditKinds,
  type BlockDocument,
  type BlockNode,
  type PageEditDefinitions,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { HELD_KINDS } from "./held-kinds";
import { ownValueStyleKind } from "./style-edit-kind";

/** A block with a prop on each tab, declared as blocks declare them. */
const DEFINITIONS: PageEditDefinitions = {
  get: () => ({
    props: {
      body: { type: "text", role: "content" },
      caption: { type: "text" },
      anchorText: { type: "text", group: "advanced" },
    },
  }),
} as PageEditDefinitions;

function page(node: Partial<BlockNode>, settings?: object): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "a", type: "acme/block", version: 1, props: {}, ...node }],
    ...(settings === undefined ? {} : { settings }),
  } as BlockDocument;
}

/** The kinds a change from `before` to `after` makes. */
function kinds(before: BlockDocument, after: BlockDocument): PageEditKind[] {
  return [...pageEditKinds(after, [before], { definitions: DEFINITIONS })];
}

const BLANK = page({});

describe("what each held control's change is, as the server reads it", () => {
  it("a Content tab prop, marked words or not", () => {
    expect(kinds(BLANK, page({ props: { body: "Hi" } }))).toEqual([
      HELD_KINDS.contentProps,
    ]);
    expect(kinds(BLANK, page({ props: { caption: "Hi" } }))).toEqual([
      HELD_KINDS.contentProps,
    ]);
  });

  it("a prop the block puts on its Advanced tab", () => {
    expect(kinds(BLANK, page({ props: { anchorText: "Hi" } }))).toEqual([
      HELD_KINDS.advancedProps,
    ]);
  });

  it("whether search engines may quote the block", () => {
    expect(kinds(BLANK, page({ nosnippet: true }))).toEqual([
      HELD_KINDS.neverQuote,
    ]);
  });

  it("the block's HTML id, its own classes and its attributes", () => {
    for (const html of [
      { cssId: "hero" },
      { cssClasses: "wide" },
      { attributes: { "data-x": "1" } },
    ]) {
      expect(kinds(BLANK, page(html as Partial<BlockNode>))).toEqual([
        HELD_KINDS.html,
      ]);
    }
  });

  it("the devices the block is hidden on", () => {
    expect(
      kinds(BLANK, page({ visibility: { devices: { mobile: true } } }))
    ).toEqual([HELD_KINDS.hideOn]);
  });

  it("the page's search settings", () => {
    expect(kinds(BLANK, page({}, { seo: { metaTitle: "Hi" } }))).toEqual([
      HELD_KINDS.searchSettings,
    ]);
  });
});

describe("a style section's rule", () => {
  it("reads a value of one's own as layout for spacing and words for colour", () => {
    expect(ownValueStyleKind("padding")).toBe("layout");
    expect(ownValueStyleKind("gap")).toBe("layout");
    expect(ownValueStyleKind("color")).toBe("content");
  });

  it("reads a named value as words, for spacing too", () => {
    const named = page({
      styles: { default: { base: { gap: { $token: "space-4" } } } },
    } as Partial<BlockNode>);
    expect(kinds(BLANK, named)).toEqual(["content"]);
  });
});
