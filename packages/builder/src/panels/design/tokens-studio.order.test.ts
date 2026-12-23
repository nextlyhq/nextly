/**
 * The order the Design panel lists type sizes, spacing, radius and shadows
 * in, and how a move writes it: the site's one stored order, which every
 * kind shares and each list reads only its own part of. Moving is display
 * only: no code name, value or line of the site's CSS changes.
 */
import {
  compileSiteSheet,
  STYLE_CATALOG,
  type SiteToken,
  type SiteTokenSet,
  type StyleLeaf,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { variablesFor } from "../../styles/style-colour";

import { colourOrder, moveColour } from "./colour-groups";
import { textStyleOptions } from "./text-style-choice";
import {
  SPACING_STEPS_GROUP,
  addVariable,
  variableGroups,
} from "./tokens-studio";
import {
  inAddedGroup,
  listedOrder,
  moveVariable,
  variablePlace,
} from "./tokens-studio-order";

const dim = (name: string, light: string, group?: string): SiteToken => ({
  name,
  kind: "dimension",
  values: { light },
  ...(group === undefined ? {} : { group }),
});

const SET: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#123456" } },
    { name: "color.text", kind: "color", values: { light: "#111111" } },
    dim("space.card", "24px"),
    dim("space.gutter", "16px"),
    dim("space.xs", "8px", SPACING_STEPS_GROUP),
    dim("space.sm", "12px", SPACING_STEPS_GROUP),
    dim("space.md", "16px", SPACING_STEPS_GROUP),
    dim("radius.sm", "4px"),
    dim("radius.lg", "16px"),
    { name: "shadow.soft", kind: "shadow", values: { light: "0 1px 2px red" } },
    {
      name: "shadow.deep",
      kind: "shadow",
      values: { light: "0 8px 24px red" },
    },
    dim("font-size.body", "16px"),
    { name: "line-height.body", kind: "number", values: { light: "1.5" } },
    dim("font-size.h1", "40px"),
    { name: "line-height.h1", kind: "number", values: { light: "1.1" } },
  ],
};

const BREAKPOINTS = { base: { id: "base", label: "Base" } } as never;

/** The site's whole compiled sheet for a set. */
const sheetOf = (tokens: SiteTokenSet | undefined): string =>
  compileSiteSheet({ tokens, breakpoints: BREAKPOINTS }, {}).css;

/** The identities one group lists, in order. */
const listed = (tokens: SiteTokenSet, group: string): string[] =>
  variableGroups(tokens)
    .find(candidate => candidate.group === group)
    ?.entries.map(entry => entry.row.identity) ?? [];

describe("each list in the stored order", () => {
  it("lists every kind as stored while the site has no order", () => {
    expect(listed(SET, "radius")).toEqual(["radius.sm", "radius.lg"]);
    expect(listed(SET, "shadows")).toEqual(["shadow.soft", "shadow.deep"]);
    expect(listed(SET, "type")).toEqual(["font-size.body", "font-size.h1"]);
  });

  it("lists the Spacing steps after the rest of Spacing, each part in its order", () => {
    expect(listed(SET, "spacing")).toEqual([
      "space.card",
      "space.gutter",
      "space.xs",
      "space.sm",
      "space.md",
    ]);
  });

  it("reads only its own kind from an order that mixes them", () => {
    const mixed: SiteTokenSet = {
      ...SET,
      order: [
        "color.text",
        "radius.lg",
        "space.md",
        "color.brand",
        "shadow.deep",
        "font-size.h1",
        "space.gutter",
      ],
    };
    expect(colourOrder(mixed)).toEqual(["color.text", "color.brand"]);
    expect(listed(mixed, "radius")).toEqual(["radius.lg", "radius.sm"]);
    expect(listed(mixed, "shadows")).toEqual(["shadow.deep", "shadow.soft"]);
    expect(listed(mixed, "type")).toEqual(["font-size.h1", "font-size.body"]);
    expect(listed(mixed, "spacing")).toEqual([
      "space.gutter",
      "space.card",
      "space.md",
      "space.xs",
      "space.sm",
    ]);
  });

  it("reads an older site's order, colours only, exactly as before", () => {
    const older: SiteTokenSet = {
      ...SET,
      order: ["color.text", "color.brand"],
    };
    expect(colourOrder(older)).toEqual(["color.text", "color.brand"]);
    for (const group of ["type", "spacing", "radius", "shadows"]) {
      expect(listed(older, group)).toEqual(listed(SET, group));
    }
  });

  it("skips a name in the order that the site no longer has", () => {
    const stale: SiteTokenSet = { ...SET, order: ["radius.gone", "radius.lg"] };
    expect(listed(stale, "radius")).toEqual(["radius.lg", "radius.sm"]);
  });

  it("gives pickers one order, a type size's line height right after it", () => {
    const order = listedOrder({ ...SET, order: ["font-size.h1"] });
    const at = (identity: string) => order.indexOf(identity);
    expect(at("font-size.h1")).toBeLessThan(at("font-size.body"));
    expect(at("line-height.h1")).toBe(at("font-size.h1") + 1);
    expect(at("line-height.body")).toBe(at("font-size.body") + 1);
  });
});

describe("names the order keeps after what they named is gone", () => {
  it("are read by no list and no picker, so none draws an empty row", () => {
    const stale: SiteTokenSet = {
      ...SET,
      order: [
        "ts-gone",
        "radius.gone",
        "color.gone",
        "radius.lg",
        "shadow.gone",
      ],
    };
    const identities = (set: SiteTokenSet) =>
      variableGroups(set)
        .flatMap(group => group.entries.map(entry => entry.row.identity))
        .sort();
    // The same rows as with no order at all: nothing added, nothing blank.
    expect(identities(stale)).toEqual(identities(SET));
    for (const gone of [
      "ts-gone",
      "radius.gone",
      "color.gone",
      "shadow.gone",
    ]) {
      expect(listedOrder(stale)).not.toContain(gone);
      expect(colourOrder(stale)).not.toContain(gone);
    }
    expect(listed(stale, "radius")).toEqual(["radius.lg", "radius.sm"]);
    // A picker offering every length lists only what the site has.
    const width = (
      STYLE_CATALOG as unknown as readonly {
        property: string;
        shape: unknown;
      }[]
    ).find(entry => entry.property === "width")?.shape as StyleLeaf;
    const offered = variablesFor(width, stale).map(v => v.identity);
    expect(offered).toEqual(
      variablesFor(width, { ...SET, order: ["radius.lg"] }).map(v => v.identity)
    );
    expect(offered.filter(id => id.endsWith(".gone"))).toEqual([]);
    expect(
      textStyleOptions(
        [
          {
            id: "ts-kept",
            slug: "kept",
            label: "Kept",
            orderIndex: 0,
            role: "text",
            styles: {},
          },
        ],
        stale,
        "light"
      ).map(option => option.id)
    ).toEqual(["ts-kept"]);
  });
});

describe("moving a value", () => {
  it("moves a type size, a spacing, a radius and a shadow one place", () => {
    const cases: [string, string, -1 | 1, string[]][] = [
      ["type", "font-size.body", 1, ["font-size.h1", "font-size.body"]],
      ["radius", "radius.lg", -1, ["radius.lg", "radius.sm"]],
      ["shadows", "shadow.soft", 1, ["shadow.deep", "shadow.soft"]],
      [
        "spacing",
        "space.md",
        -1,
        ["space.card", "space.gutter", "space.xs", "space.md", "space.sm"],
      ],
    ];
    for (const [group, identity, by, after] of cases) {
      const moved = moveVariable(SET, identity, { by });
      expect(moved, identity).toBeDefined();
      expect(listed(moved ?? SET, group), identity).toEqual(after);
    }
  });

  it("puts a value before another of its list, as a drop does", () => {
    const moved = moveVariable(SET, "radius.lg", { before: "radius.sm" });
    expect(listed(moved ?? SET, "radius")).toEqual(["radius.lg", "radius.sm"]);
  });

  it("stays inside its own part of Spacing", () => {
    expect(moveVariable(SET, "space.gutter", { by: 1 })).toBeUndefined();
    expect(moveVariable(SET, "space.xs", { by: -1 })).toBeUndefined();
    expect(
      moveVariable(SET, "space.card", { before: "space.sm" })
    ).toBeUndefined();
  });

  it("does nothing past either end, and says where each value sits", () => {
    expect(moveVariable(SET, "radius.sm", { by: -1 })).toBeUndefined();
    expect(moveVariable(SET, "radius.lg", { by: 1 })).toBeUndefined();
    expect(variablePlace(SET, "radius.sm")).toEqual({
      first: true,
      last: false,
    });
    expect(variablePlace(SET, "space.md")).toEqual({
      first: false,
      last: true,
    });
  });

  it("keeps the colours' order, and a colour move keeps the values'", () => {
    const withColours: SiteTokenSet = {
      ...SET,
      order: ["color.text", "color.brand"],
    };
    const moved = moveVariable(withColours, "radius.lg", { by: -1 });
    expect(colourOrder(moved)).toEqual(["color.text", "color.brand"]);
    const colourMoved = moveColour(moved ?? SET, "color.brand", -1);
    expect(colourOrder(colourMoved)).toEqual(["color.brand", "color.text"]);
    expect(listed(colourMoved, "radius")).toEqual(["radius.lg", "radius.sm"]);
  });

  it("changes no code name, no value and not one byte of the site's sheet", () => {
    for (const identity of [
      "font-size.body",
      "space.card",
      "space.xs",
      "radius.sm",
      "shadow.soft",
    ]) {
      const moved = moveVariable(SET, identity, { by: 1 });
      expect(moved, identity).toBeDefined();
      expect(moved?.tokens).toBe(SET.tokens);
      expect(sheetOf(moved)).toBe(sheetOf(SET));
      expect(sheetOf(moved)).toContain("--site-space-card");
    }
  });
});

describe("adding into Spacing steps", () => {
  it("puts a spacing added from the steps' add row in that group", () => {
    const made = addVariable(SET, "spacing");
    const into = inAddedGroup(made.tokens, made.at, SPACING_STEPS_GROUP);
    expect(into.tokens[made.at]?.group).toBe(SPACING_STEPS_GROUP);
    expect(listed(into, "spacing").at(-1)).toBe(into.tokens[made.at]?.name);
  });

  it("puts a colour added from a colour group called Spacing steps in that group", () => {
    const made = addVariable(SET, "colour");
    expect(
      inAddedGroup(made.tokens, made.at, SPACING_STEPS_GROUP).tokens[made.at]
        ?.group
    ).toBe(SPACING_STEPS_GROUP);
  });

  it("leaves a spacing added from Spacing's own add row without a group", () => {
    const made = addVariable(SET, "spacing");
    expect(
      inAddedGroup(made.tokens, made.at, undefined).tokens[made.at]?.group
    ).toBeUndefined();
  });
});
