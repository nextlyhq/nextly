import { STYLE_CATALOG } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { styleControlsFor } from "./style-controls";
import {
  linkedSideGroup,
  linkedValueOf,
  logicalSideGroup,
  LOGICAL_SIDES,
  physicalSideName,
  sidesAgree,
  sidesAroundTheBox,
} from "./style-sides";

/** One catalog entry, as the array actually stores them. */
interface CatalogEntry {
  readonly property: string;
  readonly shape: Record<string, unknown>;
}

const entry = (property: string): CatalogEntry => {
  const found = (STYLE_CATALOG as unknown as readonly CatalogEntry[]).find(
    candidate => candidate.property === property
  );
  if (found === undefined) throw new Error(`no catalog entry for ${property}`);
  return found;
};

/** The controls the real catalog produces for a property. */
const controlsOf = (property: string) =>
  styleControlsFor(entry(property) as never).controls;

describe("logicalSideGroup", () => {
  /*
   * The link to the SOURCE, and the reason the side names may be written here
   * at all. `logicalSides()` in the engine's catalog decides what a per-side
   * property expands into; this asserts the panel's list still describes it.
   * Rename a side there and this fails, rather than the box quietly becoming
   * four stacked rows again with nothing to say so.
   */
  it("groups the sides the catalog actually produces for padding", () => {
    const group = logicalSideGroup(controlsOf("padding"));

    expect(group).not.toBeUndefined();
    expect(group?.map(control => control.path[0])).toEqual([...LOGICAL_SIDES]);
  });

  it("groups margin the same way", () => {
    expect(logicalSideGroup(controlsOf("margin"))).not.toBeUndefined();
  });

  /*
   * A property that is not per-side must not be rearranged into a box. The
   * grouping is what licenses hiding the labels visually, so a false positive
   * would leave a set of controls positioned as sides they are not.
   */
  it("declines a property with a single control", () => {
    expect(logicalSideGroup(controlsOf("display"))).toBeUndefined();
  });

  it("declines a group of four that are not the sides", () => {
    const four = LOGICAL_SIDES.map((_, index) => ({
      path: [`other${index}`],
    })) as never;

    expect(logicalSideGroup(four)).toBeUndefined();
  });

  /*
   * The case the name check alone does not catch, and the reason the count is
   * checked as well as the names.
   *
   * A property offering the four sides AND something else would otherwise be
   * grouped, and the box has exactly four places — so the fifth control would
   * be dropped from the panel with nothing to say it had gone. The names alone
   * cannot refuse that set, which is why the count is checked as well.
   */
  it("declines a set that holds the four sides and something more", () => {
    const extra = [
      ...LOGICAL_SIDES.map(side => ({ path: [side] })),
      { path: ["somethingElse"] },
    ] as never;

    expect(logicalSideGroup(extra)).toBeUndefined();
  });

  it("declines when a side is missing, rather than drawing three of four", () => {
    const three = LOGICAL_SIDES.slice(0, 3).map(side => ({
      path: [side],
    })) as never;

    expect(logicalSideGroup(three)).toBeUndefined();
  });

  /*
   * Returned in one fixed order rather than the order the walk produced,
   * because that order is the document's and so the order Tab visits the
   * sides in; the stylesheet places each side by which side it is.
   */
  it("returns the sides in the order the box draws them", () => {
    const scrambled = [...LOGICAL_SIDES]
      .reverse()
      .map(side => ({ path: [side] })) as never;

    expect(logicalSideGroup(scrambled)?.map(c => c.path[0])).toEqual([
      ...LOGICAL_SIDES,
    ]);
  });
});

describe("physicalSideName", () => {
  const LTR = { writingMode: "horizontal-tb", direction: "ltr" };
  const RTL = { writingMode: "horizontal-tb", direction: "rtl" };

  it("names the sides of a left-to-right element by their edges", () => {
    expect(LOGICAL_SIDES.map(side => physicalSideName(side, LTR))).toEqual(
      LOGICAL_SIDES.map(
        side =>
          ({
            blockStart: "top",
            blockEnd: "bottom",
            inlineStart: "left",
            inlineEnd: "right",
          })[side]
      )
    );
  });

  it("mirrors the inline sides of a right-to-left element", () => {
    expect(physicalSideName("inlineStart", RTL)).toBe("right");
    expect(physicalSideName("inlineEnd", RTL)).toBe("left");
    expect(physicalSideName("blockStart", RTL)).toBe("top");
  });

  it("has no plain name in a vertical writing mode", () => {
    // Which edge is which there depends on more than this pair reads.
    expect(
      physicalSideName("blockStart", {
        writingMode: "vertical-rl",
        direction: "ltr",
      })
    ).toBeUndefined();
  });
});

describe("linkedSideGroup", () => {
  it("links a border's four widths, under their own field", () => {
    const group = linkedSideGroup("border", controlsOf("border"));
    expect(group?.path).toEqual(["width"]);
    expect(group?.sides.map(control => control.path.join("."))).toEqual(
      LOGICAL_SIDES.map(side => `width.${side}`)
    );
  });

  it("leaves the spacing box's sides and a position's offsets alone", () => {
    // Margin and padding draw their own box; a position's offsets are the
    // pin's. Only the properties that offer one value for four sides link.
    expect(linkedSideGroup("padding", controlsOf("padding"))).toBeUndefined();
    expect(linkedSideGroup("margin", controlsOf("margin"))).toBeUndefined();
    expect(linkedSideGroup("position", controlsOf("position"))).toBeUndefined();
  });

  it("declines a border drawing fewer than its four widths", () => {
    // A Divider draws its top border alone, named Thickness.
    const one = controlsOf("border").filter(
      control => control.path.join(".") !== "width.blockEnd"
    );
    expect(linkedSideGroup("border", one)).toBeUndefined();
  });
});

describe("sidesAroundTheBox", () => {
  const sides = () => linkedSideGroup("border", controlsOf("border"))?.sides;
  const named = (
    orientation: { writingMode: string; direction: string } | undefined
  ) =>
    sidesAroundTheBox(sides() ?? [], orientation).map(
      control => control.path[1]
    );

  it("goes Top, Right, Bottom, Left on a left-to-right element", () => {
    expect(named({ writingMode: "horizontal-tb", direction: "ltr" })).toEqual([
      "blockStart",
      "inlineEnd",
      "blockEnd",
      "inlineStart",
    ]);
  });

  it("goes Top, Right, Bottom, Left on a right-to-left one too", () => {
    // Right there is the inline start.
    expect(named({ writingMode: "horizontal-tb", direction: "rtl" })).toEqual([
      "blockStart",
      "inlineStart",
      "blockEnd",
      "inlineEnd",
    ]);
  });

  it("keeps the shorthand's order where no side has a plain name", () => {
    expect(named(undefined)).toEqual([...LOGICAL_SIDES]);
  });
});

describe("sidesAgree", () => {
  it("agrees on four equal values, and on four unset ones", () => {
    expect(sidesAgree(["2px", "2px", "2px", "2px"])).toBe(true);
    expect(sidesAgree([undefined, undefined, undefined, undefined])).toBe(true);
  });

  it("agrees on one variable four times, whatever order its keys came in", () => {
    const token = { $token: "border.thin", times: 2 };
    const reordered = { times: 2, $token: "border.thin" };
    expect(sidesAgree([token, reordered, token, token])).toBe(true);
  });

  it("differs where one side differs or is unset", () => {
    expect(sidesAgree(["4px", "2px", "2px", "2px"])).toBe(false);
    expect(sidesAgree(["2px", "2px", undefined, "2px"])).toBe(false);
  });
});

describe("linkedValueOf", () => {
  it("takes the first side's value, as the box goes round", () => {
    expect(linkedValueOf(["4px", "2px", "2px", "2px"])).toBe("4px");
  });

  it("takes the first side that holds one where the first holds none", () => {
    expect(linkedValueOf([undefined, "3px", undefined, "1px"])).toBe("3px");
    expect(linkedValueOf([undefined, undefined])).toBeUndefined();
  });
});
