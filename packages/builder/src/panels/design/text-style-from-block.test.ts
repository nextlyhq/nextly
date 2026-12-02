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
  TEXT_STYLE_PROPERTIES,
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

  it("drops what the worn style sets on a narrower screen where the block's own value wins there", () => {
    // The block's own 48px at Desktop beats the style's Mobile 40px on a
    // phone, as a block's own value beats a class's at every width it
    // reaches: the made style must say 48px there too, by saying nothing.
    const worn = {
      base: {
        [BASE_BREAKPOINT]: { fontSize: "64px", fontWeight: "700" },
        [MOBILE]: { fontSize: "40px", fontWeight: "600" },
      },
    } as NodeStyles;
    const own = {
      base: { [BASE_BREAKPOINT]: { fontSize: "48px" } },
    } as NodeStyles;
    expect(blockTextLook(own, worn, [BASE_BREAKPOINT, MOBILE])).toEqual({
      base: {
        [BASE_BREAKPOINT]: { fontSize: "48px", fontWeight: "700" },
        [MOBILE]: { fontWeight: "600" },
      },
    });
  });

  it("drops what the worn style sets at a container size where the block's own Desktop value wins", () => {
    // A block's value at the base reaches every width and every container
    // size, and the page writes it after the style's, so it wins there too.
    const worn = {
      base: {
        [BASE_BREAKPOINT]: { fontSize: "64px" },
        card: { fontSize: "24px", fontWeight: "600" },
      },
    } as NodeStyles;
    const own = {
      base: { [BASE_BREAKPOINT]: { fontSize: "48px" } },
    } as NodeStyles;
    expect(blockTextLook(own, worn, [BASE_BREAKPOINT, MOBILE])).toEqual({
      base: {
        [BASE_BREAKPOINT]: { fontSize: "48px" },
        card: { fontWeight: "600" },
      },
    });
  });

  it("keeps the worn style's other states, less what the block's own value hid", () => {
    // A block's own value at rest outranks a class's in every state, so the
    // worn style's hover value for it never showed.
    const worn = {
      base: { [BASE_BREAKPOINT]: { fontWeight: "400", fontSize: "20px" } },
      hover: { [BASE_BREAKPOINT]: { fontWeight: "700", fontSize: "22px" } },
    } as NodeStyles;
    const own = {
      base: { [BASE_BREAKPOINT]: { fontSize: "48px" } },
    } as NodeStyles;
    expect(blockTextLook(own, worn)).toEqual({
      base: { [BASE_BREAKPOINT]: { fontWeight: "400", fontSize: "48px" } },
      hover: { [BASE_BREAKPOINT]: { fontWeight: "700" } },
    });
  });

  it("keeps a worn hover value where the block's own value doesn't reach", () => {
    // The block's own weight is set at Mobile only, so on Desktop the worn
    // style's hover weight showed, and still does.
    const worn = {
      base: { [BASE_BREAKPOINT]: { fontWeight: "400" } },
      hover: { [BASE_BREAKPOINT]: { fontWeight: "700" } },
    } as NodeStyles;
    const own = {
      base: { [MOBILE]: { fontWeight: "900" } },
    } as NodeStyles;
    expect(blockTextLook(own, worn, [BASE_BREAKPOINT, MOBILE]).hover).toEqual({
      [BASE_BREAKPOINT]: { fontWeight: "700" },
    });
  });

  it("drops a worn hover value at a size the block's own value reaches", () => {
    const worn = {
      hover: {
        [BASE_BREAKPOINT]: { fontWeight: "700" },
        [MOBILE]: { fontWeight: "600" },
      },
    } as NodeStyles;
    const own = {
      base: { [MOBILE]: { fontWeight: "900" } },
    } as NodeStyles;
    expect(blockTextLook(own, worn, [BASE_BREAKPOINT, MOBILE]).hover).toEqual({
      [BASE_BREAKPOINT]: { fontWeight: "700" },
    });
  });

  it("holds exactly what a text style may hold", () => {
    const every = Object.fromEntries(
      [...TEXT_STYLE_PROPERTIES, "color", "marginTop"].map(name => [name, "1"])
    );
    const look = blockTextLook(
      { base: { [BASE_BREAKPOINT]: every } } as NodeStyles,
      undefined
    );
    expect(Object.keys(look.base?.[BASE_BREAKPOINT] ?? {}).sort()).toEqual(
      [...TEXT_STYLE_PROPERTIES].sort()
    );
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
      "t-new",
      blockTextLook(headingStyles, undefined)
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

  it("keeps its own value where a shared style it wears would win over the text style", () => {
    const shared: NamedClass = {
      id: "c-card",
      slug: "card",
      label: "Card",
      orderIndex: 3,
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: "16px" } } },
    };
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      classes: ["c-card"],
      styles: {
        base: { [BASE_BREAKPOINT]: { fontSize: "48px", fontWeight: "800" } },
      },
    } as BlockNode;
    const look = blockTextLook(node.styles, undefined);
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [shared, made],
      "t-new",
      look
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["c-card", "t-new"],
          styles: { base: { [BASE_BREAKPOINT]: { fontSize: "48px" } } },
        },
      },
    ]);
  });

  it("keeps a value changed since the look was read", () => {
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: "48px", letterSpacing: "0.2em" },
        },
      },
    } as BlockNode;
    const look = {
      base: { [BASE_BREAKPOINT]: { fontSize: "48px", letterSpacing: "0.1em" } },
    } as NodeStyles;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["t-new"],
          styles: { base: { [BASE_BREAKPOINT]: { letterSpacing: "0.2em" } } },
        },
      },
    ]);
  });

  it("keeps every copy of a property when one copy stays", () => {
    // Desktop changed while the style was saved, so it stays; Mobile's own
    // 32px must stay too, or the kept Desktop value would reach Mobile.
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: "60px" },
          [MOBILE]: { fontSize: "32px" },
        },
      },
    } as BlockNode;
    const look = {
      base: {
        [BASE_BREAKPOINT]: { fontSize: "48px" },
        [MOBILE]: { fontSize: "32px" },
      },
    } as NodeStyles;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: { classes: ["t-new"], styles: node.styles },
      },
    ]);
  });

  it("keeps its own narrower value where the look holds a container size for it", () => {
    // A block's own Mobile value outranked the worn style's container size
    // where both applied; the made style would put the container size after
    // its Mobile one, so the block keeps its own.
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontWeight: "800" },
          [MOBILE]: { fontSize: "32px" },
        },
      },
    } as BlockNode;
    const look = {
      base: {
        [BASE_BREAKPOINT]: { fontWeight: "800" },
        [MOBILE]: { fontSize: "32px" },
        card: { fontSize: "24px" },
      },
    } as NodeStyles;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look,
      { order: [BASE_BREAKPOINT, MOBILE], containers: ["card"] }
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["t-new"],
          styles: { base: { [MOBILE]: { fontSize: "32px" } } },
        },
      },
    ]);
  });

  it("keeps its own value where a shared style it wears sets it on hover", () => {
    const shared: NamedClass = {
      id: "c-card",
      slug: "card",
      label: "Card",
      orderIndex: 3,
      styles: { hover: { [BASE_BREAKPOINT]: { fontSize: "24px" } } },
    } as NamedClass;
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: "48px" } } },
    } as BlockNode;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [shared, made],
      "t-new",
      blockTextLook(node.styles, undefined)
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: { classes: ["c-card", "t-new"], styles: node.styles },
      },
    ]);
  });

  it("keeps its own value set at a container size", () => {
    // Container sizes reach one another in ways a made style can't keep in
    // order, so a value the block sets at one stays on the block.
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontWeight: "800" },
          wide: { fontSize: "48px" },
        },
      },
    } as BlockNode;
    const look = {
      base: {
        [BASE_BREAKPOINT]: { fontWeight: "800" },
        wide: { fontSize: "48px" },
        narrow: { fontSize: "24px" },
      },
    } as NodeStyles;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look,
      { order: [BASE_BREAKPOINT, MOBILE], containers: ["wide", "narrow"] }
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["t-new"],
          styles: { base: { wide: { fontSize: "48px" } } },
        },
      },
    ]);
  });

  it("keeps its own narrower value where the made style has a state value for it", () => {
    // The block's own Mobile weight outranked the worn style's Desktop hover
    // weight on a phone; the made style can't keep that order, so the block
    // keeps its own Mobile weight.
    const made: NamedClass = { ...display, id: "t-new", slug: "heading-text" };
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: "48px" },
          [MOBILE]: { fontWeight: "900" },
        },
      },
    } as BlockNode;
    const look = {
      base: {
        [BASE_BREAKPOINT]: { fontSize: "48px", fontWeight: "400" },
        [MOBILE]: { fontWeight: "900" },
      },
      hover: { [BASE_BREAKPOINT]: { fontWeight: "700" } },
    } as NodeStyles;
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look,
      {
        order: [BASE_BREAKPOINT, MOBILE],
        containers: [],
      }
    );
    expect(plan.ok && plan.ops).toEqual([
      {
        kind: "update",
        id: "h",
        patch: {
          classes: ["t-new"],
          styles: { base: { [MOBILE]: { fontWeight: "900" } } },
        },
      },
    ]);
  });

  it("keeps no empty styles behind", () => {
    const node = {
      id: "h",
      type: "core/heading",
      version: 1,
      props: {},
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: "48px" } } },
    } as BlockNode;
    const look = blockTextLook(node.styles, undefined);
    // The made style holds what the block lets go, so its look is kept.
    const made: NamedClass = {
      ...display,
      id: "t-new",
      slug: "heading-text",
      styles: look,
    };
    const plan = planWearMadeTextStyle(
      pageOf(node),
      "h",
      [made],
      "t-new",
      look
    );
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
