/**
 * A Menu's styles saved as a style of their own and put on a second Menu,
 * as any block's are: its links' colors, its dropdown's and its phone
 * menu's carry with it, and both Menus draw them.
 */
import {
  clearBlocks,
  compilePageCss,
  nodeClassName,
  registerBlocks,
  STYLE_CATALOG,
  type BlockDocument,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  planSaveAsSharedStyle,
  saveAsSharedStyleRefusal,
} from "../../styles/shared-style-target";

beforeEach(async () => {
  const { menu } = await import("@nextlyhq/blocks-react/blocks");
  registerBlocks([menu] as never, { source: "menu-block-style-test" });
});

afterEach(clearBlocks);

/** A Menu's own look: its links' colors, its dropdown's background, its panel's. */
const STYLED: NodeStyles = {
  base: {
    base: {
      menuLinkColor: "#123456",
      menuLinkHoverColor: "#654321",
      menuDropdownBackground: "#fafafa",
      menuPanelBackground: "#101010",
    },
  },
};

const links = [{ id: "home", label: "Home", href: "/" }];

/** A site with no screen sizes of its own: every value at every width. */
const NO_SIZES = { viewport: [], container: [] };

function page(
  first: Record<string, unknown>,
  second: Record<string, unknown> = {}
) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "core/menu", version: 1, props: { links }, ...first },
      { id: "b", type: "core/menu", version: 1, props: { links }, ...second },
    ],
  } as unknown as BlockDocument;
}

/** The ops applied to a document, as the editor applies them. */
function applied(
  document: BlockDocument,
  ops: readonly unknown[]
): BlockDocument {
  const nodes = document.nodes.map(node => {
    let next: Record<string, unknown> = { ...node };
    for (const op of ops as {
      id: string;
      patch: Record<string, unknown>;
      unset?: string[];
    }[]) {
      if (op.id !== node.id) continue;
      next = { ...next, ...op.patch };
      for (const field of op.unset ?? []) delete next[field];
    }
    return next;
  });
  return { ...document, nodes } as unknown as BlockDocument;
}

/**
 * A value for every row of the `menu` group, read from the catalog so a row
 * added later is carried too: each a value of its own shape, and the
 * custom property and words it compiles to.
 */
function everyMenuValue(): {
  readonly values: Record<string, unknown>;
  readonly expected: string[];
} {
  const values: Record<string, unknown> = {};
  const expected: string[] = [];
  STYLE_CATALOG.filter(row => row.group === "menu").forEach((row, at) => {
    const leaf = row.shape.kind === "union" ? row.shape.of[0] : row.shape;
    if (leaf === undefined || !("cssProperty" in leaf)) {
      throw new Error(`no value written for ${row.property}`);
    }
    const value =
      leaf.kind === "color"
        ? `#1234${String(at).padStart(2, "0")}`
        : leaf.kind === "dimension"
          ? `${String(at + 1)}px`
          : leaf.kind === "keyword"
            ? (leaf.values.at(-1) ?? "")
            : "0 1px 2px #000000";
    values[row.property] = value;
    expected.push(`${leaf.cssProperty}: ${value}`);
  });
  return { values, expected };
}

describe("a Menu's styles, saved and put on another Menu", () => {
  it("may be saved, as any block's look", () => {
    expect(
      saveAsSharedStyleRefusal(page({ styles: STYLED }), "a", {
        library: [],
        mayChange: true,
      })
    ).toBeUndefined();
  });

  it("carries the Menu's parts to both Menus", () => {
    const plan = planSaveAsSharedStyle(
      page({ styles: STYLED }),
      "a",
      "Header links",
      { library: [], mayChange: true },
      undefined,
      () => "c-header-links"
    );
    if (!plan.ok) throw new Error(plan.reason);
    // The second Menu wears it too.
    const after = applied(applied(page({ styles: STYLED }), plan.ops), [
      { id: "b", patch: { classes: ["c-header-links"] } },
    ]);
    const { css, classes } = compilePageCss(after, {
      breakpoints: NO_SIZES,
      namedClasses: [plan.entry],
    });
    const rule = css.slice(css.indexOf(".nx-c-header-links"));
    expect(rule).toContain("--nx-pb-menu-link-color: #123456");
    expect(rule).toContain("--nx-pb-menu-link-hover-color: #654321");
    expect(rule).toContain("--nx-pb-menu-dropdown-background: #fafafa");
    expect(rule).toContain("--nx-pb-menu-panel-background: #101010");
    for (const id of ["a", "b"]) {
      expect(classes.get(id)?.split(" ")).toContain("nx-c-header-links");
    }
    // Nothing of the first Menu's own is left to win over the style.
    expect(css).not.toContain(nodeClassName("a"));
  });
});

describe("every value of a Menu's own Style", () => {
  it("carries to the saved style: its links in each state, the current link and area, the dropdown, ☰ and the phone menu", () => {
    const { values, expected } = everyMenuValue();
    // Every part a Menu styles, link states and the phone panel among them.
    expect(Object.keys(values)).toEqual(
      expect.arrayContaining([
        "menuLinkHoverColor",
        "menuLinkFocusBackground",
        "menuLinkPressedColor",
        "menuCurrentWeight",
        "menuAreaBackground",
        "menuAreaWeight",
        "menuDropdownShadow",
        "menuButtonPadding",
        "menuPanelColor",
        "menuPanelBackground",
        "menuPanelPadding",
      ])
    );
    const styled = { base: { base: values } } as NodeStyles;
    const plan = planSaveAsSharedStyle(
      page({ styles: styled }),
      "a",
      "Every part",
      { library: [], mayChange: true },
      undefined,
      () => "c-every-part"
    );
    if (!plan.ok) throw new Error(plan.reason);
    const after = applied(applied(page({ styles: styled }), plan.ops), [
      { id: "b", patch: { classes: ["c-every-part"] } },
    ]);
    const { css } = compilePageCss(after, {
      breakpoints: NO_SIZES,
      namedClasses: [plan.entry],
    });
    const rule = css.slice(css.indexOf(".nx-c-every-part"));
    for (const declaration of expected) expect(rule).toContain(declaration);
  });
});
