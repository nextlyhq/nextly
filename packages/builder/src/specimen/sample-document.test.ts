import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  sampleDocument,
  sampleInputs,
  sampleNodeId,
  standInBlock,
  type SampleRender,
} from "./sample-document";

/*
 * What a sample draws: one block of the style's type per state, started
 * from the type's own example, compiled from the canvas's inputs with the
 * style's working values in place of its stored ones.
 */

beforeAll(() => {
  registerBlocks(
    [
      {
        name: "acme/button",
        version: 1,
        description: "A button.",
        example: { props: { label: "Get started" } },
        defaultProps: { label: "", kind: "button" },
        props: {},
        render: () => null,
      },
      {
        name: "acme/box",
        version: 1,
        description: "A box taking any block.",
        example: { props: {} },
        slots: { children: {} },
        props: {},
        render: () => null,
      },
      {
        name: "acme/row",
        version: 1,
        description: "A row taking only columns, starting with two.",
        example: { props: {} },
        slots: {
          children: {
            allow: ["acme/column"],
            defaultBlock: [{ type: "acme/column", props: { span: 6 } }],
          },
        },
        props: {},
        render: () => null,
      },
      {
        name: "acme/strip",
        version: 1,
        description: "A strip taking only columns, starting with none.",
        example: { props: {} },
        slots: { children: { allow: ["acme/column"] } },
        props: {},
        render: () => null,
      },
      {
        name: "acme/column",
        version: 1,
        description: "A column taking any block.",
        example: { props: {} },
        slots: { children: {} },
        props: {},
        render: () => null,
      },
      {
        name: "acme/nest",
        version: 1,
        description: "A box that starts with another of itself.",
        example: { props: {} },
        slots: { children: { defaultBlock: [{ type: "acme/nest" }] } },
        props: {},
        render: () => null,
      },
      {
        name: "acme/card",
        version: 3,
        description: "A card whose props are on their third version.",
        example: { props: { title: "A card" } },
        migrate: { 1: (p: object) => p, 2: (p: object) => p },
        props: {},
        render: () => null,
      },
    ] as never,
    { source: "sample-document-test" }
  );
});
afterAll(clearBlocks);

const SITE = { viewport: [], container: [] };

const styles = (opacity: number): NodeStyles =>
  ({ base: { [BASE_BREAKPOINT]: { opacity } } }) as NodeStyles;

const own: NamedClass = {
  id: "look:acme/button:primary",
  slug: "button-primary",
  label: "Primary",
  orderIndex: 0,
  blockType: "acme/button",
  isDefault: true,
  styles: styles(1),
};
const outline: NamedClass = {
  id: "look:acme/button:outline",
  slug: "button-outline",
  label: "Outline",
  orderIndex: 1,
  blockType: "acme/button",
  starred: true,
  styles: styles(0.5),
};
const card: NamedClass = {
  id: "card",
  slug: "card",
  orderIndex: 2,
  starred: true,
  blockType: "acme/card",
  styles: styles(0.9),
};

/** The canvas's inputs, as a host hands them: one library in two places. */
const canvas: SampleRender = {
  siteStyles: { breakpoints: SITE, classes: [own, outline, card] },
  render: {
    styleContext: {
      breakpoints: SITE,
      namedClasses: [own, outline, card],
    },
  },
};

describe("a style's sample document", () => {
  it("draws one block per state, from the type's example, wearing the style", () => {
    const document = sampleDocument(
      { id: outline.id, blockType: "acme/button", own: false },
      ["base", "hover"]
    );
    expect(document.nodes).toEqual([
      {
        id: sampleNodeId("base"),
        type: "acme/button",
        version: 1,
        props: { label: "Get started", kind: "button" },
        classes: [outline.id],
      },
      {
        id: sampleNodeId("hover"),
        type: "acme/button",
        version: 1,
        props: { label: "Get started", kind: "button" },
        classes: [outline.id],
      },
    ]);
  });

  it("draws an own look's block wearing no style, as a block shows its type's own look", () => {
    const document = sampleDocument(
      { id: own.id, blockType: "acme/button", own: true },
      ["base"]
    );
    expect(document.nodes[0]?.classes).toBeUndefined();
  });

  it("fills a container taking any block with a heading and text, so its style has an area to paint", () => {
    const [box] = sampleDocument(
      { id: "box-look", blockType: "acme/box", own: false },
      ["base"]
    ).nodes;
    expect(box?.slots?.children?.map(child => child.type)).toEqual([
      "core/heading",
      "core/text",
    ]);
  });

  it("fills a container with the blocks its type starts with, and leaves one taking only named blocks empty", () => {
    const [row] = sampleDocument(
      { id: "row-look", blockType: "acme/row", own: false },
      ["base"]
    ).nodes;
    expect(
      row?.slots?.children?.map(child => [child.type, child.props])
    ).toEqual([["acme/column", { span: 6 }]]);
    // The column it starts with is filled too.
    expect(
      row?.slots?.children?.[0]?.slots?.children?.map(child => child.type)
    ).toEqual(["core/heading", "core/text"]);
    const [strip] = sampleDocument(
      { id: "strip-look", blockType: "acme/strip", own: false },
      ["base"]
    ).nodes;
    expect(strip?.slots).toBeUndefined();
    // A block with no children holds nothing.
    const [button] = sampleDocument(
      { id: outline.id, blockType: "acme/button", own: false },
      ["base"]
    ).nodes;
    expect(button?.slots).toBeUndefined();
  });

  it("fills a type that starts with itself a few levels down, and stops", () => {
    let depth = 0;
    let node = sampleDocument(
      { id: "nest-look", blockType: "acme/nest", own: false },
      ["base"]
    ).nodes[0];
    while (node?.slots?.children?.[0] !== undefined) {
      depth += 1;
      node = node.slots.children[0];
    }
    expect(depth).toBe(3);
  });

  it("draws a stand-in at its type's current version, from the type's example", () => {
    expect(standInBlock("acme/card", "stand-in")).toEqual({
      id: "stand-in",
      type: "acme/card",
      version: 3,
      props: { title: "A card" },
    });
  });
});

describe("the inputs a sample compiles from", () => {
  it("are the canvas's, with the working values in place of the stored ones, in both places", () => {
    const working = sampleInputs(canvas, {
      id: outline.id,
      blockType: "acme/button",
      own: false,
      styles: styles(0.25),
    });
    const sheet =
      working.siteStyles === false ? [] : working.siteStyles.classes;
    expect(sheet?.find(entry => entry.id === outline.id)?.styles).toEqual(
      styles(0.25)
    );
    expect(
      working.render?.styleContext?.namedClasses?.find(
        entry => entry.id === outline.id
      )?.styles
    ).toEqual(styles(0.25));
    // Every other input as the canvas has it, and the canvas's own untouched.
    expect(sheet?.find(entry => entry.id === own.id)).toBe(own);
    expect(working.render?.styleContext?.breakpoints).toBe(SITE);
    expect(outline.styles).toEqual(styles(0.5));
  });

  it("for an own look, take the type's star off its other styles, so the block shows the own look", () => {
    const working = sampleInputs(canvas, {
      id: own.id,
      blockType: "acme/button",
      own: true,
      styles: styles(0.75),
    });
    const sheet =
      working.siteStyles === false ? [] : working.siteStyles.classes;
    expect(
      sheet?.find(entry => entry.id === outline.id)?.starred
    ).toBeUndefined();
    expect(sheet?.find(entry => entry.id === own.id)?.styles).toEqual(
      styles(0.75)
    );
    // Another type's star stays.
    expect(sheet?.find(entry => entry.id === card.id)?.starred).toBe(true);
  });
});
