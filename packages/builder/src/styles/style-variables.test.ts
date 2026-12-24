/**
 * What a field offers from the site's variables: which typed word names one,
 * the hint that says one may be chosen, and the sample a list draws.
 *
 * The leaves come from `STYLE_CATALOG` rather than being written here, so a
 * catalog change to which token kinds a property takes reaches these tests.
 *
 * @module style-variables.test
 */
import {
  STYLE_CATALOG,
  type SiteTokenSet,
  type StyleLeaf,
  type UnionShape,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { foldedLeaf, variablesFor, type SiteVariable } from "./style-colour";
import {
  lengthInPx,
  spacingUseOf,
  suitsField,
  tokenForTypedName,
  valuesForField,
  variableValueText,
  variableValueTitle,
  variableSample,
} from "./style-variables";

interface CatalogEntry {
  readonly property: string;
  readonly shape: Record<string, unknown>;
}

const shapeOf = (property: string): Record<string, unknown> => {
  const found = (STYLE_CATALOG as unknown as readonly CatalogEntry[]).find(
    candidate => candidate.property === property
  );
  if (found === undefined) throw new Error(`no catalog entry for ${property}`);
  return found.shape;
};

const FONT_SIZE = shapeOf("fontSize") as unknown as StyleLeaf;
const COLOR = shapeOf("color") as unknown as StyleLeaf;
const BOX_SHADOW = shapeOf("boxShadow") as unknown as StyleLeaf;
const OPACITY = shapeOf("opacity") as unknown as StyleLeaf;
/** The length arm of `lineHeight`, where a line-height variable is taken. */
const LINE_HEIGHT = (shapeOf("lineHeight").of as StyleLeaf[])[1] as StyleLeaf;
const PADDING_START = (shapeOf("padding").sides as Record<string, StyleLeaf>)
  .blockStart as StyleLeaf;
const GAP = shapeOf("gap") as unknown as StyleLeaf;
const MARGIN_START = (shapeOf("margin").sides as Record<string, StyleLeaf>)
  .blockStart as StyleLeaf;
/** The single-radius arm of `borderRadius`. */
const RADIUS = (shapeOf("borderRadius").of as StyleLeaf[])[0] as StyleLeaf;
const WIDTH = shapeOf("width") as unknown as StyleLeaf;

/**
 * A type size and its line height under ONE name, as Design adds them, so a
 * matcher that ignores which property a type-scale variable is made for
 * answers ambiguously, or with the wrong one.
 */
const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "font-size.display", kind: "dimension", values: { light: "48px" } },
    {
      name: "line-height.display",
      kind: "dimension",
      values: { light: "56px" },
    },
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
    {
      id: "space.lg",
      name: "spacing.large",
      label: "Roomy",
      kind: "dimension",
      values: { light: "2rem" },
    },
    { name: "radius.card", kind: "dimension", values: { light: "12px" } },
    { name: "color.ink", kind: "color", values: { light: "#111111" } },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px #0003" },
    },
  ],
};

describe("a typed variable name", () => {
  it("picks the type size in a font size field, not its line height", () => {
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "Display")).toBe(
      "font-size.display"
    );
  });

  it("picks the line height of that name in a line height field", () => {
    expect(tokenForTypedName(LINE_HEIGHT, TOKENS, "Display")).toBe(
      "line-height.display"
    );
  });

  it("matches the name whatever its case, and around spaces", () => {
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "  dISPLAY ")).toBe(
      "font-size.display"
    );
  });

  it("matches a variable's code name too", () => {
    expect(tokenForTypedName(PADDING_START, TOKENS, "space.sm")).toBe(
      "space.sm"
    );
  });

  it("stores a renamed variable by its identity, matched by its label", () => {
    // The label is what the author reads, the identity what a reference must
    // hold: matching "Roomy" and storing the label or the name would compile to
    // a custom property nothing declares.
    expect(tokenForTypedName(PADDING_START, TOKENS, "roomy")).toBe("space.lg");
  });

  it("names a colour variable in a colour field", () => {
    // The engine's default set has `color.text`, read as "Text".
    expect(tokenForTypedName(COLOR, TOKENS, "Text")).toBe("color.text");
    expect(tokenForTypedName(COLOR, TOKENS, "ink")).toBe("color.ink");
  });

  it("names nothing for a word no variable of the leaf's kinds carries", () => {
    // A colour variable's name typed into a length is still a literal, which
    // the catalog then refuses in its own words.
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "Ink")).toBeUndefined();
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "Huge")).toBeUndefined();
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "16px")).toBeUndefined();
    expect(tokenForTypedName(FONT_SIZE, TOKENS, "")).toBeUndefined();
  });

  it("names nothing when the host supplied no variables", () => {
    expect(tokenForTypedName(FONT_SIZE, undefined, "Display")).toBeUndefined();
  });
});

describe("what a field's list offers: its own family", () => {
  const names = (leaf: StyleLeaf): string[] =>
    variablesFor(leaf, TOKENS).map(token => token.name);

  it("offers a font size the type sizes alone", () => {
    // The site's own and the engine's built-in heading sizes.
    expect(names(FONT_SIZE)).toEqual([
      "font-size.h1",
      "font-size.h2",
      "font-size.h3",
      "font-size.h4",
      "font-size.h5",
      "font-size.h6",
      "font-size.small",
      "font-size.display",
    ]);
  });

  it("offers a line height the line heights alone", () => {
    expect(names(LINE_HEIGHT)).toEqual(["line-height.display"]);
  });

  // Judged by family rather than by the whole list, since the engine's own
  // defaults (`space.4` and the rest) come along with every site.
  const SPACING = /^(space|spacing|gap)\./;

  it("offers margin, padding and gap the spacing steps alone", () => {
    for (const leaf of [PADDING_START, GAP]) {
      expect(names(leaf)).toEqual(
        expect.arrayContaining(["space.4", "space.sm", "spacing.large"])
      );
      expect(names(leaf).every(name => SPACING.test(name))).toBe(true);
    }
  });

  it("offers a radius the radii alone", () => {
    expect(names(RADIUS)).toContain("radius.card");
    expect(names(RADIUS).every(name => name.startsWith("radius."))).toBe(true);
  });

  it("offers a width the content widths alone, and a height nothing", () => {
    expect(names(WIDTH)).toEqual(["content.width"]);
    expect(names(shapeOf("height") as unknown as StyleLeaf)).toEqual([]);
  });

  it("offers what says it is a width to widths alone, whatever its name", () => {
    const tokens: SiteTokenSet = {
      tokens: [
        {
          name: "space.article",
          kind: "dimension",
          values: { light: "720px" },
          purpose: "width",
        },
      ],
    };
    const offered = (leaf: StyleLeaf): string[] =>
      variablesFor(leaf, tokens).map(variable => variable.name);
    expect(offered(WIDTH)).toContain("space.article");
    expect(offered(PADDING_START)).not.toContain("space.article");
    expect(offered(GAP)).not.toContain("space.article");
  });

  it("offers a field nothing where the site has none of its kinds", () => {
    // No number variable anywhere, the engine's defaults included.
    expect(names(OPACITY)).toEqual([]);
  });
});

describe("a variable's sample", () => {
  const at = (name: string) => {
    const found = [
      ...variablesFor(FONT_SIZE, TOKENS),
      ...variablesFor(PADDING_START, TOKENS),
      ...variablesFor(WIDTH, TOKENS),
      ...variablesFor(BOX_SHADOW, TOKENS),
    ].find(token => token.name === name);
    if (found === undefined) throw new Error(`not offered: ${name}`);
    return found;
  };
  const sample = (name: string) => variableSample(at(name));

  it("draws a type size as its name at that size, capped to fit a row", () => {
    expect(sample("font-size.display")).toEqual({ kind: "type", px: 28 });
  });

  it("draws a length as a bar as wide as it is, capped", () => {
    expect(sample("space.sm")).toEqual({ kind: "bar", px: 8 });
    // 2rem is 32px at the browser's default root size.
    expect(sample("spacing.large")).toEqual({ kind: "bar", px: 32 });
    // Far longer than a row has room for.
    expect(variableSample({ ...at("spacing.large"), value: "120px" })).toEqual({
      kind: "bar",
      px: 64,
    });
  });

  it("draws a width as its share of the desktop screen, so widths tell apart", () => {
    const width = (value: string) =>
      variableSample({ ...at("content.width"), value });
    // The engine's default, 72rem: 1152 of the desktop preview's 1280px.
    expect(sample("content.width")).toEqual({ kind: "bar", px: 58 });
    expect(width("960px")).toEqual({ kind: "bar", px: 48 });
    expect(width("720px")).toEqual({ kind: "bar", px: 36 });
    // The whole bar for one as wide as the screen, or wider.
    expect(width("1280px")).toEqual({ kind: "bar", px: 64 });
    expect(width("120rem")).toEqual({ kind: "bar", px: 64 });
    // By what it says it is for, whatever its name.
    expect(
      variableSample({
        ...at("spacing.large"),
        value: "720px",
        purpose: "width",
      })
    ).toEqual({ kind: "bar", px: 36 });
    // One that changes with the page has no one size, as any other length.
    expect(width("clamp(20rem, 50vw, 60rem)")).toEqual({ kind: "fluid" });
  });

  it("draws a shadow as itself", () => {
    expect(sample("shadow.soft")).toEqual({
      kind: "shadow",
      value: "0 1px 2px #0003",
    });
  });

  it("reads px, rem and em, and nothing it cannot measure", () => {
    expect(lengthInPx("12px")).toBe(12);
    expect(lengthInPx("1.5rem")).toBe(24);
    expect(lengthInPx("-0.5em")).toBe(-8);
    expect(lengthInPx("0")).toBe(0);
    expect(lengthInPx("50%")).toBeUndefined();
    expect(lengthInPx("clamp(1rem, 2vw, 3rem)")).toBeUndefined();
  });
});

describe("what a field offers: only what it accepts", () => {
  /**
   * Each variable's KIND fits the fields below; what separates them is the
   * VALUE: padding refuses a negative length, margin takes one, and opacity
   * stops at 1. A filter by kind and family alone offers all of them.
   */
  const VALUES: SiteTokenSet = {
    tokens: [
      { name: "space.pull", kind: "dimension", values: { light: "-8px" } },
      {
        name: "space.fluid",
        kind: "dimension",
        values: { light: "calc(1rem + 2vw)" },
      },
      { name: "number.half", kind: "number", values: { light: "0.5" } },
      { name: "number.lots", kind: "number", values: { light: "1.5" } },
    ],
  };
  const offered = (leaf: StyleLeaf): string[] =>
    variablesFor(leaf, VALUES).map(token => token.name);

  it("offers a negative length to margin and not to padding", () => {
    expect(offered(MARGIN_START)).toContain("space.pull");
    expect(offered(PADDING_START)).not.toContain("space.pull");
  });

  it("offers opacity only numbers it accepts", () => {
    expect(offered(OPACITY)).toContain("number.half");
    expect(offered(OPACITY)).not.toContain("number.lots");
  });

  it("keeps a value it cannot judge here, such as calc()", () => {
    expect(offered(PADDING_START)).toContain("space.fluid");
  });

  it("does not take a refused variable's name as typed", () => {
    expect(tokenForTypedName(PADDING_START, VALUES, "pull")).toBeUndefined();
    expect(tokenForTypedName(MARGIN_START, VALUES, "pull")).toBe("space.pull");
  });
});

describe("a fluid variable", () => {
  const FLUID: SiteTokenSet = {
    tokens: [
      {
        name: "space.gutter-fluid",
        kind: "dimension",
        values: { light: "clamp(1rem, 4vw, 3rem)" },
      },
    ],
  };
  const fluid = () => {
    const found = variablesFor(PADDING_START, FLUID).find(
      token => token.name === "space.gutter-fluid"
    );
    if (found === undefined) throw new Error("not offered");
    return found;
  };

  it("is drawn as a fluid bar, having no one length to scale to", () => {
    expect(variableSample(fluid())).toEqual({ kind: "fluid" });
  });

  it("reads by its two ends in a list, where its whole value would not fit", () => {
    expect(variableValueText(fluid())).toBe("16 → 48 px");
    const [one] = variablesFor(PADDING_START, TOKENS).filter(
      token => token.name === "space.sm"
    );
    expect(one === undefined ? "" : variableValueText(one)).toBe("8px");
  });
});

describe("a folded field judges each variable by the form it fits", () => {
  // The two forms of each folded property, as the catalog declares them.
  const arms = (property: string): StyleLeaf[] =>
    shapeOf(property).of as StyleLeaf[];
  // The catalog's union for a folded property, as the inspector passes it.
  const unionOf = (property: string): UnionShape => {
    const shape = STYLE_CATALOG.find(
      entry => entry.property === property
    )?.shape;
    if (shape?.kind !== "union") throw new Error(`${property} is no union`);
    return shape;
  };
  const VALUES: SiteTokenSet = {
    tokens: [
      { name: "weight.heavy", kind: "number", values: { light: "700" } },
      { name: "weight.over", kind: "number", values: { light: "1500" } },
      { name: "weight.bold", kind: "fontWeight", values: { light: "bold" } },
      {
        name: "weight.lighter",
        kind: "fontWeight",
        values: { light: "lighter" },
      },
      { name: "weight.wrong", kind: "fontWeight", values: { light: "heavy" } },
      {
        name: "line-height.loose",
        kind: "dimension",
        values: { light: "32px" },
      },
      {
        name: "line-height.under",
        kind: "dimension",
        values: { light: "-8px" },
      },
    ],
  };
  const offered = (leaf: StyleLeaf): string[] =>
    variablesFor(leaf, VALUES).map(token => token.name);

  it("holds a font weight's number variable to the number form's 1 to 1000", () => {
    // Unset, the field draws the keyword form; the number form still judges.
    const weight = foldedLeaf(arms("fontWeight"));
    expect(offered(weight)).toContain("weight.heavy");
    expect(offered(weight)).not.toContain("weight.over");
  });

  it("offers a font weight variable holding a keyword, by the form its value takes", () => {
    // A font weight variable may hold "bold" as well as 700: the form that
    // judges it is the one the engine picks for its value, not one guessed
    // from its kind, which held every weight to the number form.
    const weight = foldedLeaf(arms("fontWeight"), unionOf("fontWeight"));
    expect(offered(weight)).toContain("weight.bold");
    expect(offered(weight)).toContain("weight.lighter");
    expect(offered(weight)).toContain("weight.heavy");
    // A keyword neither form takes is still refused.
    expect(offered(weight)).not.toContain("weight.wrong");
  });

  it("holds a line height's length variable to the length form", () => {
    const lineHeight = foldedLeaf(arms("lineHeight"));
    expect(offered(lineHeight)).toContain("line-height.loose");
    expect(offered(lineHeight)).not.toContain("line-height.under");
  });
});

describe("what reads as a fluid range", () => {
  const SET: SiteTokenSet = {
    tokens: [
      {
        name: "space.gutter-fluid",
        kind: "dimension",
        values: { light: "clamp(1rem, 4vw, 3rem)" },
      },
      {
        name: "space.sum",
        kind: "dimension",
        values: { light: "calc(1rem + 2px)" },
      },
      {
        name: "shadow.lift",
        kind: "shadow",
        values: { light: "0 2px 4px rgba(0, 0, 0, 0.2)" },
      },
    ],
  };
  const find = (leaf: StyleLeaf, name: string) => {
    const found = variablesFor(leaf, SET).find(token => token.name === name);
    if (found === undefined) throw new Error(`not offered: ${name}`);
    return found;
  };

  it("is a length that changes with the viewport", () => {
    expect(variableValueText(find(PADDING_START, "space.gutter-fluid"))).toBe(
      "16 → 48 px"
    );
  });

  it("is not a fixed length through calc(), which reads as itself", () => {
    const sum = find(PADDING_START, "space.sum");
    expect(variableValueText(sum)).toBe("calc(1rem + 2px)");
    expect(variableSample(sum)).toEqual({ kind: "none" });
  });

  it("is not a shadow, which reads and draws as itself", () => {
    const lift = find(BOX_SHADOW, "shadow.lift");
    expect(variableValueText(lift)).toBe("0 2px 4px rgba(0, 0, 0, 0.2)");
    expect(variableSample(lift)).toEqual({
      kind: "shadow",
      value: "0 2px 4px rgba(0, 0, 0, 0.2)",
    });
  });
});

describe("the order a picker lists variables in", () => {
  const dim = (name: string, light: string, group?: string) => ({
    name,
    kind: "dimension" as const,
    values: { light },
    ...(group === undefined ? {} : { group }),
  });
  const SET: SiteTokenSet = {
    tokens: [
      { name: "color.brand", kind: "color", values: { light: "#123456" } },
      { name: "color.text", kind: "color", values: { light: "#111111" } },
      dim("space.tight", "24px"),
      dim("space.wide", "16px"),
      dim("space.xs", "8px", "Spacing steps"),
      dim("space.sm", "12px", "Spacing steps"),
      dim("radius.small", "4px"),
      dim("radius.large", "16px"),
      {
        name: "shadow.mine-soft",
        kind: "shadow",
        values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
      },
      {
        name: "shadow.mine-deep",
        kind: "shadow",
        values: { light: "0 8px 24px rgb(0 0 0 / 0.2)" },
      },
    ],
  };
  const site = (set: SiteTokenSet, leaf: StyleLeaf): string[] =>
    variablesFor(leaf, set)
      .map(token => token.name)
      // Only this site's own: the engine's built-in spacing lists too.
      .filter(name => SET.tokens.some(token => token.name === name));

  it("lists spacing, radius and shadows as Design lists them, in the stored order", () => {
    const moved: SiteTokenSet = {
      ...SET,
      order: [
        "color.text",
        "space.wide",
        "radius.large",
        "space.sm",
        "shadow.mine-deep",
      ],
    };
    expect(site(moved, PADDING_START)).toEqual([
      "space.wide",
      "space.tight",
      "space.sm",
      "space.xs",
    ]);
    expect(site(moved, GAP)).toEqual(site(moved, PADDING_START));
    expect(site(moved, RADIUS)).toEqual(["radius.large", "radius.small"]);
    expect(site(moved, BOX_SHADOW)).toEqual([
      "shadow.mine-deep",
      "shadow.mine-soft",
    ]);
    expect(
      variablesFor(COLOR, moved)
        .map(token => token.name)
        .filter(name => name === "color.brand" || name === "color.text")
    ).toEqual(["color.text", "color.brand"]);
  });

  it("orders each family in the stored order on the field that offers it", () => {
    // A field offers one family of lengths, so each is ordered on its own
    // field: the spacing on a padding, the radii on a corner.
    const mixed: SiteTokenSet = {
      tokens: [
        dim("space.tight", "8px"),
        dim("radius.small", "4px"),
        dim("space.wide", "24px"),
        dim("radius.large", "16px"),
      ],
    };
    const listed = (leaf: StyleLeaf, set: SiteTokenSet) =>
      variablesFor(leaf, set)
        .map(token => token.name)
        .filter(name => mixed.tokens.some(token => token.name === name));
    // Nothing moved: as stored.
    expect(listed(PADDING_START, mixed)).toEqual(["space.tight", "space.wide"]);
    expect(listed(RADIUS, mixed)).toEqual(["radius.small", "radius.large"]);
    // Moved: each family follows its stored order.
    const moved = { ...mixed, order: ["space.wide", "radius.large"] };
    expect(listed(PADDING_START, moved)).toEqual(["space.wide", "space.tight"]);
    expect(listed(RADIUS, moved)).toEqual(["radius.large", "radius.small"]);
  });

  it("keeps a colour in the colour order even where its code name reads like a line height", () => {
    const odd: SiteTokenSet = {
      tokens: [
        dim("font-size.probe", "16px"),
        { name: "color.accent", kind: "color", values: { light: "#123456" } },
        {
          name: "line-height.probe",
          kind: "color",
          values: { light: "#654321" },
        },
      ],
      order: ["line-height.probe", "color.accent"],
    };
    expect(
      variablesFor(COLOR, odd)
        .map(token => token.name)
        .filter(name => name === "line-height.probe" || name === "color.accent")
    ).toEqual(["line-height.probe", "color.accent"]);
  });

  it("lists an older site's values as stored when its order holds colours only", () => {
    const older: SiteTokenSet = { ...SET, order: ["color.text"] };
    expect(site(older, PADDING_START)).toEqual([
      "space.tight",
      "space.wide",
      "space.xs",
      "space.sm",
    ]);
    expect(site(older, RADIUS)).toEqual(["radius.small", "radius.large"]);
  });
});

describe("a corner large enough to round any block", () => {
  it("reads as a pill, from the radius's own value", () => {
    expect(
      variableValueText({
        name: "radius.round",
        kind: "dimension",
        value: "9999px",
      })
    ).toBe("pill");
    expect(
      variableValueText({
        name: "radius.capsule",
        kind: "dimension",
        value: "10000px",
      })
    ).toBe("pill");
  });

  it("is a radius only: a smaller corner, and a spacing or width as large, read as themselves", () => {
    expect(
      variableValueText({
        name: "radius.large",
        kind: "dimension",
        value: "16px",
      })
    ).toBe("16px");
    expect(
      variableValueText({
        name: "space.huge",
        kind: "dimension",
        value: "9999px",
      })
    ).toBe("9999px");
    expect(variableValueText({ kind: "dimension", value: "9999px" })).toBe(
      "9999px"
    );
    // A width named as a radius is a width, as large as it is.
    expect(
      variableValueText({
        name: "radius.article",
        kind: "dimension",
        purpose: "width",
        value: "10000px",
      })
    ).toBe("10000px");
  });
});

describe("a width's value in words", () => {
  const width = (value: string) =>
    ({ name: "content.width", kind: "dimension", value }) as const;

  it("is its px, as the Design panel says it, whatever unit it is stored in", () => {
    expect(variableValueText(width("72rem"))).toBe("1152px");
    expect(variableValueText(width("45.03rem"))).toBe("720px");
    expect(variableValueText(width("720px"))).toBe("720px");
    // Told by what it says it is for as well as by its name.
    expect(
      variableValueText({
        ...width("60rem"),
        name: "size.article",
        purpose: "width",
      })
    ).toBe("960px");
    // The value as stored stays in the tooltip.
    expect(variableValueTitle(width("72rem"))).toBe("72rem");
  });

  it("is as written where no px can be read, and its two ends where it is fluid", () => {
    expect(variableValueText(width("100%"))).toBe("100%");
    expect(variableValueText(width("clamp(20rem, 50vw, 60rem)"))).toBe(
      "320 → 960 px"
    );
  });

  it("leaves every other length as written", () => {
    expect(
      variableValueText({
        name: "space.card",
        kind: "dimension",
        value: "2rem",
      })
    ).toBe("2rem");
    expect(variableValueText({ ...width("2rem"), purpose: "gap" })).toBe(
      "2rem"
    );
  });
});

describe("suitsField", () => {
  const named = (name: string) => ({ identity: name, name });

  it.each([
    ["space.stack", "gap", true],
    ["space.columns", "column-gap", true],
    ["gap.wide", "row-gap", true],
    ["space.card", "gap", false],
    ["space.section-y-compact", "padding-block-start", true],
    ["space.gutter-roomy", "padding-inline-end", true],
    ["space.card", "padding", true],
    ["space.stack", "padding-block-start", false],
    // A name that says no use is for any of them.
    ["space.md", "gap", true],
    ["space.md", "padding-block-start", true],
    ["space.md", "margin-block-start", true],
    ["space.card", "margin-block-start", false],
    ["space.stack", "margin-inline-end", false],
    // A property that is none of the three takes every value.
    ["space.card", "height", true],
    ["space.stack", "width", true],
    ["space.card", "--nx-pb-menu-dropdown-padding", true],
  ] as const)("%s suits %s: %s", (name, css, suits) => {
    expect(suitsField(named(name), css)).toBe(suits);
  });

  it("keeps a renamed variable suiting the field its identity was made for", () => {
    expect(
      suitsField({ identity: "space.card", name: "space.box-inner" }, "padding")
    ).toBe(true);
  });
});

describe("what a spacing value is for", () => {
  const named = (name: string) => ({ identity: name, name });

  it("is what the value says, whatever its name does", () => {
    expect(spacingUseOf({ ...named("space.card"), purpose: "gap" })).toBe(
      "gap"
    );
    expect(spacingUseOf({ ...named("space.md"), purpose: "margin" })).toBe(
      "margin"
    );
    // "any" is an answer too, not a value that doesn't say.
    expect(spacingUseOf({ ...named("space.card"), purpose: "any" })).toBe(
      "any"
    );
  });

  it("is read from the name where the value doesn't say, else any", () => {
    expect(spacingUseOf(named("space.card"))).toBe("padding");
    expect(spacingUseOf(named("space.columns"))).toBe("gap");
    expect(spacingUseOf(named("space.md"))).toBe("any");
  });

  it("follows a new name that says a use over the identity's", () => {
    expect(spacingUseOf({ identity: "space.card", name: "gap.card" })).toBe(
      "gap"
    );
    expect(spacingUseOf({ identity: "space.card", name: "space.inner" })).toBe(
      "padding"
    );
  });

  it("decides the fields it suits", () => {
    const card = { ...named("space.card"), purpose: "margin" } as const;
    expect(suitsField(card, "margin-block-start")).toBe(true);
    expect(suitsField(card, "padding-block-start")).toBe(false);
  });

  it("reaches the fields' lists from the site's tokens", () => {
    const [card] = variablesFor(PADDING_START, {
      tokens: [
        {
          name: "space.card",
          kind: "dimension",
          purpose: "gap",
          values: { light: "24px" },
        },
      ],
    }).filter(variable => variable.name === "space.card");
    expect(card?.purpose).toBe("gap");
  });
});

describe("the values a field's list shows first", () => {
  const value = (name: string): SiteVariable => ({
    identity: name,
    name,
    label: name,
    pair: { light: undefined, dark: undefined },
    kind: "dimension",
    value: "8px",
    swatch: undefined,
  });
  const OFFERED = [
    "space.md",
    "space.card",
    "space.stack",
    "space.lg",
    "space.gutter",
  ].map(value);
  const split = (css: string, held?: string) => {
    const { fitting, rest } = valuesForField(OFFERED, css, held);
    return [fitting, rest].map(part => part.map(each => each.name));
  };

  it("are its own kind's, then those for any, and apart from them the rest", () => {
    expect(split("padding-block-start")).toEqual([
      ["space.card", "space.gutter", "space.md", "space.lg"],
      ["space.stack"],
    ]);
    expect(split("gap")).toEqual([
      ["space.stack", "space.md", "space.lg"],
      ["space.card", "space.gutter"],
    ]);
    expect(split("margin-block-start")).toEqual([
      ["space.md", "space.lg"],
      ["space.card", "space.stack", "space.gutter"],
    ]);
  });

  it("hold the one the field holds now, whatever it is for", () => {
    expect(split("gap", "space.card")).toEqual([
      ["space.stack", "space.md", "space.card", "space.lg"],
      ["space.gutter"],
    ]);
  });

  it("are all of them, in their order, for a property that is none of the three", () => {
    expect(split("height")).toEqual([OFFERED.map(each => each.name), []]);
  });
});

describe("a fluid value said in full", () => {
  it("is the sentence behind its two ends, for its tooltip", () => {
    expect(
      variableValueTitle({
        kind: "dimension",
        value: "clamp(2rem, 1.2174rem + 3.4783vw, 3rem)",
      })
    ).toBe("32 px on small screens, growing to 48 px on large ones");
  });

  it("is the value as written for anything else", () => {
    expect(variableValueTitle({ kind: "dimension", value: "8px" })).toBe("8px");
    // Through a function, but not between two lengths: as written.
    expect(
      variableValueTitle({ kind: "dimension", value: "min(4vw, 2rem)" })
    ).toBe("min(4vw, 2rem)");
  });
});
