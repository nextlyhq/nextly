/**
 * "None (transparent)" on a block's background is an ordinary stored colour,
 * `transparent`, and the page compile writes it as one: the block draws no
 * background, on the canvas and on the published page alike, both being
 * drawn from this compile. "Not set" stores nothing, and writes nothing.
 */
import {
  nodeClassName,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks/index";
import type { BlockResolver } from "./resolver";
import { resolvePageStyles } from "./styles";

const resolver: BlockResolver = {
  get: (name: string) => coreBlocks.find(block => block.name === name) as never,
};
const context = {
  breakpoints: {
    viewport: [{ id: "base", label: "Desktop" }],
    container: [],
  },
};

/** A Section holding `base` as its own styles. */
function section(base: Record<string, unknown>): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "section",
        type: "core/section",
        version: 1,
        props: { as: "section", contained: true },
        styles: { base: { base } },
      } as BlockNode,
    ],
  } as BlockDocument;
}

/** The Section's own declarations, as the page compile writes them. */
function sectionRule(document: BlockDocument): string {
  const css = resolvePageStyles(document, undefined, context, resolver).css;
  const match = new RegExp(`\\.${nodeClassName("section")} \\{([^}]*)\\}`).exec(
    css
  );
  return match?.[1]?.trim() ?? "";
}

describe("a background of None", () => {
  it("is written transparent", () => {
    expect(sectionRule(section({ backgroundColor: "transparent" }))).toContain(
      "background-color: transparent"
    );
  });

  it("replaces a colour it is chosen over, rather than adding to it", () => {
    const rule = sectionRule(section({ backgroundColor: "transparent" }));
    expect(rule.match(/background-color:/g)).toHaveLength(1);
  });

  it("is not Not set, which writes no background at all", () => {
    expect(sectionRule(section({}))).not.toContain("background-color");
  });
});
