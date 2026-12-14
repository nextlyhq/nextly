/**
 * The site's colours in named groups and in the order its authors put them,
 * and the moves that change either: display only, so no code name, value or
 * line of the site's CSS changes with them.
 */
import {
  emitTokenBlocks,
  resolveSiteTokens,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  colourGroups,
  colourOrder,
  inUngroupedColours,
  moveColour,
  moveColourToGroup,
  placeColour,
  removeColourGroup,
  renameColourGroup,
} from "./colour-groups";

const colour = (name: string, group?: string): SiteToken => ({
  name,
  kind: "color",
  values: { light: "#000000" },
  ...(group === undefined ? {} : { group }),
});

const SET: SiteTokenSet = {
  tokens: [
    colour("color.primary", "Brand"),
    colour("color.accent", "Brand"),
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    colour("color.text", "Text and surfaces"),
    colour("color.muted"),
    colour("color.border", "Text and surfaces"),
  ],
};

/** The groups as `name: identities`, the shape the panel draws. */
const shape = (set: SiteTokenSet) =>
  colourGroups(set).map(
    group => `${group.name}: ${group.identities.join(" ")}`
  );

describe("the colours' groups and order", () => {
  it("lists colours in the set's order, under their groups, a colour with none in the group before it", () => {
    expect(shape(SET)).toEqual([
      "Brand: color.primary color.accent",
      "Text and surfaces: color.text color.muted color.border",
    ]);
  });

  it("lists the colours an order names first, in that order, then the rest, each in its group", () => {
    const ordered = {
      ...SET,
      order: ["color.text", "color.gone", "color.primary"],
    };
    expect(shape(ordered)).toEqual([
      "Text and surfaces: color.text color.border",
      "Brand: color.primary color.accent color.muted",
    ]);
    // The flat order is the groups' order: what the pickers list is what
    // the panel draws.
    expect(colourOrder(ordered)).toEqual([
      "color.text",
      "color.border",
      "color.primary",
      "color.accent",
      "color.muted",
    ]);
  });

  it("lists a colour the order misses where its group does, in the pickers too", () => {
    const set: SiteTokenSet = {
      tokens: [
        colour("color.accent", "Accents"),
        colour("color.brand", "Brand"),
        colour("color.brand-copy", "Brand"),
        colour("color.text", "Text"),
      ],
      order: ["color.accent", "color.brand", "color.text"],
    };
    expect(shape(set)).toEqual([
      "Accents: color.accent",
      "Brand: color.brand color.brand-copy",
      "Text: color.text",
    ]);
    expect(colourOrder(set)).toEqual([
      "color.accent",
      "color.brand",
      "color.brand-copy",
      "color.text",
    ]);
  });

  it("starts a new site with Brand, then Text and surfaces", () => {
    expect(colourGroups(resolveSiteTokens()).map(group => group.name)).toEqual([
      "Brand",
      "Text and surfaces",
    ]);
  });

  it("calls the group of a colour with none before it Colors", () => {
    expect(shape({ tokens: [colour("color.a"), colour("color.b")] })).toEqual([
      "Colors: color.a color.b",
    ]);
  });
});

describe("moving a colour", () => {
  it("moves nothing rather than write an order past what the site can store", () => {
    const radii = Array.from({ length: 999 }, (_, at) => `radius.r${at}`);
    const full: SiteTokenSet = {
      tokens: [
        ...SET.tokens,
        ...radii.map(name => ({
          name,
          kind: "dimension" as const,
          values: { light: "4px" },
        })),
      ],
      order: radii,
    };
    // The colours' own order plus the radii's would be over a thousand.
    expect(moveColour(full, "color.border", -1)).toBe(full);
  });

  it("keeps the order of every other kind that the order holds", () => {
    const mixed: SiteTokenSet = {
      ...SET,
      order: ["space.lg", "radius.md", "space.4"],
    };
    const moved = moveColour(mixed, "color.border", -1);
    expect(shape(moved)).toEqual([
      "Brand: color.primary color.accent",
      "Text and surfaces: color.text color.border color.muted",
    ]);
    // Their places among themselves are kept; colours are written first.
    expect(moved.order?.filter(id => !id.startsWith("color."))).toEqual([
      "space.lg",
      "radius.md",
      "space.4",
    ]);
  });

  it("moves up and down within its group", () => {
    expect(shape(moveColour(SET, "color.border", -1))).toEqual([
      "Brand: color.primary color.accent",
      "Text and surfaces: color.text color.border color.muted",
    ]);
  });

  it("past the top of its group, joins the end of the group above", () => {
    expect(shape(moveColour(SET, "color.text", -1))).toEqual([
      "Brand: color.primary color.accent color.text",
      "Text and surfaces: color.muted color.border",
    ]);
  });

  it("past the end of its group, joins the start of the group below", () => {
    expect(shape(moveColour(SET, "color.accent", 1))).toEqual([
      "Brand: color.primary",
      "Text and surfaces: color.accent color.text color.muted color.border",
    ]);
  });

  it("stays where it is at the very top and the very end", () => {
    expect(moveColour(SET, "color.primary", -1)).toBe(SET);
    expect(moveColour(SET, "color.border", 1)).toBe(SET);
  });

  it("goes to the end of another group", () => {
    expect(
      shape(moveColourToGroup(SET, "color.primary", "Text and surfaces"))
    ).toEqual([
      "Brand: color.accent",
      "Text and surfaces: color.text color.muted color.border color.primary",
    ]);
  });

  it("keeps a colour that inherits its group in that group when one before it moves", () => {
    // color.muted has no group of its own; it reads its group from the colour
    // before it, so a move writes the group it was shown in.
    const moved = moveColour(SET, "color.text", -1);
    expect(
      moved.tokens.find(token => token.name === "color.muted")?.group
    ).toBe("Text and surfaces");
  });
});

describe("placing a colour, as a drag drops it", () => {
  it("drops before another colour, in that colour's group", () => {
    expect(
      shape(placeColour(SET, "color.border", "Brand", "color.accent"))
    ).toEqual([
      "Brand: color.primary color.border color.accent",
      "Text and surfaces: color.text color.muted",
    ]);
  });

  it("drops at the end of a group where no colour is under the pointer", () => {
    expect(shape(placeColour(SET, "color.text", "Brand", undefined))).toEqual([
      "Brand: color.primary color.accent color.text",
      "Text and surfaces: color.muted color.border",
    ]);
  });

  it("drops into a group no colour is in yet", () => {
    expect(shape(placeColour(SET, "color.text", "Accents", undefined))).toEqual(
      [
        "Brand: color.primary color.accent",
        "Text and surfaces: color.muted color.border",
        "Accents: color.text",
      ]
    );
  });

  it("leaves the set as it was where the colour is dropped on itself", () => {
    expect(
      placeColour(SET, "color.text", "Text and surfaces", "color.text")
    ).toBe(SET);
  });
});

describe("renaming and removing a group", () => {
  it("renames a group on every colour in it", () => {
    expect(shape(renameColourGroup(SET, "Brand", "Accents"))).toEqual([
      "Accents: color.primary color.accent",
      "Text and surfaces: color.text color.muted color.border",
    ]);
  });

  it("removes a group, its colours joining the group above", () => {
    expect(shape(removeColourGroup(SET, "Text and surfaces"))).toEqual([
      "Brand: color.primary color.accent color.text color.muted color.border",
    ]);
  });

  it("removes the first group, its colours joining the group below", () => {
    expect(shape(removeColourGroup(SET, "Brand"))).toEqual([
      "Text and surfaces: color.primary color.accent color.text color.muted color.border",
    ]);
  });

  it("leaves the only group in place", () => {
    const one: SiteTokenSet = { tokens: [colour("color.a", "Only")] };
    expect(removeColourGroup(one, "Only")).toBe(one);
  });
});

describe("filing a colour with no group", () => {
  /** The set with a colour of no group added at its end, as an add makes it. */
  const added = (set: SiteTokenSet): SiteTokenSet => ({
    ...set,
    tokens: [...set.tokens, colour("color.new")],
  });

  it("lists it last in the colours no group names, not in the group above it", () => {
    const leading: SiteTokenSet = {
      tokens: [colour("color.plain"), colour("color.other"), ...SET.tokens],
    };
    const set = added(leading);
    // The control: left where the add put it, it joins the last group.
    expect(shape(set).at(-1)).toBe(
      "Text and surfaces: color.text color.muted color.border color.new"
    );
    expect(shape(inUngroupedColours(set, "color.new"))).toEqual([
      "Colors: color.plain color.other color.new",
      "Brand: color.primary color.accent",
      "Text and surfaces: color.text color.muted color.border",
    ]);
  });

  it("starts a Colors list, first, where every colour has a group", () => {
    expect(shape(inUngroupedColours(added(SET), "color.new"))).toEqual([
      "Colors: color.new",
      "Brand: color.primary color.accent",
      "Text and surfaces: color.text color.muted color.border",
    ]);
  });

  it("lists it last in Colors after a move has written every colour's group", () => {
    const leading: SiteTokenSet = {
      tokens: [colour("color.plain"), colour("color.other"), ...SET.tokens],
    };
    // A move lays the set out: every colour, the Colors ones included, then
    // carries its group by name, so none leads with no group of its own.
    const moved = moveColourToGroup(leading, "color.muted", "Brand");
    expect(
      moved.tokens.find(token => token.name === "color.plain")?.group
    ).toBe("Colors");
    const set = added(moved);
    const after = inUngroupedColours(set, "color.new");
    expect(shape(after)).toEqual([
      "Colors: color.plain color.other color.new",
      "Brand: color.primary color.accent color.muted",
      "Text and surfaces: color.text color.border",
    ]);
    expect(after.tokens).toEqual(set.tokens);
  });

  it("lists it last in a Colors group that isn't first, leaving the groups' order", () => {
    const set = added({
      tokens: [
        colour("color.primary", "Brand"),
        colour("color.plain", "Colors"),
        colour("color.text", "Text and surfaces"),
      ],
    });
    expect(shape(inUngroupedColours(set, "color.new"))).toEqual([
      "Brand: color.primary",
      "Colors: color.plain color.new",
      "Text and surfaces: color.text",
    ]);
  });

  it("lists it after a colour a Colors group's own add filed there", () => {
    // The group's own add wrote "Colors" on its colour, listed at the end.
    const set = added({
      tokens: [
        colour("color.plain"),
        colour("color.primary", "Brand"),
        colour("color.filed", "Colors"),
      ],
    });
    expect(shape(set)).toEqual([
      "Colors: color.plain color.filed color.new",
      "Brand: color.primary",
    ]);
    const after = inUngroupedColours(set, "color.new");
    expect(after.order).toEqual([
      "color.plain",
      "color.primary",
      "color.filed",
      "color.new",
    ]);
    expect(shape(after)).toEqual([
      "Colors: color.plain color.filed color.new",
      "Brand: color.primary",
    ]);
  });

  it("writes no group on it or on any other colour, and keeps other kinds' order", () => {
    const set = { ...added(SET), order: ["space.4"] };
    const after = inUngroupedColours(set, "color.new");
    expect(after.tokens).toEqual(set.tokens);
    expect(after.order).toContain("space.4");
  });
});

describe("display only", () => {
  it("writes the same site CSS, byte for byte, before and after every move", () => {
    const before = emitTokenBlocks(SET, ":root").css;
    for (const after of [
      moveColour(SET, "color.text", -1),
      moveColourToGroup(SET, "color.primary", "Text and surfaces"),
      renameColourGroup(SET, "Brand", "Accents"),
      removeColourGroup(SET, "Brand"),
      inUngroupedColours(SET, "color.muted"),
    ]) {
      expect(emitTokenBlocks(after, ":root").css).toBe(before);
      expect(after.tokens.map(token => token.name)).toEqual(
        SET.tokens.map(token => token.name)
      );
    }
  });
});
