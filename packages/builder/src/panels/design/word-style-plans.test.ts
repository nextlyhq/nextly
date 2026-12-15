import type { WordStyle } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  addWordStyle,
  changeWordStyle,
  moveWordStyle,
  removeWordStyle,
} from "./word-style-plans";

const ACCENT: WordStyle = {
  id: "accent",
  name: "Accent",
  size: 112,
  color: { $token: "color.primary" },
};
const SMALL: WordStyle = {
  id: "small-print",
  name: "Small print",
  size: 78,
  color: "#666666",
};

describe("adding a word style", () => {
  it("makes its id from its name and puts it last", () => {
    expect(
      addWordStyle([ACCENT], { name: " Big number ", size: 190, weight: 800 })
    ).toEqual({
      id: "big-number",
      list: [
        ACCENT,
        { id: "big-number", name: "Big number", size: 190, weight: 800 },
      ],
    });
  });

  it("gives a new id where a renamed style still holds its first one", () => {
    const renamed = { ...ACCENT, name: "Brand words" };
    const plan = addWordStyle([renamed], { name: "Accent", size: 120 });
    expect("id" in plan && plan.id).toBe("accent-2");
  });

  it("refuses no name, a name another style has, and a size out of range", () => {
    expect(addWordStyle([], { name: "  ", size: 112 })).toEqual({
      refused: "Type a name first.",
    });
    expect(addWordStyle([ACCENT], { name: "accent", size: 112 })).toEqual({
      refused: 'Another word style is already called "accent".',
    });
    for (const size of [49, 301, Number.NaN]) {
      expect(addWordStyle([], { name: "Huge", size })).toEqual({
        refused: "Type a size from 50 to 300.",
      });
    }
  });
});

describe("changing a word style", () => {
  it("keeps its id and its place when it is renamed or restyled", () => {
    const plan = changeWordStyle([ACCENT, SMALL], "accent", {
      name: "Brand words",
      size: 125,
      weight: 700,
    });
    expect(plan).toEqual({
      id: "accent",
      list: [
        { id: "accent", name: "Brand words", size: 125, weight: 700 },
        SMALL,
      ],
    });
  });

  it("refuses another style's name, but not its own", () => {
    expect(
      changeWordStyle([ACCENT, SMALL], "accent", {
        ...ACCENT,
        name: "Small print",
      })
    ).toEqual({
      refused: 'Another word style is already called "Small print".',
    });
    expect(
      "list" in
        changeWordStyle([ACCENT], "accent", { ...ACCENT, name: "ACCENT" })
    ).toBe(true);
  });
});

describe("ordering and removing word styles", () => {
  it("moves one up or down, and leaves an end as it is", () => {
    expect(moveWordStyle([ACCENT, SMALL], "small-print", -1)).toEqual([
      SMALL,
      ACCENT,
    ]);
    expect(moveWordStyle([ACCENT, SMALL], "accent", 1)).toEqual([
      SMALL,
      ACCENT,
    ]);
    expect(moveWordStyle([ACCENT, SMALL], "accent", -1)).toEqual([
      ACCENT,
      SMALL,
    ]);
  });

  it("removes one by its id", () => {
    expect(removeWordStyle([ACCENT, SMALL], "accent")).toEqual([SMALL]);
  });
});
