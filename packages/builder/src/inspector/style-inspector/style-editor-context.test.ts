/**
 * What a style edited on its own is judged by: the block type it styles (a
 * block style), or the block types wearing it (a shared style). There is no
 * canvas to read, so whether the block draws a picture comes from the block
 * type's own word for it, its arrangement from its base styles, and it sits
 * in no parent.
 *
 * @module style-editor-context.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inspectStyle, type StyleInspectionOptions } from "./style-inspector";

const SUPPORTS = { layout: true, dimensions: true, position: true };

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/picture",
        version: 1,
        description: "Draws a picture.",
        example: { props: {} },
        supports: SUPPORTS,
        replacedContent: "picture",
        render: () => null,
      },
      {
        name: "acme/box",
        version: 1,
        description: "A box that says nothing about what it draws.",
        example: { props: {} },
        supports: SUPPORTS,
        render: () => null,
      },
      {
        name: "acme/stack",
        version: 1,
        description:
          "In flow by its base styles, and each block may arrange itself.",
        example: { props: {} },
        supports: SUPPORTS,
        baseStyles: { base: { [BASE_BREAKPOINT]: { display: "block" } } },
        render: () => null,
      },
      {
        name: "acme/flow",
        version: 1,
        description: "In flow by its base styles, which no block changes.",
        example: { props: {} },
        supports: { dimensions: true },
        baseStyles: { base: { [BASE_BREAKPOINT]: { display: "block" } } },
        render: () => null,
      },
      {
        name: "acme/row",
        version: 1,
        description: "A row by its base styles, which no block changes.",
        example: { props: {} },
        supports: { dimensions: true },
        baseStyles: { base: { [BASE_BREAKPOINT]: { display: "flex" } } },
        render: () => null,
      },
    ] as never,
    { source: "style-editor-context-test" }
  );
});
afterEach(clearBlocks);

/** A page holding one block of a type, the block a style editor stands in. */
function standIn(type: string): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "s", type, version: 1, props: {} }],
  } as unknown as BlockDocument;
}

/** Whether a property has an effect, read as the panel reads it. */
function appliesTo(
  type: string,
  property: string,
  options: StyleInspectionOptions
): boolean | undefined {
  return inspectStyle(standIn(type), "s", options)
    ?.sections.flatMap(section => section.properties)
    .find(row => row.property === property)?.applies;
}

/** A style edited on its own, holding these values. */
const style = (
  values: Record<string, unknown> = {}
): StyleInspectionOptions => ({
  styles: { base: { [BASE_BREAKPOINT]: values } } as NodeStyles,
});

/** A shared style worn by blocks of these types. */
const worn = (types: readonly string[]): StyleInspectionOptions => ({
  ...style(),
  styledTypes: types,
});

describe("a block style, judged by its block type", () => {
  it("offers a picture's fit and focal point where the type says it draws one", () => {
    expect(appliesTo("acme/picture", "objectFit", style())).toBe(true);
    expect(appliesTo("acme/picture", "objectPosition", style())).toBe(true);
  });

  it("does not where the type says nothing: a registered type drawing no picture", () => {
    expect(appliesTo("acme/box", "objectFit", style())).toBe(false);
    expect(appliesTo("acme/box", "objectPosition", style())).toBe(false);
  });

  it("still shows a picture's fit the style holds, where it has no effect", () => {
    const row = inspectStyle(
      standIn("acme/box"),
      "s",
      style({ objectFit: "cover" })
    )
      ?.sections.flatMap(section => section.properties)
      .find(each => each.property === "objectFit");
    expect(row?.applies).toBe(false);
    expect(row?.set).toBe(true);
    expect(row?.common).toBe(true);
  });

  it("judges a type whose blocks can't rearrange themselves by its base styles' arrangement", () => {
    // A spread the style holds: shown either way, and said to have an effect
    // only where the type lays its children out in a row. (A gap applies in
    // block flow too, where it is the space above each block after the first.)
    const spread = { justifyContent: "space-between" };
    expect(appliesTo("acme/flow", "justifyContent", style(spread))).toBe(false);
    expect(appliesTo("acme/row", "justifyContent", style(spread))).toBe(true);
    // The style's own display over the type's.
    expect(
      appliesTo(
        "acme/flow",
        "justifyContent",
        style({ ...spread, display: "flex" })
      )
    ).toBe(true);
  });

  it("knows no arrangement for a type whose blocks set their own, so its layout rows stay", () => {
    // In flow by its base styles, but a block of it may be made a Row: the
    // style may be worn by one, so Gap stays offered.
    expect(appliesTo("acme/stack", "gap", style())).toBe(true);
    expect(appliesTo("acme/stack", "gap", worn(["acme/stack"]))).toBe(true);
    // A type whose base styles say nothing is not known either.
    expect(appliesTo("acme/box", "gap", style())).toBe(true);
  });

  it("sits in no parent: no arrangement to draw Inside its parent for", () => {
    const inspected = inspectStyle(standIn("acme/box"), "s", style());
    expect(inspected?.parent).toBeUndefined();
    expect(inspected?.parentLayout).toBeUndefined();
    const inside = inspected?.sections.find(
      section => section.key === "inside-parent"
    );
    // Its rows are added from "Add CSS property": none shows unasked, and
    // each still has an effect, so the list offers it.
    expect(inside?.properties.map(row => row.property)).toContain("flexGrow");
    expect(inside?.properties.every(row => !row.tierShows)).toBe(true);
    expect(inside?.properties.every(row => row.applies)).toBe(true);
  });
});

describe("a shared style, judged by the block types wearing it", () => {
  it("offers a row that fits any of them", () => {
    expect(appliesTo("acme/box", "objectFit", worn(["acme/box"]))).toBe(false);
    expect(
      appliesTo("acme/box", "objectFit", worn(["acme/box", "acme/box"]))
    ).toBe(false);
    expect(
      appliesTo("acme/box", "objectFit", worn(["acme/box", "acme/picture"]))
    ).toBe(true);
  });

  it("offers every row while nothing wears it", () => {
    expect(appliesTo("acme/box", "objectFit", worn([]))).toBe(true);
    expect(appliesTo("acme/stack", "gap", worn([]))).toBe(true);
  });

  it("knows nothing of a type the site doesn't register", () => {
    expect(appliesTo("acme/box", "objectFit", worn(["acme/gone"]))).toBe(true);
  });
});

describe("a block on the page", () => {
  it("is judged as before by what can be read of it: unread, every row applies", () => {
    // No canvas reading, and the type's word is not read for a block: the
    // canvas says what it draws.
    expect(appliesTo("acme/box", "objectFit", {})).toBe(true);
    expect(appliesTo("acme/box", "objectFit", { media: false })).toBe(true);
  });
});
