/**
 * A page stored before the blocks gained their standard groups (Shadow on
 * every block with a box, Position on the Divider and the Accordion item,
 * arranging on the Accordion item) compiles to the sheet it compiled to
 * then, but for the one rule pair that spaces the blocks inside a question's
 * body: an Accordion of two questions, one styled and one not, and one block
 * of each kind whose supports grew, each holding values in the groups it
 * had then. A group a block gains writes nothing until it holds a value.
 *
 * `fixtures/stored-groups-before.css` is the sheet the blocks compiled this
 * page to before, held as written, never read back from the blocks now.
 */
import { readFileSync } from "node:fs";

import {
  blockPartClassName,
  blockTypeClassName,
  CHILD_GAP_CLASS,
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { createBlockResolver } from "../resolver";
import { resolvePageStyles } from "../styles";

import { coreBlocks } from "./index";

const resolver = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const CONTEXT = {
  breakpoints: {
    viewport: [{ id: "base", label: "Desktop" }],
    container: [],
  },
};

/** Values at the base state and device. */
const at = (values: Record<string, unknown>) => ({ base: { base: values } });

const text = (id: string, words: string): BlockNode => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: words },
});

/** One block of a type, holding `styles` in groups it had before. */
const block = (
  id: string,
  type: string,
  styles: Record<string, unknown>,
  props: Record<string, unknown> = {}
): BlockNode =>
  ({ id, type, version: 1, props, styles: at(styles) }) as BlockNode;

/** A border every block with a Border group could hold. */
const BORDER = {
  border: { width: "1px", style: "solid", color: "#d0d5dd" },
};

const STORED_PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "acc",
      type: "core/accordion",
      version: 1,
      props: { openMode: "many", titlesAs: "h3" },
      styles: at({ padding: { blockStart: "8px", blockEnd: "8px" } }),
      slots: {
        children: [
          {
            id: "q1",
            type: "core/accordion-item",
            version: 1,
            props: { title: "A styled question", open: true },
            styles: at({
              padding: { blockStart: "12px", inlineStart: "16px" },
              backgroundColor: "#f8fafc",
              ...BORDER,
            }),
            slots: { children: [text("q1a", "One"), text("q1b", "Two")] },
          },
          {
            id: "q2",
            type: "core/accordion-item",
            version: 1,
            props: { title: "A plain question", open: true },
            slots: { children: [text("q2a", "Three"), text("q2b", "Four")] },
          },
        ],
      },
    } as BlockNode,
    block("h", "core/heading", { color: "#101828", ...BORDER }, {
      text: "A heading",
      level: 2,
    }),
    block("t", "core/text", { padding: { blockStart: "4px" }, ...BORDER }, {
      text: "Some words",
    }),
    block("rt", "core/rich-text", { color: "#344054", ...BORDER }),
    block("l", "core/list", { backgroundColor: "#f2f4f7", ...BORDER }),
    block("qt", "core/quote", { color: "#475467", ...BORDER }),
    block("toc", "core/table-of-contents", { ...BORDER }),
    block("e", "core/embed", { ...BORDER }),
    block("i", "core/icon", { color: "#7f56d9", ...BORDER }),
    block("f", "core/form", { padding: { blockStart: "8px" }, ...BORDER }),
    block("d", "core/divider", { margin: { blockStart: "24px" }, ...BORDER }),
  ],
};

/** The sheet the page compiles to now. */
function sheetOf(document: BlockDocument): string {
  return resolvePageStyles(document, undefined, CONTEXT, resolver).css ?? "";
}

const BEFORE = readFileSync(
  new URL("./fixtures/stored-groups-before.css", import.meta.url),
  "utf8"
);

const ITEM = `.${blockTypeClassName("core/accordion-item")}`;
const GAP = `.${CHILD_GAP_CLASS}`;
const WRAPPER = `.${blockPartClassName("core/accordion-item", "disclosure")}`;
const BODY = `.${blockPartClassName("core/accordion-item", "body")}`;

describe("a page stored before the standard groups", () => {
  it("compiles as it did, the blocks in a question's body spaced as they were", () => {
    // The question's blocks moved into its body, so the rule that spaced
    // them, and the gap a Row would use, reach them there too.
    const expected = BEFORE.replace(
      `:where(${ITEM}${GAP} > * + *)`,
      `:where(${ITEM}${GAP} > * + *, ${ITEM}${GAP}${WRAPPER} > ${BODY} > * + *)`
    ).replace(`:where(${ITEM})`, `:where(${ITEM}, ${ITEM}${WRAPPER} > ${BODY})`);
    expect(expected).not.toBe(BEFORE);
    expect(sheetOf(STORED_PAGE)).toBe(expected);
  });

  it("writes no shadow, position or arranging that nothing sets", () => {
    const sheet = sheetOf(STORED_PAGE);
    expect(sheet).not.toContain("box-shadow");
    expect(sheet).not.toMatch(/[{;] ?position:/);
    expect(sheet).not.toContain("flex-direction");
  });
});
