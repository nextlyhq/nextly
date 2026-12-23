/**
 * Several colours moved to a group in one write, in the order the site lists
 * them, and put back where they were by the move's Undo.
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { colourGroups, renameColourGroup } from "./colour-groups";
import { moveColoursToGroup, placesOf, putBack } from "./colour-move-items";

const colour = (name: string, group?: string): SiteToken => ({
  name,
  kind: "color",
  values: { light: "#000000" },
  ...(group === undefined ? {} : { group }),
});

const SET: SiteTokenSet = {
  tokens: [
    colour("color.a1", "A"),
    colour("color.a2", "A"),
    colour("color.a3", "A"),
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    colour("color.b1", "B"),
    colour("color.b2", "B"),
    colour("color.c1", "C"),
  ],
};

/** The groups as `name: identities`, the shape the panel draws. */
const shape = (set: SiteTokenSet) =>
  colourGroups(set).map(
    group => `${group.name}: ${group.identities.join(" ")}`
  );

describe("moving several colours", () => {
  it("moves them to the end of the group in the order the site lists them, whatever order they were chosen in", () => {
    const moved = moveColoursToGroup(
      SET,
      ["color.b2", "color.a3", "color.a1"],
      "C"
    );
    expect(shape(moved)).toEqual([
      "A: color.a2",
      "B: color.b1",
      "C: color.c1 color.a1 color.a3 color.b2",
    ]);
  });

  it("makes a group none of them is in yet", () => {
    const moved = moveColoursToGroup(SET, ["color.a2", "color.b1"], "New");
    expect(shape(moved)).toEqual([
      "A: color.a1 color.a3",
      "B: color.b2",
      "C: color.c1",
      "New: color.a2 color.b1",
    ]);
  });

  it("changes only display fields: every value, name and the other kinds stay", () => {
    const moved = moveColoursToGroup(SET, ["color.a1", "color.b1"], "C");
    expect(moved.tokens.map(token => token.name)).toEqual(
      SET.tokens.map(token => token.name)
    );
    expect(moved.tokens.map(token => token.values)).toEqual(
      SET.tokens.map(token => token.values)
    );
    expect(moved.tokens.find(t => t.name === "space.4")).toEqual(
      SET.tokens.find(t => t.name === "space.4")
    );
  });

  it("skips a colour the site no longer has", () => {
    const moved = moveColoursToGroup(SET, ["color.gone", "color.a1"], "B");
    expect(shape(moved)).toEqual([
      "A: color.a2 color.a3",
      "B: color.b1 color.b2 color.a1",
      "C: color.c1",
    ]);
  });
});

describe("putting moved colours back", () => {
  it("puts each back in its group at its place, as one change", () => {
    const chosen = ["color.a1", "color.a3", "color.b2"];
    const places = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "C");
    expect(shape(putBack(moved, places))).toEqual(shape(SET));
  });

  it("puts a group the move emptied back in its old place, not last", () => {
    const chosen = ["color.a1", "color.a2", "color.a3"];
    const record = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "C");
    expect(shape(moved)).toEqual([
      "B: color.b1 color.b2",
      "C: color.c1 color.a1 color.a2 color.a3",
    ]);
    expect(shape(putBack(moved, record))).toEqual(shape(SET));
  });

  it("leaves the place of a group renamed since as it is now", () => {
    const chosen = ["color.a1", "color.a2", "color.a3"];
    const record = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "C");
    const renamed = renameColourGroup(moved, "B", "D");
    // D keeps B's place before C, and A comes back first.
    expect(shape(putBack(renamed, record))).toEqual([
      "A: color.a1 color.a2 color.a3",
      "D: color.b1 color.b2",
      "C: color.c1",
    ]);
  });

  it("puts back two neighbours that moved together, in their order", () => {
    const chosen = ["color.a2", "color.a3"];
    const places = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "B");
    expect(shape(putBack(moved, places))).toEqual(shape(SET));
  });

  it("keeps a change made since to a colour that did not move", () => {
    const chosen = ["color.a1", "color.a2"];
    const places = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "C");
    const since: SiteTokenSet = {
      ...moved,
      tokens: moved.tokens.map(token =>
        token.name === "color.b1"
          ? { ...token, values: { light: "#ff0000" } }
          : token
      ),
    };
    const back = putBack(since, places);
    expect(shape(back)).toEqual(shape(SET));
    expect(back.tokens.find(t => t.name === "color.b1")?.values.light).toBe(
      "#ff0000"
    );
  });

  it("skips a moved colour removed since, and puts the rest back", () => {
    const chosen = ["color.a1", "color.a2"];
    const places = placesOf(SET, chosen);
    const moved = moveColoursToGroup(SET, chosen, "C");
    const since: SiteTokenSet = {
      ...moved,
      tokens: moved.tokens.filter(token => token.name !== "color.a1"),
    };
    expect(shape(putBack(since, places))).toEqual([
      "A: color.a2 color.a3",
      "B: color.b1 color.b2",
      "C: color.c1",
    ]);
  });
});
