/**
 * How Padding and Margin's four sides pair into rows, and which side's value
 * "Link sides" keeps: the top and the left, wherever the element's axes put
 * them.
 */
import { getStyleProperty } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { styleControlsFor } from "../../styles/style-controls";

import { linkingKeeps, spacingRows } from "./spacing-box";

const padding = getStyleProperty("padding");
if (padding === undefined) throw new Error("no padding in the catalog");
const SIDES = styleControlsFor(padding).controls;

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;
const RTL = { writingMode: "horizontal-tb", direction: "rtl" } as const;
const VERTICAL_RL = { writingMode: "vertical-rl", direction: "ltr" } as const;
const SIDEWAYS_LR = { writingMode: "sideways-lr", direction: "ltr" } as const;

/** Each split row's name and the side it writes. */
function split(orientation: Parameters<typeof spacingRows>[1]) {
  return spacingRows(SIDES, orientation, false).map(row => [
    row.label,
    row.controls.map(control => control.path[0]).join(" "),
  ]);
}

describe("the rows", () => {
  it("are Top & bottom then Sides, linked", () => {
    expect(
      spacingRows(SIDES, LTR, true).map(row => [
        row.label,
        row.controls.map(control => control.path[0]).join(" "),
      ])
    ).toEqual([
      ["Top & bottom", "blockStart blockEnd"],
      ["Sides", "inlineStart inlineEnd"],
    ]);
  });

  it("name each side by its edge, mirrored on a right-to-left page", () => {
    expect(split(LTR)).toEqual([
      ["Top", "blockStart"],
      ["Right", "inlineEnd"],
      ["Bottom", "blockEnd"],
      ["Left", "inlineStart"],
    ]);
    expect(split(RTL)).toEqual([
      ["Top", "blockStart"],
      ["Right", "inlineStart"],
      ["Bottom", "blockEnd"],
      ["Left", "inlineEnd"],
    ]);
  });

  it("name the block sides Sides where lines run down", () => {
    expect(spacingRows(SIDES, VERTICAL_RL, true).map(row => row.label)).toEqual(
      ["Top & bottom", "Sides"]
    );
    expect(spacingRows(SIDES, VERTICAL_RL, true)[1]?.controls[0]?.path[0]).toBe(
      "blockStart"
    );
    expect(split(VERTICAL_RL)).toEqual([
      ["Top", "inlineStart"],
      ["Right", "blockStart"],
      ["Bottom", "inlineEnd"],
      ["Left", "blockEnd"],
    ]);
  });
});

describe("linking again", () => {
  it("keeps the top and the left on a left-to-right page", () => {
    expect(linkingKeeps(SIDES, LTR)).toEqual([
      { keep: "blockStart", across: "blockEnd" },
      { keep: "inlineStart", across: "inlineEnd" },
    ]);
  });

  it("keeps the left, the inline end, on a right-to-left page", () => {
    expect(linkingKeeps(SIDES, RTL)).toEqual([
      { keep: "blockStart", across: "blockEnd" },
      { keep: "inlineEnd", across: "inlineStart" },
    ]);
  });

  it("keeps the top and the left in a right-to-left vertical mode", () => {
    // vertical-rl: blocks run right to left, so the left is the block end;
    // lines run down, so the top is the inline start.
    expect(linkingKeeps(SIDES, VERTICAL_RL)).toEqual([
      { keep: "blockEnd", across: "blockStart" },
      { keep: "inlineStart", across: "inlineEnd" },
    ]);
  });

  it("keeps the top and the left where lines run up, sideways-lr", () => {
    // sideways-lr: blocks run left to right, so the left is the block
    // start; lines run up, so the top is the inline end.
    expect(linkingKeeps(SIDES, SIDEWAYS_LR)).toEqual([
      { keep: "blockStart", across: "blockEnd" },
      { keep: "inlineEnd", across: "inlineStart" },
    ]);
    expect(split(SIDEWAYS_LR)).toEqual([
      ["Top", "inlineEnd"],
      ["Right", "blockEnd"],
      ["Bottom", "inlineStart"],
      ["Left", "blockStart"],
    ]);
  });
});
