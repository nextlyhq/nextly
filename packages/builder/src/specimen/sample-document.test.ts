import {
  BASE_BREAKPOINT,
  clearBlocks,
  compileSiteSheet,
  registerBlocks,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SAMPLE_STYLE_ID,
  sampleDocument,
  sampleNodeId,
  sampleStyle,
  standInBlock,
} from "./sample-document";

/*
 * What a sample draws: one block of the style's type per state, started
 * from the type's own example, each wearing the style's working values
 * under a name only the sample uses.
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

const outline: NamedClass = {
  id: "look:acme/button:outline",
  slug: "outline",
  label: "Outline",
  orderIndex: 3,
  blockType: "acme/button",
  starred: true,
  styles: {
    base: { [BASE_BREAKPOINT]: { opacity: 0.5 } },
  } as NodeStyles,
};

describe("a style's sample document", () => {
  it("draws one block per state, from the type's example, wearing the sample style", () => {
    const document = sampleDocument("acme/button", ["base", "hover"]);
    expect(document.nodes).toEqual([
      {
        id: sampleNodeId("base"),
        type: "acme/button",
        version: 1,
        props: { label: "Get started", kind: "button" },
        classes: [SAMPLE_STYLE_ID],
      },
      {
        id: sampleNodeId("hover"),
        type: "acme/button",
        version: 1,
        props: { label: "Get started", kind: "button" },
        classes: [SAMPLE_STYLE_ID],
      },
    ]);
  });

  it("draws a stand-in at its type's current version, from the type's example", () => {
    expect(standInBlock("acme/card", "stand-in")).toEqual({
      id: "stand-in",
      type: "acme/card",
      version: 3,
      props: { title: "A card" },
    });
  });

  it("carries the working values under the sample's own name, as a look of the type", () => {
    const working = {
      base: { [BASE_BREAKPOINT]: { opacity: 0.8 } },
    } as NodeStyles;
    const style = sampleStyle("acme/button", working);
    expect(style).toEqual({
      id: SAMPLE_STYLE_ID,
      slug: SAMPLE_STYLE_ID,
      orderIndex: 0,
      blockType: "acme/button",
      styles: working,
    });
    // Never the stored style's class: a rule the canvas compiled from the
    // stored values can't reach a sample tile.
    expect(style.slug).not.toBe(outline.slug);
  });

  it("compiles a sheet whose rules select the sample's class alone", () => {
    const css = compileSiteSheet(
      {
        classes: [sampleStyle("acme/button", outline.styles)],
        breakpoints: { viewport: [], container: [] },
        previewStates: true,
      },
      {}
    ).css;
    expect(css).toContain(`.nx-l-${SAMPLE_STYLE_ID}`);
    expect(css).toContain("opacity: 0.5");
    expect(css).not.toContain(".nx-l-outline");
  });
});
