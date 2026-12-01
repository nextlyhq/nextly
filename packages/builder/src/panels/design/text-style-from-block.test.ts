/**
 * "Create text style from this block": the text style made from a block's
 * own look (its font, size on each screen size, line height, weight, letter
 * case and letter spacing), named for the block, and the block then wearing
 * it with its own copies of those values taken off, in one page step.
 */
import {
  BASE_BREAKPOINT,
  DOCUMENT_FORMAT_VERSION,
  isTextStyle,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { planWearMadeTextStyle } from "./text-style-choice";
import { blockTextLook, textStyleFromBlockPlan } from "./text-style-plans";

const MOBILE = "mobile";

const display: NamedClass = {
  id: "t-display",
  slug: "display",
  label: "Display",
  orderIndex: 1,
  role: "text",
  styles: {
    base: {
      [BASE_BREAKPOINT]: {
        fontSize: "64px",
        fontWeight: "700",
        letterSpacing: "-0.02em",
      },
    },
  },
};

const headingStyles: NodeStyles = {
  base: {
    [BASE_BREAKPOINT]: {
      fontFamily: { $token: "font.heading" },
      fontSize: "48px",
      lineHeight: "1.1",
      fontWeight: "800",
      textTransform: "uppercase",
      letterSpacing: "0.05em",
      color: "#ff0000",
      marginBlockEnd: "8px",
    },
    [MOBILE]: { fontSize: "32px", color: "#00ff00" },
  },
  hover: { [BASE_BREAKPOINT]: { fontWeight: "900" } },
} as NodeStyles;

describe("a block's text look", () => {
  it("is its font, size per screen size, line height, weight, case and spacing, and nothing else", () => {
    expect(blockTextLook(headingStyles, undefined)).toEqual({
      base: {
        [BASE_BREAKPOINT]: {
          fontFamily: { $token: "font.heading" },
          fontSize: "48px",
          lineHeight: "1.1",
          fontWeight: "800",
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        },
        [MOBILE]: { fontSize: "32px" },
      },
    });
  });

  it("is the text style it wears with its own values over it", () => {
    const own = {
      base: { [BASE_BREAKPOINT]: { fontSize: "40px" } },
    } as NodeStyles;
    expect(blockTextLook(own, display.styles)).toEqual({
      base: {
        [BASE_BREAKPOINT]: {
          fontSize: "40px",
          fontWeight: "700",
          letterSpacing: "-0.02em",
        },
      },
    });
  });
});

describe("a text style made from a block", () => {
  it("is named for the block, holds its look and is a text style", () => {
    const plan = textStyleFromBlockPlan(
      [display],
      "Heading",
      blockTextLook(headingStyles, undefined),
      () => "t-new"
    );
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.id).toBe("t-new");
    const made = plan.classes.find(entry => entry.id === "t-new");
    expect(made?.label).toBe("Heading text");
    expect(made?.slug).toBe("heading-text");
    expect(made !== undefined && isTextStyle(made)).toBe(true);
    expect(made?.styles).toEqual(blockTextLook(headingStyles, undefined));
  });

  it("takes the next free name", () => {
    const taken: NamedClass = {
      ...display,
      id: "t-1",
      slug: "heading-text",
      label: "Heading text",
    };
    const plan = textStyleFromBlockPlan(
      [taken],
      "Heading",
      blockTextLook(headingStyles, undefined),
      () => "t-new"
    );
    expect(plan.ok && plan.classes.at(-1)?.label).toBe("Heading text 2");
  });
});

function pageOf(node: BlockNode): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  } as BlockDocument;
}

describe("the block wearing the text style made from it", () => {
  it("wears it, and loses only its own copies of the text look", () => {
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      classes: ["c-card"],
      styles: headingStyles,
    } as BlockNode;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [display, made],
      "t-new"
    );
    expect(plan.ok ? "" : plan.reason).toBe("");
    if (!plan.ok) return;
    expect(plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["c-card", "t-new"],
          styles: {
            base: {
              [BASE_BREAKPOINT]: { color: "#ff0000", marginBlockEnd: "8px" },
              [MOBILE]: { color: "#00ff00" },
            },
            hover: { [BASE_BREAKPOINT]: { fontWeight: "900" } },
          },
        },
      },
    ]);
  });

  it("keeps no empty styles behind", () => {
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: "48px" } } },
    } as BlockNode;
    const plan = planWearMadeTextStyle(pageOf(node), "h", [made], "t-new");
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: { classes: ["t-new"] },
        unset: ["styles"],
      },
    ]);
  });
});
