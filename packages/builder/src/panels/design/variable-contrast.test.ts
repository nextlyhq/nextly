/**
 * A colour's contrast in the Design panel's words: the WCAG 2 ratio to two
 * decimals, and "Readable as text" from 4.5:1, "Large text only" from 3:1,
 * else "Low contrast".
 */
import * as engine from "@nextlyhq/blocks-engine";
import { describe, expect, it, vi } from "vitest";

import {
  contrastLine,
  contrastTable,
  contrastWords,
} from "./variable-contrast";

describe("a colour's contrast, in words", () => {
  it("says #6b7280 on white is 4.83:1, readable as text", () => {
    expect(contrastLine("#6b7280", "#ffffff")).toEqual({
      ratio: "4.83:1",
      band: "Readable as text",
    });
  });

  it("says #e5e7eb on white is 1.24:1, low contrast", () => {
    expect(contrastLine("#e5e7eb", "#ffffff")).toEqual({
      ratio: "1.24:1",
      band: "Low contrast",
    });
  });

  it("says a ratio from 3:1 to under 4.5:1 is for large text only", () => {
    // #949494 on white is 3.03:1.
    expect(contrastLine("#949494", "#ffffff")).toEqual({
      ratio: "3.03:1",
      band: "Large text only",
    });
  });

  it("puts the bands' edges where WCAG does: 4.5 readable, 3 large text", () => {
    // #767676 on white is 4.54:1; #777777 is 4.48:1.
    expect(contrastLine("#767676", "#ffffff")?.band).toBe("Readable as text");
    expect(contrastLine("#777777", "#ffffff")?.band).toBe("Large text only");
  });

  it("says nothing for a colour it cannot read", () => {
    expect(contrastLine("var(--x)", "#ffffff")).toBeUndefined();
    expect(contrastLine("#000000", "banana")).toBeUndefined();
  });
});

describe("the band, from the engine's verdict", () => {
  it("says what the engine's level means, not a second reading of the ratio", () => {
    // A verdict that disagrees with its own ratio: only a band read from the
    // level says "Large text only" here.
    const spy = vi.spyOn(engine, "checkContrast").mockReturnValue({
      ratio: 9,
      level: "AA-large",
      passesBodyText: false,
    });
    try {
      expect(contrastLine("#000000", "#ffffff")?.band).toBe("Large text only");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a colour's contrast table: On background and With text, by Light and Dark", () => {
  const background = { light: "#ffffff", dark: "#0b0f19" };
  const text = { light: "#111827", dark: "#f9fafb" };

  it("measures the colour on Background, and Text on the colour, in each mode", () => {
    const rows = contrastTable(
      { light: "#6b7280", dark: "#9ca3af" },
      { background, text }
    );
    expect(rows.map(row => row.name)).toEqual(["On background", "With text"]);
    const [onBackground, withText] = rows;
    // Each cell is its own pair: light with light, dark with dark.
    expect(onBackground?.cells.light).toEqual(
      contrastLine("#6b7280", "#ffffff")
    );
    expect(onBackground?.cells.dark).toEqual(
      contrastLine("#9ca3af", "#0b0f19")
    );
    expect(withText?.cells.light).toEqual(contrastLine("#111827", "#6b7280"));
    expect(withText?.cells.dark).toEqual(contrastLine("#f9fafb", "#9ca3af"));
    // Distinct figures, so a table that read one mode twice would show it.
    expect(onBackground?.cells.light?.ratio).not.toBe(
      onBackground?.cells.dark?.ratio
    );
  });

  it("keeps the light value in dark mode for a colour with no dark value", () => {
    const [onBackground] = contrastTable(
      { light: "#2563eb" },
      { background, text }
    );
    expect(onBackground?.cells.dark).toEqual(
      contrastLine("#2563eb", "#0b0f19")
    );
  });

  it("leaves out a row whose partner is missing", () => {
    const rows = contrastTable({ light: "#2563eb" }, { text });
    expect(rows.map(row => row.name)).toEqual(["With text"]);
    expect(contrastTable({ light: "#2563eb" }, {})).toEqual([]);
  });

  it("leaves a cell empty where a value can't be read as a colour", () => {
    const [onBackground] = contrastTable(
      { light: "var(--x)", dark: "#000000" },
      { background }
    );
    expect(onBackground?.cells.light).toBeUndefined();
    expect(onBackground?.cells.dark).toBeDefined();
  });
});

describe("one wording for a verdict already made", () => {
  it("reads a verdict as the Design panel reads the pair it came from", () => {
    // A block's colour field has the engine's verdict in hand, not the two
    // colours: the same words for the same pair, whichever reads it.
    for (const [text, background] of [
      ["#6b7280", "#ffffff"],
      ["#949494", "#ffffff"],
      ["#e5e7eb", "#ffffff"],
      ["#111111", "#ffffff"],
    ] as const) {
      const verdict = engine.checkContrast(text, background);
      if (verdict === undefined) throw new Error(`${text} is not a colour`);
      expect(contrastWords(verdict)).toEqual(contrastLine(text, background));
    }
  });
});
