/**
 * Where the text format bar goes, as a rule over boxes, so each case is the
 * layout it describes rather than whatever a browser happened to draw: the
 * bar never covers the block bar or the selected words.
 *
 * @module format-bar-place.test
 */
import { describe, expect, it } from "vitest";

import { overlaps } from "./canvas-tab-places";
import { formatBarPlace } from "./format-bar-state";

const BAR = { width: 120, height: 32 };
const GAP = 6;
const WIDTH = 1200;

/** The bar's box at the place the rule picks. */
function placed(
  words: { x: number; y: number; width: number; height: number },
  blockBar?: { x: number; y: number; width: number; height: number }
) {
  return { ...formatBarPlace(words, BAR, WIDTH, blockBar, GAP), ...BAR };
}

describe("the format bar's place", () => {
  it("is just above the words where there is room and nothing there", () => {
    const words = { x: 200, y: 300, width: 80, height: 20 };
    expect(placed(words)).toEqual({ x: 200, y: 262, ...BAR });
  });

  it("is just below the words where above is off the canvas", () => {
    const words = { x: 200, y: 10, width: 80, height: 20 };
    expect(placed(words)).toEqual({ x: 200, y: 36, ...BAR });
  });

  it("is just below the words where the block bar is above them", () => {
    const words = { x: 200, y: 300, width: 80, height: 20 };
    const blockBar = { x: 180, y: 258, width: 300, height: 36 };
    const bar = placed(words, blockBar);
    expect(bar.y).toBe(326);
    expect(overlaps(bar, blockBar)).toBe(false);
    expect(overlaps(bar, words)).toBe(false);
  });

  it("steps past a block bar drawn over the words' block, where it takes both sides", () => {
    // A header's Text at the top of the canvas: no room above the words, and
    // the block bar drawn inside the block, just under them.
    const words = { x: 20, y: 8, width: 80, height: 20 };
    const blockBar = { x: 16, y: 30, width: 300, height: 36 };
    const bar = placed(words, blockBar);
    expect(bar.y).toBe(72);
    expect(overlaps(bar, blockBar)).toBe(false);
    expect(overlaps(bar, words)).toBe(false);
  });

  it("goes above the block bar where it takes both sides of the words", () => {
    // A tall block bar over the words and the room just above and below them.
    const words = { x: 40, y: 200, width: 80, height: 20 };
    const blockBar = { x: 30, y: 150, width: 300, height: 120 };
    const bar = placed(words, blockBar);
    expect(bar.y).toBe(112);
    expect(overlaps(bar, blockBar)).toBe(false);
    expect(overlaps(bar, words)).toBe(false);
  });

  it("keeps the bar inside the canvas sideways", () => {
    const words = { x: 1150, y: 300, width: 40, height: 20 };
    expect(placed(words).x).toBe(WIDTH - BAR.width);
  });
});
