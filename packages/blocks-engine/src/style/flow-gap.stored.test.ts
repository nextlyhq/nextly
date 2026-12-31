/**
 * Pages compile to the stylesheet they compiled to before a block's own gap
 * spaced its blocks in flow, wherever no gap can reach block flow.
 *
 * Two pages, each held to the bytes the engine of `dev` at 3ee9e2f6bb
 * compiled it to (`fixtures/flow-gap-before-*.txt`, held as written, never
 * read back from the compiler now):
 *
 * - one with containers, shared styles, a ★ look and type defaults that lay
 *   blocks out but state no gap;
 * - one as the panel wrote a gap before, always together with a flex column or
 *   a grid at the same breakpoint and state: on a block, at a narrower size,
 *   on hover, in a shared style and in a type's defaults; and a Grid with a
 *   gap that is a Stack at a narrower size, or worn by a Stack, where that gap
 *   reached no block in flow.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { BlockDocument, BlockNode } from "../document";
import { FIXTURE_BREAKPOINTS } from "../validation.fixtures";

import { compilePageCss, type StyleCompileContext } from "./compile-page";

const before = (name: string): string =>
  readFileSync(
    new URL(`./fixtures/flow-gap-before-${name}.txt`, import.meta.url),
    "utf8"
  );

const node = (
  id: string,
  type: string,
  styles?: unknown,
  extra?: object
): BlockNode =>
  ({
    id,
    type,
    version: 1,
    props: {},
    ...(styles === undefined ? {} : { styles }),
    ...extra,
  }) as BlockNode;

const texts = (id: string) => ({
  children: [node(`${id}-a`, "core/text"), node(`${id}-b`, "core/text")],
});

const page = (nodes: BlockNode[]): BlockDocument =>
  ({ formatVersion: 1, kind: "page", nodes }) as BlockDocument;

/** The flex column the panel wrote beside a gap, at one address. */
const column = (gap: unknown) => ({
  display: "flex",
  flexDirection: "column",
  gap,
});

const CONTEXT: StyleCompileContext = {
  breakpoints: FIXTURE_BREAKPOINTS,
  childGaps: {
    "core/box": { $token: "space.stack" },
    "core/section": { $token: "space.stack" },
  },
};

/** Containers laid out every way, no gap anywhere. */
const NO_GAP = page([
  node(
    "hero",
    "core/section",
    { base: { base: { padding: "2rem" } } },
    {
      slots: {
        children: [
          node("plain", "core/box", undefined, { slots: texts("plain") }),
          node(
            "row",
            "core/box",
            {
              base: { base: { display: "flex" }, mobile: { display: "block" } },
            },
            { slots: texts("row") }
          ),
          node(
            "styled",
            "core/box",
            { base: { base: { margin: { blockStart: "12px" } } } },
            { classes: ["c-row"], slots: texts("styled") }
          ),
        ],
      },
    }
  ),
]);

const NO_GAP_CONTEXT = {
  ...CONTEXT,
  blockBases: { "core/section": { base: { base: { display: "block" } } } },
  namedClasses: [
    {
      id: "c-row",
      slug: "row",
      orderIndex: 0,
      styles: { base: { base: { display: "flex" } } },
    },
    {
      id: "look-grid",
      slug: "box-grid",
      orderIndex: 1,
      blockType: "core/box",
      starred: true,
      styles: { base: { base: { display: "grid" } } },
    },
  ],
} as unknown as StyleCompileContext;

/** Gaps as the panel stored them, each with the flex column it wrote. */
const FLEX_COLUMN = page([
  node("hero", "core/section", undefined, {
    slots: {
      children: [
        node(
          "stack",
          "core/box",
          { base: { base: column("48px") } },
          {
            slots: texts("stack"),
          }
        ),
        node(
          "narrow",
          "core/box",
          { base: { tablet: column({ $token: "space.section" }) } },
          { slots: texts("narrow") }
        ),
        node(
          "hovered",
          "core/box",
          { hover: { base: column("2rem") } },
          {
            slots: texts("hovered"),
          }
        ),
        node("shared", "core/box", undefined, {
          classes: ["c-spaced"],
          slots: texts("shared"),
        }),
        // A Grid with a gap, made a Stack on phones.
        node(
          "gridded",
          "core/box",
          {
            base: {
              base: { display: "grid", gap: "20px" },
              mobile: { display: "block" },
            },
          },
          { slots: texts("gridded") }
        ),
        // A Stack wearing a shared style that is a Grid with a gap.
        node(
          "worn-grid",
          "core/box",
          { base: { base: { display: "block" } } },
          {
            classes: ["c-grid"],
            slots: texts("worn-grid"),
          }
        ),
      ],
    },
  }),
]);

const FLEX_COLUMN_CONTEXT = {
  ...CONTEXT,
  blockBases: { "core/section": { base: { base: column("3rem") } } },
  namedClasses: [
    {
      id: "c-spaced",
      slug: "spaced",
      orderIndex: 0,
      styles: { base: { mobile: column("24px") } },
    },
    {
      id: "c-grid",
      slug: "grid",
      orderIndex: 1,
      styles: { base: { base: { display: "grid", gap: "20px" } } },
    },
  ],
} as unknown as StyleCompileContext;

describe("pages where no gap reaches block flow", () => {
  it("compile as before when they state no gap", () => {
    expect(compilePageCss(NO_GAP, NO_GAP_CONTEXT).css).toBe(before("no-gap"));
  });

  it("compile as before when every gap was stored with a flex column or a grid", () => {
    expect(compilePageCss(FLEX_COLUMN, FLEX_COLUMN_CONTEXT).css).toBe(
      before("flex-column")
    );
  });
});
