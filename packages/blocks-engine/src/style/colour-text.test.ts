import { describe, expect, it } from "vitest";

import { codeNameOf, readColourLine, readColourValue } from "./colour-text";

describe("a color value written as text", () => {
  it.each([
    // Hex in each length, stored as the color picker stores it: lower case,
    // six digits, eight only when the color is not opaque.
    ["#FFFBE0", "#fffbe0"],
    ["#abc", "#aabbcc"],
    ["#ABCD", "#aabbccdd"],
    ["#11223380", "#11223380"],
    ["#AABBCCFF", "#aabbcc"],
    ["#abcf", "#aabbcc"],
    // rgb() and rgba(), in the comma and the space syntax.
    ["rgb(255 251 224)", "#fffbe0"],
    ["rgb(255, 251, 224)", "#fffbe0"],
    ["RGB(30 64 175)", "#1e40af"],
    ["rgb(100% 0% 0%)", "#ff0000"],
    ["rgba(255, 0, 0, 0.5)", "#ff000080"],
    ["rgb(255 0 0 / 50%)", "#ff000080"],
    ["rgba(255 0 0 / 1)", "#ff0000"],
    // hsl() and hsla(), with a hue in degrees or another angle unit.
    ["hsl(120 100% 25%)", "#008000"],
    ["hsl(120, 100%, 25%)", "#008000"],
    ["hsl(0deg 100% 50%)", "#ff0000"],
    ["hsl(0.5turn 100% 50%)", "#00ffff"],
    ["hsl(-120 100% 50%)", "#0000ff"],
    ["hsla(120, 100%, 25%, 0.5)", "#00800080"],
    ["hsl(120 100% 25% / 50%)", "#00800080"],
    ["  #FFFBE0  ", "#fffbe0"],
  ])("reads %s as %s", (text, stored) => {
    expect(readColourValue(text)).toEqual({ ok: true, value: stored });
  });

  it.each([
    ["#12345", "#12345 isn't a color: use 3, 4, 6 or 8 hex digits."],
    ["#ggg", "#ggg isn't a color: use 3, 4, 6 or 8 hex digits."],
    [
      "rgb(300 0 0)",
      "rgb(300 0 0) isn't a color: rgb() takes three numbers from 0 to 255.",
    ],
    [
      "rgb(0 0)",
      "rgb(0 0) isn't a color: rgb() takes three numbers from 0 to 255.",
    ],
    // The two syntaxes are never mixed: a browser drops this one.
    [
      "rgb(0 0 0 0.5)",
      "rgb(0 0 0 0.5) isn't a color: rgb() takes three numbers from 0 to 255.",
    ],
    [
      "rgb(255, 0%, 0)",
      "rgb(255, 0%, 0) isn't a color: rgb() takes three numbers from 0 to 255.",
    ],
    [
      "rgba(0, 0, 0, 2)",
      "rgba(0, 0, 0, 2) isn't a color: its alpha must be from 0 to 1, or 0% to 100%.",
    ],
    [
      "hsl(120 150% 50%)",
      "hsl(120 150% 50%) isn't a color: saturation and lightness go from 0% to 100%.",
    ],
    [
      "hsl(120, 100, 50)",
      "hsl(120, 100, 50) isn't a color: hsl() takes a hue and two percentages.",
    ],
    [
      "hsl(red 50% 50%)",
      "hsl(red 50% 50%) isn't a color: hsl() takes a hue and two percentages.",
    ],
    ["blue-ish", "blue-ish isn't a color."],
    ["", "No color value."],
  ])("refuses %s, saying why", (text, reason) => {
    expect(readColourValue(text)).toEqual({ ok: false, reason });
  });
});

describe("a pasted line: a name and a color, or a color alone", () => {
  it.each([
    ["Yellow 50 #FFFBE0", "Yellow 50", "#fffbe0"],
    ["Yellow 50: #FFFBE0", "Yellow 50", "#fffbe0"],
    ["--yellow-50: #fffbe0;", "yellow-50", "#fffbe0"],
    ["yellow-50 = rgb(255 251 224)", "yellow-50", "#fffbe0"],
    ["Deep Blue\trgb(30, 64, 175)", "Deep Blue", "#1e40af"],
    ["  Accent Pink   hsl(120 100% 25%)  ", "Accent Pink", "#008000"],
  ])("reads %j as %s, %s", (line, name, value) => {
    expect(readColourLine(line)).toEqual({ ok: true, raw: line, name, value });
  });

  it("reads a bare value with no name", () => {
    expect(readColourLine("#E6C700")).toEqual({
      ok: true,
      raw: "#E6C700",
      value: "#e6c700",
    });
    expect(readColourLine("--x: #E6C700;")).toEqual({
      ok: true,
      raw: "--x: #E6C700;",
      name: "x",
      value: "#e6c700",
    });
  });

  it("passes over a blank line", () => {
    expect(readColourLine("")).toBeUndefined();
    expect(readColourLine("   \t ")).toBeUndefined();
  });

  it.each([
    ["Primary", "No color value on this line."],
    ["Yellow #fff extra", "No color value on this line."],
    ["Blue 950 #12345", "#12345 isn't a color: use 3, 4, 6 or 8 hex digits."],
    [
      "Red rgb(300 0 0)",
      "rgb(300 0 0) isn't a color: rgb() takes three numbers from 0 to 255.",
    ],
  ])("refuses %j, saying why", (line, reason) => {
    expect(readColourLine(line)).toEqual({ ok: false, raw: line, reason });
  });
});

describe("a code name made from a name as written", () => {
  it.each([
    ["Yellow 50", "yellow-50"],
    ["Deep Blue", "deep-blue"],
    ["Brand", "brand"],
    ["blue-900", "blue-900"],
    ["  Brand   blue!  ", "brand-blue"],
    ["Blue/500", "blue-500"],
    ["Café", "cafe"],
    ["---", ""],
  ])("makes %j into %j", (name, code) => {
    expect(codeNameOf(name)).toBe(code);
  });
});

describe("the code-name rule a new variable's name has always followed", () => {
  /** The rule written out once more, as the oracle a change is held to. */
  const before = (label: string): string =>
    label
      .normalize("NFKD")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "");

  it.each([
    "Yellow 50",
    "  Brand   blue  ",
    "Crème brûlée",
    "Ångström",
    "ﬁne ligature",
    "50 shades",
    "3XL",
    "Blue/500 @ hover!",
    "C++ & C#",
    "already-valid",
    "color.primary",
    "snake_case_name",
    "日本語",
    "",
  ])("makes %j as the rule does", name => {
    expect(codeNameOf(name)).toBe(before(name));
  });
});
