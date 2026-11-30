/**
 * What a write may store as a style property's value: one of its block's
 * block styles, or the block's own look. Judged against the site's styles,
 * for a page's copies and a component's variants alike, and only for what
 * the write newly sets: a value a stored form already held is kept, so
 * deleting a style never blocks somebody else's save.
 */
import { describe, expect, it } from "vitest";

import { inlineComponentInstances } from "./component-inline";
import { planDetach } from "./composition-planners";
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
} from "./document";
import { applyOps } from "./ops";
import {
  exposedValueFits,
  neededFor,
  placementValueIssues,
  variantStyleIssues,
} from "./placement-values";
import type { NamedClass } from "./style/named-class";

const style = (
  id: string,
  orderIndex: number,
  blockType?: string
): NamedClass => ({
  id,
  slug: id,
  orderIndex,
  styles: {},
  ...(blockType === undefined ? {} : { blockType }),
});

const LIBRARY: readonly NamedClass[] = [
  style("chip-dark", 1, "core/button"),
  style("chip-yellow", 2, "core/button"),
  style("section-dark", 3, "core/section"),
  style("rounded", 4),
];

const chip = (variants: ComponentDocument["variants"]): ComponentDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [
    {
      id: "button",
      type: "core/button",
      version: 1,
      props: { text: "News" },
      classes: ["chip-dark", "rounded"],
    },
  ],
  exposed: [
    {
      id: "look",
      label: "Style",
      nodeId: "button",
      propPath: "blockStyle",
      type: "style",
    },
    {
      id: "label",
      label: "Label",
      nodeId: "button",
      propPath: "text",
      type: "text",
    },
  ],
  ...(variants === undefined ? {} : { variants }),
});

const CHIP = chip({
  active: { label: "Active", overrides: { look: "chip-yellow" } },
});
const LOOKUP = new Map<string, BlockDocument>([["chip", CHIP]]);

const placed = (
  overrides: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): BlockNode => ({
  id: "p1",
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: { componentId: "chip", overrides, ...extra },
});

const page = (...nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

const problems = (
  doc: BlockDocument,
  stored: readonly unknown[] = [],
  /** The site's styles, or `null` for a write judged without them. */
  library: readonly NamedClass[] | null = LIBRARY
) =>
  placementValueIssues(doc, LOOKUP, stored, undefined, library ?? undefined).map(
    issue => issue.problem
  );

describe("a copy's style value", () => {
  it("takes one of its block's styles, or the block's own look", () => {
    expect(problems(page(placed({ look: "chip-yellow" })))).toEqual([]);
    expect(problems(page(placed({ look: "" })))).toEqual([]);
    expect(problems(page(placed({ look: { $unset: true } })))).toEqual([]);
  });

  it("refuses a new write of a style the site no longer has", () => {
    const issues = placementValueIssues(
      page(placed({ look: "chip-deleted" })),
      LOOKUP,
      [],
      undefined,
      LIBRARY
    );
    expect(issues).toEqual([
      expect.objectContaining({
        exposureId: "look",
        problem: "unknown-style",
        message:
          "Style names a block style this site no longer has. Choose one of the block's styles.",
      }),
    ]);
  });

  it("refuses a style bound to another block type, and a shared style", () => {
    expect(problems(page(placed({ look: "section-dark" })))).toEqual([
      "unknown-style",
    ]);
    expect(problems(page(placed({ look: "rounded" })))).toEqual([
      "unknown-style",
    ]);
  });

  it("refuses a value that isn't a string, by type, with or without the site's styles", () => {
    expect(problems(page(placed({ look: 3 })))).toEqual(["wrong-type"]);
    expect(problems(page(placed({ look: 3 })), [], null)).toEqual([
      "wrong-type",
    ]);
    expect(exposedValueFits({ type: "style" }, "chip-dark")).toBe(true);
    expect(neededFor({ type: "style" })).toBe(
      "needs one of its block's styles"
    );
  });

  it("keeps a value a stored form of the page already holds", () => {
    const stored = page(placed({ look: "chip-deleted" }));
    expect(problems(page(placed({ look: "chip-deleted" })), [stored])).toEqual(
      []
    );
  });

  it("judges only the string's type without the site's styles", () => {
    expect(problems(page(placed({ look: "chip-deleted" })), [], null)).toEqual(
      []
    );
  });

  it("leaves every other property's judgement as before", () => {
    expect(problems(page(placed({ label: 1 })))).toEqual(["wrong-type"]);
    expect(problems(page(placed({ label: "Sport" })))).toEqual([]);
  });
});

describe("a variant's style value", () => {
  it("refuses a new write of a style the block can't wear", () => {
    expect(
      variantStyleIssues(
        chip({ active: { label: "Active", overrides: { look: "gone" } } }),
        LIBRARY
      )
    ).toEqual([
      {
        variant: "active",
        exposureId: "look",
        message:
          "Style names a block style this site no longer has. Choose one of the block's styles.",
      },
    ]);
    expect(
      variantStyleIssues(
        chip({
          active: { label: "Active", overrides: { look: "section-dark" } },
        }),
        LIBRARY
      ).map(issue => issue.exposureId)
    ).toEqual(["look"]);
  });

  it("accepts one of the block's styles and the block's own look", () => {
    expect(variantStyleIssues(CHIP, LIBRARY)).toEqual([]);
    expect(
      variantStyleIssues(
        chip({ plain: { label: "Plain", overrides: { look: "" } } }),
        LIBRARY
      )
    ).toEqual([]);
  });

  it("keeps a value a stored form of the component already holds", () => {
    const stale = chip({
      active: { label: "Active", overrides: { look: "gone" } },
    });
    expect(variantStyleIssues(stale, LIBRARY, [stale])).toEqual([]);
    // Moved to another variant, it is a new write.
    const moved = chip({
      other: { label: "Other", overrides: { look: "gone" } },
    });
    expect(variantStyleIssues(moved, LIBRARY, [stale])).toHaveLength(1);
  });
});

describe("detaching a copy", () => {
  const anyParent = { parentsOf: () => undefined };

  function detachedClasses(
    library: readonly NamedClass[] | undefined
  ): string[] | undefined {
    const doc = page(placed({}, { variant: "active" }));
    const plan = planDetach(
      doc,
      "p1",
      LOOKUP,
      anyParent,
      undefined,
      library
    );
    if (plan.pageOps === undefined) {
      throw new Error(`refused: ${String(plan.problem)}`);
    }
    return applyOps(doc, plan.pageOps).document.nodes[0]?.classes;
  }

  it("keeps the block style the copy wore, and its shared style", () => {
    expect(detachedClasses(LIBRARY)).toEqual(["chip-yellow", "rounded"]);
  });

  it("takes the component's style without the site's styles", () => {
    expect(detachedClasses(undefined)).toEqual(["chip-dark", "rounded"]);
  });
});

describe("deleting the component, which turns its copies into blocks", () => {
  const anyParent = { parentsOf: () => undefined };
  const noBlocks = { get: () => undefined };

  function convertedClasses(
    library: readonly NamedClass[] | undefined
  ): (string[] | undefined)[] {
    const result = inlineComponentInstances(
      page(placed({}), { ...placed({}, { variant: "active" }), id: "p2" }),
      "chip",
      LOOKUP,
      anyParent,
      noBlocks,
      undefined,
      library
    );
    if (result.problem !== undefined) {
      throw new Error(`refused: ${String(result.problem)}`);
    }
    return result.document.nodes.map(node => node.classes);
  }

  it("keeps each copy's block style", () => {
    expect(convertedClasses(LIBRARY)).toEqual([
      ["chip-dark", "rounded"],
      ["chip-yellow", "rounded"],
    ]);
  });

  it("takes the component's style without the site's styles", () => {
    expect(convertedClasses(undefined)).toEqual([
      ["chip-dark", "rounded"],
      ["chip-dark", "rounded"],
    ]);
  });
});
