/**
 * A part that takes the root's `display` lays the block's children out, so
 * the space between them follows it: the compiler spaces the part's
 * children with the block's child gap, and switches their flow margin for
 * `gap` where a node, a shared style or a ★ look makes the part flex or grid.
 * The root's own children keep the space they had, and a block whose root
 * lays its children out itself compiles as it did.
 *
 * @module style/part-routing-layout.test
 */
import { describe, expect, it } from "vitest";

import type { BlockDocument, BlockNode } from "../document";
import { FIXTURE_BREAKPOINTS } from "../validation.fixtures";

import { compilePageCss, type StyleCompileContext } from "./compile-page";
import type { NamedClass } from "./named-class";
import {
  blockPartClassName,
  blockTypeClassName,
  CHILD_GAP_CLASS,
  nodeClassName,
  PAGE_ROOT_CLASS,
} from "./node-class";

const TYPE = "acme/fold";
/** A container that lays out its own children, beside it on a page. */
const BOX_TYPE = "acme/box";
const TYPE_CLASS = `.${blockTypeClassName(TYPE)}`;
const SHELL = `.${blockPartClassName(TYPE, "shell")}`;
const BODY = `.${blockPartClassName(TYPE, "body")}`;
const GAP = `.${CHILD_GAP_CLASS}`;
const ANCHOR = `.${PAGE_ROOT_CLASS}`;

/** The block's parts: its children laid out in the body, inside the shell. */
const ROUTED = {
  [TYPE]: {
    shell: {},
    body: {
      takesFromRoot: {
        properties: ["display", "flexDirection", "gap"],
        whenRootIs: ["shell"],
      },
    },
  },
} as unknown as StyleCompileContext["blockParts"];

/** The same parts with the body taking no `display`: the root lays out. */
const UNROUTED = {
  [TYPE]: {
    shell: {},
    body: {
      takesFromRoot: { properties: ["borderRadius"], whenRootIs: ["shell"] },
    },
  },
} as unknown as StyleCompileContext["blockParts"];

const row = { base: { base: { display: "flex", flexDirection: "row" } } };

const rowStyle = {
  id: "c-row",
  slug: "row",
  orderIndex: 0,
  styles: row,
} as unknown as NamedClass;

function compile(
  node: Partial<BlockNode>,
  ctx: Partial<StyleCompileContext> = {},
  others: Partial<BlockNode>[] = []
): string {
  const doc = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "n1", type: TYPE, version: 1, props: {}, ...node },
      ...others.map(each => ({ version: 1, props: {}, ...each })),
    ],
  } as unknown as BlockDocument;
  return compilePageCss(doc, {
    breakpoints: FIXTURE_BREAKPOINTS,
    blockParts: ROUTED,
    childGaps: { [TYPE]: "1rem", [BOX_TYPE]: "1rem" },
    namedClasses: [rowStyle],
    ...ctx,
  } as StyleCompileContext).css;
}

/** The rules whose selector is exactly `selector`, each as its body. */
function bodiesAt(css: string, selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(match => (match[1] ?? "").trim() === selector)
    .map(match => (match[2] ?? "").trim());
}

describe("a part that takes the root's display", () => {
  it("spaces the blocks it holds, and the root's own children as before", () => {
    const css = compile({});
    expect(
      bodiesAt(
        css,
        `${ANCHOR} :where(${TYPE_CLASS}${GAP} > * + *, ${TYPE_CLASS}${GAP}${SHELL} > ${BODY} > * + *, ${TYPE_CLASS}${GAP}${SHELL} > * + ${BODY} > :first-child)`
      )
    ).toEqual(["margin-block-start: 1rem"]);
    // And their gap, once the body is made a row.
    expect(
      bodiesAt(
        css,
        `${ANCHOR} :where(${TYPE_CLASS}, ${TYPE_CLASS}${SHELL} > ${BODY})`
      )
    ).toEqual(["gap: 1rem"]);
  });

  it("takes the flow margin off the body's blocks where the node makes it a row", () => {
    const node = `.${nodeClassName("n1")}`;
    const css = compile({ styles: row as never });
    expect(
      bodiesAt(
        css,
        `${ANCHOR} :where(${node}${GAP}:not(${SHELL}) > * + *, ${node}${GAP}${SHELL} > ${BODY} > * + *, ${node}${GAP}${SHELL} > * + ${BODY} > :first-child)`
      )
    ).toEqual(["margin-block-start: 0"]);
    // Not the root's own children: the title keeps its space above the body.
    expect(css).not.toContain(`:where(${node}${GAP} > * + *)`);
  });

  it("does the same where a shared style the node wears makes it a row", () => {
    const css = compile({ classes: [rowStyle.id] });
    const worn = `${TYPE_CLASS}${GAP}.nx-c-row`;
    expect(
      bodiesAt(
        css,
        `${ANCHOR} :where(${worn}:not(${SHELL}) > * + *, ${worn}${SHELL} > ${BODY} > * + *, ${worn}${SHELL} > * + ${BODY} > :first-child)`
      )
    ).toEqual(["margin-block-start: 0"]);
  });

  it("lays the body out as a row, and draws the root as the browser does", () => {
    const node = `.nx-pb-page.nx-pb-page .${nodeClassName("n1")}`;
    const css = compile({ styles: row as never });
    expect(bodiesAt(css, `${node}${SHELL} > ${BODY}`)).toEqual([
      "display: flex; flex-direction: row",
    ]);
    // The root shows, so a later tier's row undoes an earlier one's hiding.
    expect(bodiesAt(css, `${node}${SHELL}`)).toEqual(["display: revert"]);
    // The body's blocks are flagged as a row's items, as a Box's would be.
    expect(bodiesAt(css, `${node}${SHELL} > ${BODY} > *`)).toEqual([
      "--nx-sized-item: 1; --nx-column-flow: 0",
    ]);
  });

  it("routes the block's own defaults too, as its own look stores a row", () => {
    // A block type's defaults (its own look among them) are weightless, and
    // reach the body as a node's values do.
    const css = compile({}, { blockBases: { [TYPE]: row } as never });
    expect(
      bodiesAt(css, `${ANCHOR} :where(${TYPE_CLASS}${SHELL} > ${BODY})`)
    ).toEqual(["display: flex; flex-direction: row"]);
    expect(bodiesAt(css, `${ANCHOR} :where(${TYPE_CLASS}${SHELL})`)).toEqual([
      "display: revert",
    ]);
    expect(css).not.toContain(`:where(${TYPE_CLASS}) { display: flex`);
    // And the flow margin gives way there, the first block under the title too.
    expect(
      bodiesAt(
        css,
        `${ANCHOR} :where(${TYPE_CLASS}${GAP}:not(${SHELL}) > * + *, ${TYPE_CLASS}${GAP}${SHELL} > ${BODY} > * + *, ${TYPE_CLASS}${GAP}${SHELL} > * + ${BODY} > :first-child)`
      )
    ).toEqual(["margin-block-start: 0"]);
  });

  it("spaces the body's blocks inside a wrapper inside the root, as it reaches the body there", () => {
    // A body two wrappers deep (a frame inside the shell) takes the layout
    // there, so the child gap reaches its blocks there too.
    const FRAME = `.${blockPartClassName(TYPE, "frame")}`;
    const nested = {
      [TYPE]: {
        shell: {},
        frame: {},
        body: {
          takesFromRoot: {
            properties: ["display", "flexDirection", "gap"],
            whenRootIs: ["shell", "frame"],
          },
        },
      },
    } as unknown as StyleCompileContext["blockParts"];
    const css = compile({}, { blockParts: nested });
    const flow = [
      ...css.matchAll(/:where\(([^{]*)\) \{ margin-block-start: 1rem \}/g),
    ]
      .map(match => match[1] ?? "")
      .find(selector => selector.startsWith(`${TYPE_CLASS}${GAP} > * + *`));
    expect(flow).toContain(
      `${TYPE_CLASS}${GAP}${SHELL} > ${FRAME} > ${BODY} > * + *`
    );
    expect(flow).toContain(
      `${TYPE_CLASS}${GAP}${SHELL} > ${FRAME} > * + ${BODY} > :first-child`
    );
    // As the layout itself reaches the body there.
    expect(css).toContain(`${TYPE_CLASS}${SHELL} > ${FRAME} > ${BODY}`);
  });

  it("leaves a Box beside it on the page compiling as it would alone", () => {
    const box = { id: "b1", type: BOX_TYPE, styles: row as never };
    const own = `.${nodeClassName("b1")}`;
    const rulesOf = (css: string) =>
      [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
        .map(
          match => `${(match[1] ?? "").trim()} { ${(match[2] ?? "").trim()} }`
        )
        .filter(rule => rule.includes(own));
    const beside = rulesOf(compile({}, {}, [box]));
    const alone = rulesOf(compile({}, { blockParts: UNROUTED }, [box]));
    expect(beside).toEqual(alone);
    // Its display on its own root, and its children flagged as a row's.
    expect(beside).toContain(
      `.nx-pb-page.nx-pb-page ${own} { display: flex; flex-direction: row }`
    );
    expect(beside).toContain(
      `.nx-pb-page.nx-pb-page ${own} > * { --nx-sized-item: 1; --nx-column-flow: 0 }`
    );
  });

  it("keeps a shared style the block wears as heavy as one it doesn't", () => {
    // Worn by the block and by a Box, the row is split; another style worn
    // by the Box alone isn't. Their rules on the Box weigh the same, so the
    // library's order still decides between them.
    const css = compile({ classes: [rowStyle.id] }, {}, [
      { id: "b1", type: BOX_TYPE, classes: [rowStyle.id] },
    ]);
    expect(
      bodiesAt(css, `.nx-pb-page.nx-pb-page .nx-c-row:where(:not(${SHELL}))`)
    ).toEqual(["display: flex; flex-direction: row"]);
    expect(css).not.toContain(`.nx-pb-page.nx-pb-page .nx-c-row:not(`);
  });

  it("routes a shared style's row only where the block wears it", () => {
    const css = compile({}, {}, [
      { id: "b1", type: BOX_TYPE, classes: [rowStyle.id] },
    ]);
    // Worn by a Box alone: written on the Box as before, never split.
    expect(css).toContain(
      ".nx-pb-page .nx-c-row { display: flex; flex-direction: row }"
    );
    expect(css).not.toContain(`.nx-c-row:not(${SHELL})`);
  });

  it("hides all of the block, not only its body, where it is set to None", () => {
    const node = `.nx-pb-page.nx-pb-page .${nodeClassName("n1")}`;
    const css = compile({
      styles: { base: { base: { display: "none" } } } as never,
    });
    expect(bodiesAt(css, `${node}${SHELL}`)).toEqual(["display: none"]);
  });

  it("reads None however the validator accepts it spelled", () => {
    const node = `.nx-pb-page.nx-pb-page .${nodeClassName("n1")}`;
    for (const spelled of ["\\6e one", " NONE "]) {
      const css = compile({
        styles: { base: { base: { display: spelled } } } as never,
      });
      expect(bodiesAt(css, `${node}${SHELL}`), spelled).toEqual([
        "display: none",
      ]);
    }
  });

  it("leaves a block whose root lays out its children as it compiled", () => {
    const node = `.${nodeClassName("n1")}`;
    const css = compile({ styles: row as never }, { blockParts: UNROUTED });
    expect(
      bodiesAt(css, `${ANCHOR} :where(${TYPE_CLASS}${GAP} > * + *)`)
    ).toEqual(["margin-block-start: 1rem"]);
    expect(bodiesAt(css, `${ANCHOR} :where(${TYPE_CLASS})`)).toEqual([
      "gap: 1rem",
    ]);
    expect(bodiesAt(css, `${ANCHOR} :where(${node}${GAP} > * + *)`)).toEqual([
      "margin-block-start: 0",
    ]);
    expect(css).not.toContain(BODY.slice(1) + " >");
  });
});
