/**
 * A page stored before the blocks gained their standard groups (Shadow on
 * every block with a box, Position on the Divider and the Accordion item,
 * arranging on the Accordion item) compiles to the sheet it compiled to
 * then, but for the one rule pair that spaces the blocks inside a question's
 * body: an Accordion of two questions, one styled and one not, and one block
 * of each kind whose supports grew, each holding values in the groups it
 * had then. A group a block gains writes nothing until it holds a value.
 *
 * `fixtures/stored-groups-before.txt` is the sheet the blocks compiled this
 * page to before, held as written, never read back from the blocks now: it
 * was compiled by the engine and blocks of `dev` at 2461b6f978, before the
 * standard groups.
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
  border: {
    width: {
      blockStart: "1px",
      blockEnd: "1px",
      inlineStart: "1px",
      inlineEnd: "1px",
    },
    style: "solid",
    color: "#d0d5dd",
  },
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
    block(
      "h",
      "core/heading",
      { color: "#101828", ...BORDER },
      {
        text: "A heading",
        level: 2,
      }
    ),
    block(
      "t",
      "core/text",
      { padding: { blockStart: "4px" }, ...BORDER },
      {
        text: "Some words",
      }
    ),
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
  new URL("./fixtures/stored-groups-before.txt", import.meta.url),
  "utf8"
);

const ITEM = `.${blockTypeClassName("core/accordion-item")}`;
const GAP = `.${CHILD_GAP_CLASS}`;
const WRAPPER = `.${blockPartClassName("core/accordion-item", "disclosure")}`;
const BODY = `.${blockPartClassName("core/accordion-item", "body")}`;
const DIVIDER = `:where(.${blockTypeClassName("core/divider")})`;
/** The Divider's line, as its defaults draw it then and now. */
const DIVIDER_LINE =
  "border-color: var(--site-color-border); border-style: solid; border-block-end-width: 0; border-block-start-width: 1px; border-inline-end-width: 0; border-inline-start-width: 0";

describe("a page stored before the standard groups", () => {
  it("compiles as it did, the blocks in a question's body spaced as they were", () => {
    // The question's body draws no box until it is arranged, so its blocks
    // keep the question's flow: its default, then the rule that spaced them
    // (and the gap a Row would use) reaching them there too.
    const body = [
      `.nx-pb-page :where(${BODY}) { display: contents }`,
      `.nx-pb-page :where(${BODY} > *) { --nx-sized-item: inherit; --nx-column-flow: inherit }`,
    ];
    const flowBefore = `:where(${ITEM}${GAP} > * + *)`;
    const title = /^\.nx-pb-page :where\(\.nx-bp-core--accordion-item--title/m;
    const lines = BEFORE.split("\n");
    const at = lines.findIndex(line => title.test(line));
    expect(at).toBeGreaterThan(0);
    const expected = [...lines.slice(0, at), ...body, ...lines.slice(at)]
      .join("\n")
      .replace(
        flowBefore,
        `:where(${ITEM}${GAP} > * + *, ${ITEM}${GAP}${WRAPPER} > ${BODY} > * + *, ${ITEM}${GAP}${WRAPPER} > * + ${BODY} > :first-child)`
      )
      .replace(
        `:where(${ITEM})`,
        `:where(${ITEM}, ${ITEM}${WRAPPER} > ${BODY})`
      )
      // Since the sheet was held, the Divider's defaults fill its parent's
      // width and give way first in a Row (\`divider-fills.test.tsx\`).
      .replace(
        `${DIVIDER} { ${DIVIDER_LINE}; margin-block-end: 0; margin-block-start: 0 }`,
        `${DIVIDER} { ${DIVIDER_LINE}; flex-shrink: 1000000; margin-block-end: 0; margin-block-start: 0; width: 100%; --nx-sized-width: 1 }`
      )
      // Since the sheet was held, every list draws its bullets or numbers
      // and every quote its line (the site's text defaults), which a Quote
      // naming its source draws on its figure and not again inside it.
      .replace(
        ".nx-pb-page :where(.nx-bp-core--quote--quotation) { margin-block-end: 0; margin-block-start: 0; margin-inline-end: 0; margin-inline-start: 0 }",
        ".nx-pb-page :where(.nx-bp-core--quote--quotation) { border-block-end-width: 0; border-block-start-width: 0; border-inline-end-width: 0; border-inline-start-width: 0; margin-block-end: 0; margin-block-start: 0; margin-inline-end: 0; margin-inline-start: 0; padding-inline-start: max(0px, var(--nx-contain-inset, 0px)) }"
      )
      .replace(
        ".nx-pb-page :where(blockquote) { margin-block-end: 0; margin-block-start: 0 }",
        ".nx-pb-page :where(blockquote) { border-color: var(--site-color-primary); border-style: solid; border-block-end-width: 0; border-block-start-width: 0; border-inline-end-width: 0; border-inline-start-width: 4px; margin-block-end: 0; margin-block-start: 0; margin-inline-end: 0; margin-inline-start: 0; padding-inline-start: max(1.5em, var(--nx-contain-inset, 0px)) }"
      )
      // Since the sheet was held, a Form's button is never wider than the
      // form, so one long word in it wraps inside the form.
      .replace(
        /(:where\(\.nx-bp-core--form--submit\) \{[^}]*line-height: inherit; )(min-height: 2\.75rem;[^}]*width: fit-content; )(--nx-sized-width: 1 \})/,
        "$1max-width: 100%; $2--nx-sized-max-width: 1; $3"
      )
      .replace(
        /\.nx-pb-page :where\((ol|ul)\) \{ margin-block-end: 0; margin-block-start: 0 \}/g,
        ".nx-pb-page :where($1) { list-style-type: revert; margin-block-end: 0; margin-block-start: 0; padding-inline-start: max(2.5em, var(--nx-contain-inset, 0px)) }"
      )
      // Since the sheet was held, the elements text is drawn as carry their
      // baseline at one element's weight, so a block's own class beats it.
      .replace(
        /^\.nx-pb-page :where\((h[1-6]|p|blockquote|figure|hr|ol|ul|pre)\) \{/gm,
        ":where(.nx-pb-page) $1 {"
      )
      // Since the sheet was held, each heading's Site text row is written
      // apart from its own defaults, after the last of them, so a heading
      // wearing a text style can be left out of it.
      .replace(
        /^(:where\(\.nx-pb-page\) h[1-6] \{) (font-size: [^;]+); (font-weight: 700); (line-height: [^;]+); (margin-block-end: 0; margin-block-start: 0 \})$/gm,
        "$1 $3; $5"
      )
      .replace(
        /^(:where\(\.nx-pb-page\) pre \{[^\n]*\})$/m,
        [
          "$1",
          ...["h1", "h2", "h3", "h4", "h5", "h6"].map(
            level =>
              `:where(.nx-pb-page) ${level} { font-size: var(--site-font-size-${level}); line-height: var(--site-line-height-${level}) }`
          ),
        ].join("\n")
      );
    // Each rewritten rule is in the old sheet exactly once, so the rewrite
    // reaches the one rule it means and none goes missing.
    expect(BEFORE.split(flowBefore)).toHaveLength(2);
    expect(BEFORE.split(`:where(${ITEM})`)).toHaveLength(2);
    expect(
      BEFORE.split(
        `${DIVIDER} { ${DIVIDER_LINE}; margin-block-end: 0; margin-block-start: 0 }`
      )
    ).toHaveLength(2);
    expect(sheetOf(STORED_PAGE)).toBe(expected);
  });
});
