/**
 * What a style setting's tooltip opens with, as the Style tab and "CSS
 * properties" read it: the glossary's plain words, never the engine
 * catalog's note, which documents the CSS for plugin authors.
 */
import {
  clearBlocks,
  getStyleProperty,
  registerBlocks,
  STYLE_CATALOG,
  styleGroupKeys,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PROPERTY_TIPS } from "../../glossary";

import { inspectStyle } from "./style-inspector";

beforeEach(() => {
  // A block offering every style group, so no property escapes the check by
  // not being offered.
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        supports: Object.fromEntries(styleGroupKeys().map(key => [key, true])),
        render: () => null,
      },
    ] as never,
    { source: "style-tooltips-test" }
  );
});
afterEach(() => clearBlocks());

/** Every property the Style tab can draw, as it reads it. */
function everyRow() {
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "acme/box", version: 1, props: {} },
    ] as BlockNode[],
  } as BlockDocument;
  return (inspectStyle(document, "a")?.sections ?? []).flatMap(
    section => section.properties
  );
}

describe("a style setting's tooltip", () => {
  it("reaches every property but the one the Content tab draws", () => {
    // The control: a block offering half the catalog would check half.
    const shown = new Set(everyRow().map(row => row.property));
    expect(STYLE_CATALOG.length - shown.size).toBe(1);
  });

  it("says the glossary's plain words for every property the panel draws", () => {
    const wrong = everyRow()
      .filter(row => row.summary !== PROPERTY_TIPS[row.property])
      .map(row => `${row.property}: ${row.summary}`);
    expect(wrong).toEqual([]);
  });

  it("never says the engine's note", () => {
    const notes = everyRow()
      .filter(row => row.summary === getStyleProperty(row.property)?.summary)
      .map(row => row.property);
    expect(notes).toEqual([]);
  });

  it("says no code name before the words, on a label the panel shortens", () => {
    const gradient = everyRow().find(
      row => row.property === "backgroundGradient"
    );
    expect(gradient?.label).toBe("Gradient");
    // The CSS it writes follows in the tooltip as code, so the property's
    // CSS-ish name is not said again in front.
    expect(gradient?.summary).toBe("A smooth blend between colors.");
  });
});
