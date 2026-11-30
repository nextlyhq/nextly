/**
 * Every core block shows its family's standard Style groups, and only those,
 * in the panel's order, with the rows the agreed table puts up front: read
 * from the inspection and arrangement the Style tab draws, for a newly added
 * block on the canvas.
 *
 * The families are read from what a block supports (and, for a line, from
 * whether it draws a picture), so the last cases hold made-up plugin blocks to
 * the same rules through their own `supports`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  getStyleProperty,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { arrangeCssProperties } from "./inspector/style-inspector/css-properties";
import { inspectStyle } from "./inspector/style-inspector/style-inspector";
import {
  CORE_BLOCK_FAMILIES,
  groupsToday,
  NOT_BUILT_YET,
  standardGroupsOf,
  type ShownGroup,
} from "./standard-style-groups.fixture";

afterEach(() => clearBlocks());

/** The element each block draws where it isn't a box, as the canvas reads it. */
const DRAWN: Readonly<Record<string, string>> = {
  "core/image": "img",
  "core/embed": "iframe",
  "core/divider": "hr",
};

/**
 * Whether a row has an effect only on a picture (an image's fit and focal
 * point), by the engine's catalog: listed only where the block draws one.
 */
function onlyOnPictures(property: string): boolean {
  const when = getStyleProperty(property)?.appliesWhen ?? [];
  return when.length > 0 && when.every(each => each === "replaced");
}

/** How the block is read: on the canvas (what it draws known), or not yet. */
interface Reading {
  /** The element the canvas reads it drawing; none before it reads. */
  readonly tag?: string;
  readonly state?: StyleState;
}

/** A page holding one newly added block of a type. */
function pageWith(type: string, version = 1): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "a", type, version, props: {} } as BlockNode],
  };
}

/** The groups the Style tab draws for a new block, and each one's rows. */
function shownGroups(type: string, reading: Reading = {}): ShownGroup[] {
  const media = reading.tag === "img" || reading.tag === "iframe";
  const inspection = inspectStyle(pageWith(type), "a", {
    ...(reading.state === undefined ? {} : { state: reading.state }),
    ...(reading.tag === undefined
      ? {}
      : {
          media,
          // Read as the canvas reads it: nothing traced but the element.
          cascade: { trace: [], subject: { nodeId: "a", tag: reading.tag } },
        }),
  });
  if (inspection === null) throw new Error(`${type} is not inspectable`);
  const { sections } = arrangeCssProperties(inspection.sections, {
    blockType: type,
  });
  return sections.map(section => {
    const behind = section.properties.filter(
      each => each.folded === "reveal" && !each.set
    );
    return {
      group: section.label,
      rows: section.properties
        .filter(each => !behind.includes(each))
        .filter(each => each.applies || !onlyOnPictures(each.property))
        .map(each => each.property),
      ...(behind.length === 0
        ? {}
        : { behindButton: behind.map(each => each.property) }),
    };
  });
}

/** A core block as the canvas draws it. */
function onCanvas(type: string, state?: StyleState): ShownGroup[] {
  return shownGroups(type, {
    tag: DRAWN[type] ?? "div",
    ...(state === undefined ? {} : { state }),
  });
}

/** Every row a block shows up front or behind a button, in one list. */
function rowsOf(groups: readonly ShownGroup[]): string[] {
  return groups.flatMap(each => [...each.rows, ...(each.behindButton ?? [])]);
}

describe("the standard Style groups of the core blocks", () => {
  beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

  it("cover all 24 core blocks, each given a family", () => {
    expect(coreBlocks).toHaveLength(24);
    expect(coreBlocks.map(block => block.name)).toEqual(
      Object.keys(CORE_BLOCK_FAMILIES)
    );
  });

  it.each(coreBlocks.map(block => block.name))(
    "%s shows its family's groups and rows",
    name => {
      expect(onCanvas(name)).toEqual(groupsToday(name));
    }
  );

  it("fails on a difference: a Divider given a Text group is caught", () => {
    const wrong = [
      ...groupsToday("core/divider"),
      { group: "Text", rows: ["color"] },
    ];
    expect(onCanvas("core/divider")).not.toEqual(wrong);
    // And a row moved up front where it isn't.
    const radius = groupsToday("core/divider").map(each =>
      each.group === "Border"
        ? { ...each, rows: ["border", "borderRadius"] }
        : each
    );
    expect(onCanvas("core/divider")).not.toEqual(radius);
  });

  it("lists, as not built yet, only what really isn't there today", () => {
    for (const entry of NOT_BUILT_YET) {
      for (const block of entry.blocks) {
        const shown = onCanvas(block).find(each => each.group === entry.group);
        const missing = entry.rows.filter(
          row => !(entry.behindButtonUntilThen ?? []).includes(row)
        );
        for (const row of missing) {
          expect(
            shown?.rows ?? [],
            `${block}: "${entry.change}" is built; remove it from NOT_BUILT_YET`
          ).not.toContain(row);
        }
        // Each one is part of the agreed table it waits for.
        expect(
          rowsOf(standardGroupsOf(block).filter(g => g.group === entry.group))
        ).toEqual(expect.arrayContaining([...entry.rows]));
      }
    }
  });

  it("offers Shadow on every block with a box: each with a Border but the line", () => {
    const boxes = coreBlocks
      .map(block => block.name)
      .filter(name => CORE_BLOCK_FAMILIES[name] !== "divider")
      .filter(name => rowsOf(onCanvas(name)).includes("border"));
    // Every block but the Divider and the Spacer has a Border.
    expect(boxes).toHaveLength(22);
    const withoutShadow = boxes.filter(
      name => !rowsOf(onCanvas(name)).includes("boxShadow")
    );
    expect(withoutShadow).toEqual([]);
    // A line has a Border and casts no shadow.
    expect(rowsOf(onCanvas("core/divider"))).toContain("border");
    expect(rowsOf(onCanvas("core/divider"))).not.toContain("boxShadow");
  });

  it("offers Position on every core block but the Spacer", () => {
    const withoutPosition = coreBlocks
      .map(block => block.name)
      .filter(name => !rowsOf(onCanvas(name)).includes("position"));
    expect(withoutPosition).toEqual(["core/spacer"]);
  });

  it("gives a Divider and a Spacer no Text and no Background", () => {
    for (const block of ["core/divider", "core/spacer"]) {
      const groups = onCanvas(block).map(each => each.group);
      expect(groups).not.toContain("Text");
      expect(groups).not.toContain("Background");
    }
  });

  it("reads a Divider as a line, whose Width offers Fill and Fixed, Fill by default", () => {
    // The family "Inside its parent" draws a line's Width by: no Fit, and
    // Fill while its block defaults draw it across its parent.
    const familyOf = (type: string, tag?: string) =>
      inspectStyle(pageWith(type), "a", {
        ...(tag === undefined
          ? {}
          : { cascade: { trace: [], subject: { nodeId: "a", tag } } }),
      })?.family;
    expect(familyOf("core/divider", "hr")).toBe("line");
    // Not a line before the canvas reads what it draws, nor any other block.
    expect(familyOf("core/divider")).toBeUndefined();
    expect(familyOf("core/button", "a")).toBe("content");
    expect(familyOf("core/spacer", "div")).toBe("space");
  });

  it("gives a Divider no outline even while its Focus state is edited", () => {
    expect(rowsOf(onCanvas("core/divider", "focus"))).not.toContain("outline");
    // The positive control: a Button's focus ring is there to set.
    expect(rowsOf(onCanvas("core/button", "focus"))).toContain("outline");
  });

  it("keeps an Embed's corner radius and focus outline, which draws a picture", () => {
    expect(rowsOf(onCanvas("core/embed"))).toContain("borderRadius");
    expect(rowsOf(onCanvas("core/embed", "focus"))).toContain("outline");
  });

  it("keeps an Embed's corner radius while it has no link and draws a placeholder", () => {
    expect(rowsOf(shownGroups("core/embed", { tag: "div" }))).toContain(
      "borderRadius"
    );
  });

  it("shows a Divider everything before the canvas has read what it draws", () => {
    // Not yet known to be a line (and in a block-style editor, which has no
    // canvas): every row shows, as it did before.
    expect(rowsOf(shownGroups("core/divider"))).toContain("borderRadius");
    expect(rowsOf(shownGroups("core/divider", { state: "focus" }))).toContain(
      "outline"
    );
  });
});

describe("a row a family keeps out of view, once it holds a value", () => {
  beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

  /** Where a Divider holding a corner radius draws it. */
  function radiusOf(
    added?: ReadonlySet<string>,
    state: StyleState = "base",
    holds = true,
    kept?: ReadonlySet<string>
  ) {
    const document: BlockDocument = {
      ...pageWith("core/divider"),
      nodes: [
        {
          id: "a",
          type: "core/divider",
          version: 1,
          props: {},
          ...(holds
            ? { styles: { base: { base: { borderRadius: "8px" } } } }
            : {}),
        } as BlockNode,
      ],
    };
    const inspection = inspectStyle(document, "a", {
      media: false,
      state,
      cascade: { trace: [], subject: { nodeId: "a", tag: "hr" } },
    });
    const arranged = arrangeCssProperties(inspection?.sections ?? [], {
      blockType: "core/divider",
      added,
      kept,
    });
    return {
      inBorder: arranged.sections
        .find(each => each.key === "border")
        ?.properties.some(each => each.property === "borderRadius"),
      inCssProperties: arranged.extras.some(each => each.id === "borderRadius"),
    };
  }

  it("is drawn in its own group", () => {
    expect(radiusOf()).toEqual({ inBorder: true, inCssProperties: false });
  });

  it("is drawn in its group while another state is edited", () => {
    // The radius is at the base state; the Hover state shows it inherited.
    expect(radiusOf(undefined, "hover")).toEqual({
      inBorder: true,
      inCssProperties: false,
    });
  });

  it("stays in its group once cleared, while the block stays selected", () => {
    expect(
      radiusOf(undefined, "base", false, new Set(["borderRadius"]))
    ).toEqual({ inBorder: true, inCssProperties: false });
    // And without having been drawn there, it is one to add.
    expect(radiusOf(undefined, "base", false)).toEqual({
      inBorder: false,
      inCssProperties: true,
    });
  });

  it("stays in CSS properties while the author who added it there sets it", () => {
    // So it doesn't jump into Border mid-edit.
    expect(radiusOf(new Set(["borderRadius"]))).toEqual({
      inBorder: false,
      inCssProperties: true,
    });
  });
});

describe("a plugin block's groups, from its own supports", () => {
  beforeEach(() =>
    registerBlocks(
      [
        plugin("acme/rule", { border: true, spacing: true }),
        plugin("acme/badge", { background: true, spacing: true }),
        plugin("acme/gap", { spacing: true, dimensions: true }),
        plugin("acme/panel", { layout: true, background: true }),
      ] as never,
      { source: "standard-style-groups-test" }
    )
  );

  it("treats a block with Border but no Text or Background, drawing a rule, as a line", () => {
    const border = shownGroups("acme/rule", { tag: "hr" }).find(
      each => each.group === "Border"
    );
    expect(border?.rows).toEqual(["border"]);
    // Drawing a picture, the same supports make it a box like an Embed.
    expect(rowsOf(shownGroups("acme/rule", { tag: "iframe" }))).toContain(
      "borderRadius"
    );
  });

  it('keeps a background image behind "+ Image" on a block holding no blocks', () => {
    expect(
      shownGroups("acme/badge", { tag: "span" }).find(
        each => each.group === "Background"
      )
    ).toEqual({
      group: "Background",
      rows: ["backgroundColor", "backgroundGradient"],
      behindButton: ["background"],
    });
    // A badge isn't empty space: its padding stays up front.
    expect(rowsOf(shownGroups("acme/badge", { tag: "span" }))).toContain(
      "padding"
    );
  });

  it("shows only margin in the Spacing of a block that is only space", () => {
    expect(
      shownGroups("acme/gap", { tag: "div" }).find(
        each => each.group === "Spacing"
      )?.rows
    ).toEqual(["margin"]);
  });

  it("shows a container's background image up front", () => {
    expect(
      shownGroups("acme/panel", { tag: "div" }).find(
        each => each.group === "Background"
      )
    ).toEqual({
      group: "Background",
      rows: ["backgroundColor", "background", "backgroundGradient"],
    });
  });
});

/** A made-up plugin block offering these groups and no props. */
function plugin(name: string, supports: Record<string, boolean>): unknown {
  return {
    name,
    version: 1,
    description: name,
    example: { props: {} },
    props: {},
    supports,
    render: () => null,
  };
}
