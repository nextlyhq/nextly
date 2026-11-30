import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  STYLE_STATES,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sampleStates, showsEveryState } from "./sample-states";

/*
 * Which states a style's sample draws: every state the State menu offers on
 * a block visitors press, and on any other block Normal, the states the
 * style sets something for, and the state being edited.
 */

beforeAll(() => {
  registerBlocks(
    [
      {
        name: "acme/button",
        version: 1,
        description: "A button.",
        example: { props: {} },
        props: {},
        contentModel: () => ({ is: ["flow", "phrasing", "interactive"] }),
        mayBeDisabled: true,
        render: () => null,
      },
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        props: {},
        render: () => null,
      },
    ] as never,
    { source: "sample-states-test" }
  );
});
afterAll(clearBlocks);

/** No breakpoints beyond the base: a value counts on the base tier. */
const SITE = { viewport: [], container: [] };

const hoverOnly = {
  hover: { [BASE_BREAKPOINT]: { opacity: 0.5 } },
} as NodeStyles;

describe("the states a sample draws", () => {
  it("draws every state the State menu offers for a block visitors press, Disabled included", () => {
    expect(showsEveryState("acme/button")).toBe(true);
    expect(
      sampleStates({
        blockType: "acme/button",
        styles: {},
        editing: "base",
        breakpoints: SITE,
      })
    ).toEqual(["base", "hover", "focus", "active", "disabled"]);
    expect(STYLE_STATES).toContain("disabled");
  });

  it("draws Normal alone for another block's style that sets no state", () => {
    expect(showsEveryState("acme/box")).toBe(false);
    expect(
      sampleStates({
        blockType: "acme/box",
        styles: {},
        editing: "base",
        breakpoints: SITE,
      })
    ).toEqual(["base"]);
  });

  it("adds the states the style sets something for, in the menu's order", () => {
    expect(
      sampleStates({
        blockType: "acme/box",
        styles: hoverOnly,
        editing: "base",
        breakpoints: SITE,
      })
    ).toEqual(["base", "hover"]);
  });

  it("adds the state being edited, before it holds a value", () => {
    expect(
      sampleStates({
        blockType: "acme/box",
        styles: hoverOnly,
        editing: "active",
        breakpoints: SITE,
      })
    ).toEqual(["base", "hover", "active"]);
  });

  it("judges a style with no block type (a shared style) as another block", () => {
    expect(
      sampleStates({
        blockType: undefined,
        styles: {},
        editing: "focus",
        breakpoints: SITE,
      })
    ).toEqual(["base", "focus"]);
  });
});
