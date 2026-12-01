/**
 * A linked Box, Card or Column stays the box its stretched link fills,
 * whatever Position the author picks: "Default" (`static`) is compiled as
 * Relative for it, and every other position is compiled as set, since each
 * already makes the container the link's frame.
 *
 * Read from the page's compiled sheet, the rules for the container's own
 * class, because that sheet is what places the container on the published
 * page, in a preview and on the canvas alike.
 */
import type {
  AnyBlockDefinition,
  BlockDocument,
  BlockNode,
  BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks/index";
import { STRETCHED_LINK_CSS } from "./blocks/stretched-link";
import { createBlockResolver } from "./resolver";
import { resolvePageStyles } from "./styles";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

const node = (
  type: string,
  props: Record<string, unknown>,
  styles: unknown
): BlockNode => ({ id: "c", type, version: 1, props, styles }) as BlockNode;

const own = (position: Record<string, unknown>): unknown => ({
  base: { base: { position } },
});

/** The page's compiled sheet and the container's own class in it. */
function compiled(container: BlockNode): { css: string; own: string } {
  const document: BlockDocument = {
    formatVersion: 1,
    kind: "page",
    nodes: [container],
  };
  const styles = resolvePageStyles(
    document,
    undefined,
    { breakpoints: BREAKPOINTS },
    blocks
  );
  // The node's own class comes first; a shared one (its gap) may follow.
  const own = styles.classes[container.id]?.split(" ")[0];
  if (own === undefined) throw new Error("the container has no class");
  return { css: styles.css, own };
}

/** Each `position` the page's sheet gives the container, in the order written. */
function positionsOf(container: BlockNode): string[] {
  const { css, own } = compiled(container);
  const found: string[] = [];
  // A rule is a selector and a body with no braces of its own; one inside a
  // media block is found the same way, after the block's opening brace.
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selector = "", body = ""] = rule;
    if (!selector.includes(`.${own}`)) continue;
    for (const value of body.matchAll(/(?:^|;)\s*position:\s*([^;]+)/g)) {
      found.push((value[1] ?? "").trim());
    }
  }
  return found;
}

const LINK = { link: "/pricing" };
const TYPES = ["static", "relative", "absolute", "fixed", "sticky"];

describe("a linked container's Position", () => {
  it.each([
    ["static", "relative"],
    ["relative", "relative"],
    ["absolute", "absolute"],
    ["fixed", "fixed"],
    ["sticky", "sticky"],
  ])("compiles %s as %s on a linked Card", (type, drawn) => {
    expect(positionsOf(node("core/card", LINK, own({ type })))).toEqual([
      drawn,
    ]);
  });

  it("keeps the container positioned for every value, so its link fills it", () => {
    // The link is laid over its containing block (`inset: 0`), which is the
    // container while the container is positioned.
    expect(STRETCHED_LINK_CSS).toMatch(
      /\[data-nx-stretched-link\]\{position:absolute;inset:0/
    );
    for (const type of TYPES) {
      const drawn = positionsOf(node("core/card", LINK, own({ type })));
      expect(drawn).toHaveLength(1);
      expect(drawn).not.toContain("static");
    }
  });

  it("compiles Default as Relative on a linked Box and Column, and for an entry link", () => {
    const entry = { entryCollection: "pages", entryId: "p-1" };
    for (const type of ["core/box", "core/column"]) {
      expect(positionsOf(node(type, LINK, own({ type: "static" })))).toEqual([
        "relative",
      ]);
      expect(positionsOf(node(type, entry, own({ type: "static" })))).toEqual([
        "relative",
      ]);
    }
  });

  it("keeps Default on a container with no link, or a link it would not draw", () => {
    // The control: the rule is the link's, so a container drawing none
    // stays where its author put it.
    expect(positionsOf(node("core/card", {}, own({ type: "static" })))).toEqual(
      ["static"]
    );
    expect(
      positionsOf(
        node(
          "core/card",
          { link: "javascript:alert(1)" },
          own({ type: "static" })
        )
      )
    ).toEqual(["static"]);
  });

  it("compiles Default as Relative on every device and in every state", () => {
    const styles = {
      base: {
        base: { position: { type: "static" } },
        mobile: { position: { type: "absolute" } },
      },
      hover: { base: { position: { type: "static" } } },
    };
    const drawn = positionsOf(node("core/card", LINK, styles));
    expect(drawn).toContain("relative");
    expect(drawn).toContain("absolute");
    expect(drawn).not.toContain("static");
  });

  it("keeps the overlap order set with Default", () => {
    const container = node(
      "core/card",
      LINK,
      own({ type: "static", zIndex: 2 })
    );
    expect(positionsOf(container)).toEqual(["relative"]);
    expect(compiled(container).css).toMatch(/z-index: 2/);
  });
});
