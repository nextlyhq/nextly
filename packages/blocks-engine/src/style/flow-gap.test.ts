/**
 * A gap set on a container whose blocks flow one under another spaces them by
 * that gap, through the same top margin the container type's own gap is
 * written as, and never by changing the container's layout.
 */
import { describe, expect, it } from "vitest";

import type { BlockDocument, BlockNode, NodeStyles } from "../document";
import { FIXTURE_BREAKPOINTS } from "../validation.fixtures";

import { compilePageCss, type StyleCompileContext } from "./compile-page";
import { FLOW_GAP_PROPERTY } from "./flow-gap";
import { CHILD_GAP_CLASS, nodeClassName, PAGE_ROOT_CLASS } from "./node-class";

const GAPS = { "core/box": { $token: "space.stack" } };
const CTX: StyleCompileContext = {
  breakpoints: FIXTURE_BREAKPOINTS,
  childGaps: GAPS,
};
const TYPE_GAP = "var(--site-space-stack)";
const ROOT = `.${PAGE_ROOT_CLASS}`;
/** The type's flow rule: every child after the first of a Box. */
const TYPE_FLOW = `${ROOT} :where(.nx-bt-core--box.${CHILD_GAP_CLASS} > * + *)`;
/** The flow margin read through the property, the type's gap its fallback. */
const READ = `margin-block-start: var(${FLOW_GAP_PROPERTY}, ${TYPE_GAP})`;

function box(id: string, styles?: unknown, extra?: object): BlockNode {
  return {
    id,
    type: "core/box",
    version: 1,
    props: {},
    ...(styles === undefined ? {} : { styles }),
    ...extra,
  } as BlockNode;
}

const text = (id: string): BlockNode =>
  ({ id, type: "core/text", version: 1, props: {} }) as BlockNode;

/** A Box holding two texts. */
function holding(id: string, styles?: unknown, extra?: object): BlockNode {
  return box(id, styles, {
    slots: { children: [text(`${id}-a`), text(`${id}-b`)] },
    ...extra,
  });
}

const page = (nodes: BlockNode[]): BlockDocument =>
  ({ formatVersion: 1, kind: "page", nodes }) as BlockDocument;

const css = (nodes: BlockNode[], ctx: StyleCompileContext = CTX): string =>
  compilePageCss(page(nodes), ctx).css;

/** The rules (one per line, any indent) whose selector is exactly `selector`. */
function rulesAt(out: string, selector: string): string[] {
  return out
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.startsWith(`${selector} {`));
}

/** The flow children of one block, as its own gap rules name them. */
const childrenOf = (id: string, state = "") =>
  `${ROOT} :where(.${nodeClassName(id)}.${CHILD_GAP_CLASS}${state} > * + *)`;

/** A value set at one breakpoint of the base state. */
const at = (breakpoint: string, values: Record<string, unknown>) => ({
  base: { [breakpoint]: values },
});

describe("a block's own gap in block flow", () => {
  it("replaces the type's default child spacing, with no display written", () => {
    const out = css([holding("stack", at("base", { gap: "48px" }))]);
    // The type's rule resets the property and reads it, the type's own gap
    // where the block states none.
    expect(rulesAt(out, TYPE_FLOW)).toEqual([
      `${TYPE_FLOW} { ${FLOW_GAP_PROPERTY}: initial; ${READ} }`,
    ]);
    // The block's gap sets it on its own children.
    expect(rulesAt(out, childrenOf("stack"))).toEqual([
      `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: 48px }`,
    ]);
    // Its layout is left as it was: nothing turns it flex.
    expect(out).not.toMatch(/display|flex-direction/);
  });

  it("reads a site token as the gap", () => {
    const out = css([
      holding("stack", at("base", { gap: { $token: "space.section" } })),
    ]);
    expect(rulesAt(out, childrenOf("stack"))).toEqual([
      `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: var(--site-space-section) }`,
    ]);
  });

  it("reads the gap alone: a row gap is a Grid's, unused in flow", () => {
    const out = css([
      holding("stack", at("base", { gap: "8px", rowGap: "40px" })),
    ]);
    expect(rulesAt(out, childrenOf("stack"))).toEqual([
      `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: 8px }`,
    ]);
    const rowOnly = css([holding("stack", at("base", { rowGap: "40px" }))]);
    expect(rowOnly).not.toContain(FLOW_GAP_PROPERTY);
  });

  it("writes a gap at the breakpoint and state it is set at", () => {
    const out = css([
      holding("stack", {
        base: { tablet: { gap: "24px" } },
        hover: { base: { gap: "64px" } },
      }),
    ]);
    expect(out).toContain(
      [
        "@media (max-width: 1024px) {",
        `  ${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: 24px }`,
      ].join("\n")
    );
    expect(rulesAt(out, childrenOf("stack", ":where(:hover)"))).toEqual([
      `${childrenOf("stack", ":where(:hover)")} { ${FLOW_GAP_PROPERTY}: 64px }`,
    ]);
  });

  it("keeps a gap written beside a flex or grid display that layout's, in flow at other sizes too", () => {
    // A Grid with a gap on desktop, a Stack on a phone, as a page could be
    // stored before: on the phone the blocks keep the type's gap, as they did.
    const out = css([
      holding("stack", {
        base: {
          base: { display: "grid", gap: "32px" },
          mobile: { display: "block" },
        },
      }),
    ]);
    expect(out).not.toContain(FLOW_GAP_PROPERTY);
    expect(out).toContain(
      [
        "@media (max-width: 640px) {",
        `  ${childrenOf("stack")} { margin-block-start: ${TYPE_GAP} }`,
      ].join("\n")
    );
  });

  it("spaces a Stack by its gap, and keeps the margin off where it turns flex", () => {
    // A Stack with a gap on desktop that is a Row on tablets: the margin is
    // 0 there, where the same gap is CSS `gap`.
    const out = css([
      holding("stack", {
        base: { base: { gap: "32px" }, tablet: { display: "flex" } },
      }),
    ]);
    // The tablet's margin (inside its query), then the gap, at every size.
    expect(rulesAt(out, childrenOf("stack"))).toEqual([
      `${childrenOf("stack")} { margin-block-start: 0 }`,
      `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: 32px }`,
    ]);
    // The margin's 0 is the tablet's alone.
    const tablet = out.slice(out.indexOf("@media (max-width: 1024px) {"));
    expect(tablet.slice(0, tablet.indexOf("\n}"))).toContain(
      `  ${childrenOf("stack")} { margin-block-start: 0 }`
    );
  });

  it("spaces a Stack set at a narrower size by the gap set there", () => {
    const out = css([
      holding("stack", {
        base: {
          base: { display: "grid", gap: "32px" },
          mobile: { display: "block", gap: "12px" },
        },
      }),
    ]);
    expect(out).toContain(
      [
        "@media (max-width: 640px) {",
        `  ${childrenOf("stack")} { ${READ} }`,
        `  ${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: 12px }`,
      ].join("\n")
    );
    expect(out).not.toContain(`${FLOW_GAP_PROPERTY}: 32px`);
  });

  it("leaves the gap to the cascade where display and gap change at different sizes", () => {
    // Flex everywhere, the gap set on tablets only: the margin stays 0 at
    // every size, since the flex rule alone decides it.
    const out = css([
      holding("stack", {
        base: { base: { display: "flex" }, tablet: { gap: "24px" } },
      }),
    ]);
    const margins = rulesAt(out, childrenOf("stack")).filter(rule =>
      rule.includes("margin-block-start")
    );
    expect(margins).toEqual([
      `${childrenOf("stack")} { margin-block-start: 0 }`,
    ]);
  });

  it("is beaten by a child's own margin, which weighs more than the gap", () => {
    const own = box("own", at("base", { margin: { blockStart: "10px" } }));
    const out = css([
      box("stack", at("base", { gap: "48px" }), {
        slots: { children: [text("first"), own] },
      }),
    ]);
    // `.nx-pb-page.nx-pb-page .x` against `.nx-pb-page :where(…)`.
    expect(out).toContain(
      `${ROOT}${ROOT} .${nodeClassName("own")} { margin-block-start: 10px }`
    );
    expect(rulesAt(out, childrenOf("stack"))[0]).toMatch(
      /^\.nx-pb-page :where\(/
    );
  });

  it("reaches a container's own children only: a nested container without a gap resets it", () => {
    const inner = holding("inner");
    const out = css([
      box("outer", at("base", { gap: "24px" }), {
        slots: { children: [text("lead"), inner] },
      }),
    ]);
    // The outer gap is set on the outer box's direct children alone, and the
    // type's rule resets it on every child it spaces, the inner box's
    // children included, before any gap sets it: so they read the type's gap.
    expect(rulesAt(out, childrenOf("outer"))).toEqual([
      `${childrenOf("outer")} { ${FLOW_GAP_PROPERTY}: 24px }`,
    ]);
    expect(rulesAt(out, TYPE_FLOW)).toEqual([
      `${TYPE_FLOW} { ${FLOW_GAP_PROPERTY}: initial; ${READ} }`,
    ]);
    expect(out).not.toContain(nodeClassName("inner"));
    const lines = out.split("\n");
    expect(
      lines.findIndex(line => line.startsWith(`${TYPE_FLOW} {`))
    ).toBeLessThan(
      lines.findIndex(line => line.startsWith(`${childrenOf("outer")} {`))
    );
  });

  it("spaces flow as CSS gap would: normal is none, a row and a column by the row", () => {
    const cases: [string, string][] = [
      ["normal", "0"],
      ["8px 16px", "8px"],
      ["calc(8px + 1rem) 16px", "max(0px, calc(8px + 1rem))"],
      ["8px var(--site-space-stack)", "8px"],
      ["normal 16px", "0"],
      // CSS-wide keywords as `gap` reads them: its initial value is `normal`.
      ["initial", "0"],
      ["unset", "0"],
      ["revert", "0"],
      // An escaped spelling is the keyword it spells.
      ["n\\6frmal", "0"],
    ];
    for (const [gap, margin] of cases) {
      const out = css([holding("stack", at("base", { gap }))]);
      expect(rulesAt(out, childrenOf("stack")), gap).toEqual([
        `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: ${margin} }`,
      ]);
    }
  });

  it("never spaces flow by less than nothing: a calculation is held at zero and above", () => {
    // A calculation can come out negative, which `gap` treats as nothing and
    // a margin would not.
    const out = css([
      holding("stack", at("base", { gap: "calc(8px - 1rem)" })),
    ]);
    expect(rulesAt(out, childrenOf("stack"))).toEqual([
      `${childrenOf("stack")} { ${FLOW_GAP_PROPERTY}: max(0px, calc(8px - 1rem)) }`,
    ]);
  });

  it("writes nothing in flow for inherit, whose parent gap a flow margin cannot read", () => {
    const out = css([holding("stack", at("base", { gap: "inherit" }))]);
    expect(out).not.toContain(FLOW_GAP_PROPERTY);
  });

  it("writes nothing in flow for a value gap refuses, as it lays out nothing", () => {
    // A negative length is a margin and never a gap. The type's own rule is
    // left as it was.
    const out = css([holding("stack", at("base", { gap: "-8px" }))]);
    expect(rulesAt(out, TYPE_FLOW)).toEqual([
      `${TYPE_FLOW} { margin-block-start: ${TYPE_GAP} }`,
    ]);
    expect(out).not.toContain(FLOW_GAP_PROPERTY);
  });

  it("is not written for a block type that spaces nothing in flow", () => {
    const out = css([holding("stack", at("base", { gap: "48px" }))], {
      breakpoints: FIXTURE_BREAKPOINTS,
    });
    expect(out).not.toContain(FLOW_GAP_PROPERTY);
    expect(out).not.toContain("> * + *");
  });
});

describe("a gap from a shared style or a look", () => {
  const spaced = {
    id: "c-spaced",
    slug: "spaced",
    orderIndex: 0,
    styles: at("base", { gap: "40px" }),
  };

  it("spaces the blocks of a container wearing the shared style", () => {
    const out = css([holding("stack", undefined, { classes: ["c-spaced"] })], {
      ...CTX,
      namedClasses: [spaced],
    } as unknown as StyleCompileContext);
    const wearer = `${ROOT} :where(.nx-bt-core--box.${CHILD_GAP_CLASS}.nx-c-spaced > * + *)`;
    expect(rulesAt(out, wearer)).toEqual([
      `${wearer} { ${FLOW_GAP_PROPERTY}: 40px }`,
    ]);
    expect(out).not.toMatch(/display|flex-direction/);
  });

  it("loses to the block's own gap, written after it", () => {
    const out = css(
      [
        holding("stack", at("base", { gap: "12px" }), {
          classes: ["c-spaced"],
        }),
      ],
      { ...CTX, namedClasses: [spaced] } as unknown as StyleCompileContext
    );
    const lines = out.split("\n");
    const shared = lines.findIndex(line =>
      line.includes(`${FLOW_GAP_PROPERTY}: 40px`)
    );
    const own = lines.findIndex(line =>
      line.includes(`${FLOW_GAP_PROPERTY}: 12px`)
    );
    expect(shared).toBeGreaterThanOrEqual(0);
    expect(own).toBeGreaterThan(shared);
  });

  it("spaces the blocks a ★ look reaches", () => {
    const out = css([holding("stack")], {
      ...CTX,
      namedClasses: [
        {
          id: "look-airy",
          slug: "box-airy",
          orderIndex: 0,
          blockType: "core/box",
          starred: true,
          styles: at("base", { gap: "56px" }),
        },
      ],
    } as unknown as StyleCompileContext);
    const reached = `${ROOT} :where(:is(.${nodeClassName("stack")}).${CHILD_GAP_CLASS} > * + *)`;
    expect(rulesAt(out, reached)).toEqual([
      `${reached} { ${FLOW_GAP_PROPERTY}: 56px }`,
    ]);
  });

  it("spaces every block of a type whose defaults state a gap", () => {
    const out = css([holding("stack")], {
      ...CTX,
      blockBases: { "core/box": at("base", { gap: "20px" }) as NodeStyles },
    });
    expect(rulesAt(out, TYPE_FLOW)).toEqual([
      `${TYPE_FLOW} { ${FLOW_GAP_PROPERTY}: initial; ${READ} }`,
      `${TYPE_FLOW} { ${FLOW_GAP_PROPERTY}: 20px }`,
    ]);
  });
});
