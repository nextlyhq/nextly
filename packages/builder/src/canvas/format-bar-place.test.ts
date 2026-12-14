/**
 * Where the block toolbar goes while it holds the text buttons, as a rule
 * over boxes, so each case is the layout it describes rather than whatever a
 * browser happened to draw: the toolbar never covers the words being edited.
 *
 * @module format-bar-place.test
 */
import { describe, expect, it } from "vitest";

import { overlaps } from "./canvas-tab-places";
import { textToolbarPlace } from "./format-bar-state";
import type { BarPlacement } from "./toolbar-beneath";

const BAR = { width: 220, height: 32 };
const GAP = 6;
const SCREEN = { top: 0, bottom: 900 };

type Box = { x: number; y: number; width: number; height: number };

/** The rule's place, and the toolbar's box there. */
function placed(
  anyway: BarPlacement,
  block: Box,
  words: Box,
  screen: { top: number; bottom: number } = SCREEN
) {
  const place = textToolbarPlace(anyway, block, words, BAR, screen, GAP);
  return { place, box: { x: place.x, y: place.y, ...BAR } };
}

describe("the block toolbar's place while text is edited", () => {
  it("stays above the block where it goes anyway", () => {
    const block = { x: 100, y: 300, width: 600, height: 80 };
    const words = { x: 120, y: 310, width: 80, height: 20 };
    const anyway: BarPlacement = { x: 100, y: 262, side: "above" };
    expect(placed(anyway, block, words).place).toEqual(anyway);
  });

  it("goes below a block whose first line it would sit over, never over the words", () => {
    // The first block on the page: no room above, so the toolbar would sit
    // inside it, over the first line, where the words are selected.
    const block = { x: 0, y: 0, width: 1000, height: 60 };
    const words = { x: 40, y: 8, width: 80, height: 20 };
    const { place, box } = placed({ x: 4, y: 4, side: "inside" }, block, words);
    expect(place).toEqual({ x: 4, y: 66, side: "below" });
    expect(overlaps(box, words)).toBe(false);
    expect(overlaps(box, block)).toBe(false);
  });

  it("goes below the block even with the caret on a later line, so it does not jump as the caret moves", () => {
    const block = { x: 0, y: 0, width: 1000, height: 120 };
    const words = { x: 40, y: 90, width: 0, height: 20 };
    expect(placed({ x: 4, y: 4, side: "inside" }, block, words).place).toEqual({
      x: 4,
      y: 126,
      side: "below",
    });
  });

  it("stays pinned over a tall block when that is clear of the words, below it being off screen", () => {
    const block = { x: 0, y: -400, width: 1000, height: 2000 };
    const words = { x: 40, y: 500, width: 80, height: 20 };
    const anyway: BarPlacement = { x: 0, y: 6, side: "pinned" };
    expect(placed(anyway, block, words).place).toEqual(anyway);
  });

  it("goes just above the words, never below them, where its place inside the block would cover them", () => {
    // A tall block whose top is just on screen, too near the screen's top
    // for the toolbar above it, with the words selected on its second line.
    const block = { x: 0, y: 20, width: 1000, height: 2000 };
    const words = { x: 40, y: 40, width: 80, height: 20 };
    const anyway: BarPlacement = { x: 4, y: 24, side: "inside" };
    const { place, box } = placed(anyway, block, words);
    expect(place).toEqual({ x: 4, y: 2, side: "inside" });
    expect(box.y).toBeGreaterThanOrEqual(SCREEN.top);
    expect(box.y + box.height).toBeLessThanOrEqual(words.y);
  });

  it("is pinned to the screen's foot over a tall block whose first line is edited at the screen's top", () => {
    // A long Rich text, the page's first block, taller than the screen: no
    // room above it, below it is off screen, and inside its corner or just
    // above the words would cover them or leave the screen.
    const block = { x: 0, y: 0, width: 1000, height: 2000 };
    const words = { x: 40, y: 8, width: 80, height: 20 };
    const anyway: BarPlacement = { x: 4, y: 4, side: "inside" };
    const { place, box } = placed(anyway, block, words);
    expect(place).toEqual({ x: 4, y: 862, side: "pinned" });
    expect(box.y + box.height).toBeLessThanOrEqual(SCREEN.bottom);
    expect(overlaps(box, words)).toBe(false);
  });

  it("is pinned to the screen's foot when its pinned place at the top covers the words", () => {
    const block = { x: 0, y: -400, width: 1000, height: 2000 };
    const words = { x: 40, y: 10, width: 80, height: 20 };
    const anyway: BarPlacement = { x: 0, y: 6, side: "pinned" };
    const { place, box } = placed(anyway, block, words);
    expect(place).toEqual({ x: 0, y: 862, side: "pinned" });
    expect(overlaps(box, words)).toBe(false);
  });

  it("stays on screen, at the foot, where words selected from the top fill it", () => {
    const block = { x: 0, y: 0, width: 1000, height: 2000 };
    const words = { x: 0, y: 8, width: 1000, height: 1500 };
    const anyway: BarPlacement = { x: 4, y: 4, side: "inside" };
    const { place, box } = placed(anyway, block, words);
    expect(place).toEqual({ x: 4, y: 862, side: "pinned" });
    expect(box.y + box.height).toBeLessThanOrEqual(SCREEN.bottom);
  });
});
