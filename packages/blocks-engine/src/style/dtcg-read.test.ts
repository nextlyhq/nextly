/**
 * Importing a kit as people have one: names written with spaces and
 * capitals, colors as plain hex, `rgb()` or `hsl()` strings, colors nested
 * in groups, and a value that can't be imported saying what would work.
 */
import { describe, expect, it } from "vitest";

import { readColourLine } from "./colour-text";
import { NEXTLY_EXTENSION, dtcgToTokens } from "./dtcg";
import { isAuthorableTokenName } from "./site-tokens";

/** The lines a read said. */
const said = (document: unknown): string[] =>
  dtcgToTokens(document).issues.map(line => line.message);

describe("a name written with spaces and capitals", () => {
  it('imports "Yellow 50" with that name as its label and a valid code name', () => {
    const [token] = dtcgToTokens({
      "Yellow 50": { $type: "color", $value: "#FFFBE0" },
    }).tokens;
    expect(token).toMatchObject({ name: "yellow-50", label: "Yellow 50" });
    expect(isAuthorableTokenName(token?.name ?? "")).toBe(true);
  });

  it("builds every part of a grouped name, keeping the last as the label", () => {
    const [token] = dtcgToTokens({
      Brand: { "Deep Blue": { $type: "color", $value: "#1E40AF" } },
    }).tokens;
    expect(token).toMatchObject({
      name: "brand.deep-blue",
      label: "Deep Blue",
      group: "Brand",
    });
  });

  it("keeps a name already usable as it was, with no label of its own", () => {
    const [token] = dtcgToTokens({
      color: { "blue-900": { $type: "color", $value: "#1E40AF" } },
    }).tokens;
    expect(token?.name).toBe("color.blue-900");
    expect(token).not.toHaveProperty("label");
  });

  it("names any kind this way, not colors only", () => {
    const [token] = dtcgToTokens({
      Spacing: {
        "Stack M": { $type: "dimension", $value: { value: 16, unit: "px" } },
      },
    }).tokens;
    expect(token).toMatchObject({ name: "spacing.stack-m", label: "Stack M" });
    // A group is a color's alone.
    expect(token).not.toHaveProperty("group");
  });

  it("keeps the label this site stated over the name as written", () => {
    const [token] = dtcgToTokens({
      "Yellow 50": {
        $type: "color",
        $value: "#FFFBE0",
        $extensions: { [NEXTLY_EXTENSION]: { label: "Sun" } },
      },
    }).tokens;
    expect(token?.label).toBe("Sun");
  });

  it("says what would work for a name with nothing to make a code name from", () => {
    const document = { Brand: { "★★": { $type: "color", $value: "#1E40AF" } } };
    expect(dtcgToTokens(document).tokens).toEqual([]);
    expect(said(document)).toContain(
      "Brand / ★★: “★★” has no letters A to Z or numbers to make a code name from. Use a name like Brand blue and a value like #1E40AF."
    );
  });

  it("names two colors written alike in two groups by their whole path", () => {
    // "Light" under Primary and under Secondary: the last part alone would
    // name two variables alike, which the import then refuses whole.
    const tokens = dtcgToTokens({
      Primary: {
        Light: { $type: "color", $value: "#93C5FD" },
        Dark: { $type: "color", $value: "#1E3A8A" },
      },
      Secondary: {
        Light: { $type: "color", $value: "#FDE68A" },
        Base: { $type: "color", $value: "#F59E0B" },
      },
    }).tokens;
    expect(tokens.map(token => [token.name, token.label])).toEqual([
      ["primary.light", "Primary Light"],
      ["primary.dark", "Dark"],
      ["secondary.light", "Secondary Light"],
      ["secondary.base", "Base"],
    ]);
  });

  it("tells a written label from a name already shown alike", () => {
    // `color.blue` shows as "Blue" by its code name; "Brand" / "Blue" is
    // written "Blue". The written one takes its path.
    const tokens = dtcgToTokens({
      color: { blue: { $type: "color", $value: "#0000FF" } },
      Brand: { Blue: { $type: "color", $value: "#1E40AF" } },
    }).tokens;
    expect(tokens.map(token => [token.name, token.label])).toEqual([
      ["color.blue", undefined],
      ["brand.blue", "Brand Blue"],
    ]);
  });

  it("leaves a label this site stated as it is, whatever repeats", () => {
    const own = (label: string) => ({
      $type: "color",
      $value: "#1E40AF",
      $extensions: { [NEXTLY_EXTENSION]: { label } },
    });
    const tokens = dtcgToTokens({
      A: { Light: own("Light") },
      B: { Light: own("Light") },
    }).tokens;
    expect(tokens.map(token => token.label)).toEqual(["Light", "Light"]);
  });
});

describe("a color given as a string", () => {
  it.each([
    ["#FFFBE0", "#fffbe0"],
    ["#fb0", "#ffbb00"],
    ["rgb(30 64 175)", "#1e40af"],
    ["rgba(30, 64, 175, 0.5)", "#1e40af80"],
    ["hsl(120 100% 25%)", "#008000"],
    ["hsla(120, 100%, 25%, 0.5)", "#00800080"],
  ])("reads %s as that color", (value, stored) => {
    const [token] = dtcgToTokens({
      c: { $type: "color", $value: value },
    }).tokens;
    expect(token?.values).toEqual({ light: stored });
  });

  it("still reads the 2025 object form beside them", () => {
    const [token] = dtcgToTokens({
      c: {
        $type: "color",
        $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000FF" },
      },
    }).tokens;
    expect(token?.values).toEqual({ light: "#0000FF" });
  });

  it("says what would work for a value that isn't a color", () => {
    const document = {
      Brand: { "Accent 2": { $type: "color", $value: "blue-ish" } },
      "bad one": { $type: "color", $value: "not a color" },
    };
    expect(dtcgToTokens(document).tokens).toEqual([]);
    expect(said(document)).toEqual([
      "Brand / Accent 2: “blue-ish” isn't a color. Use a name like Brand blue and a value like #1E40AF.",
      "bad one: “not a color” isn't a color. Use a name like Brand blue and a value like #1E40AF.",
    ]);
  });

  it("says the same of an object form it can't read", () => {
    expect(
      said({
        c: {
          $type: "color",
          $value: { colorSpace: "srgb", components: [2, 0, 0] },
        },
      })
    ).toEqual([
      "c: its value isn't a color. Use a name like Brand blue and a value like #1E40AF.",
    ]);
  });
});

describe("pasted lines and imported strings read alike", () => {
  // Every form a value takes, good and bad: whatever one path accepts the
  // other accepts, as the same color, and what one refuses the other refuses.
  const forms = [
    "#FFFBE0",
    "#abc",
    "#ABCD",
    "#11223380",
    "#12345",
    "#ggg",
    "rgb(255 251 224)",
    "rgb(255, 251, 224)",
    "rgba(255, 0, 0, 0.5)",
    "rgb(255 0 0 / 50%)",
    "rgb(100% 0% 0%)",
    "rgb(300 0 0)",
    "rgb(0 0 0 0.5)",
    "hsl(120 100% 25%)",
    "hsla(120, 100%, 25%, 0.5)",
    "hsl(0.5turn 100% 50%)",
    "hsl(120 150% 50%)",
    "hsl(120, 100, 50)",
    "blue-ish",
  ];

  it.each(forms)("%s", form => {
    const pasted = readColourLine(`Yellow 50 ${form}`);
    const [imported] = dtcgToTokens({
      "Yellow 50": { $type: "color", $value: form },
    }).tokens;
    expect(imported?.values.light).toBe(
      pasted?.ok === true ? pasted.value : undefined
    );
  });
});

describe("colors nested in groups", () => {
  const kit = {
    Brand: {
      "Yellow 50": { $type: "color", $value: "#FFFBE0" },
      "Deep Blue": { $type: "color", $value: "rgb(30 64 175)" },
    },
    Neutrals: { $type: "color", "Neutral 0": { $value: "#FFFFFF" } },
    "Accent Pink": { $type: "color", $value: "hsl(330 80% 60%)" },
  };

  it("takes each top-level group as the color's group, as written", () => {
    const groups = dtcgToTokens(kit).tokens.map(token => [
      token.label,
      token.group,
    ]);
    expect(groups).toEqual([
      ["Yellow 50", "Brand"],
      ["Deep Blue", "Brand"],
      ["Neutral 0", "Neutrals"],
      ["Accent Pink", undefined],
    ]);
  });

  it("uses the top-level group however deep the color sits", () => {
    const [token] = dtcgToTokens({
      Brand: { Blues: { "Blue 50": { $type: "color", $value: "#EEF3FA" } } },
    }).tokens;
    expect(token).toMatchObject({
      name: "brand.blues.blue-50",
      label: "Blue 50",
      group: "Brand",
    });
  });

  it.each(["color", "colour", "Colors", "COLOURS"])(
    "makes no group of a top-level %s, which only says what the values are",
    word => {
      const [token] = dtcgToTokens({
        [word]: { brand: { $type: "color", $value: "#1E40AF" } },
      }).tokens;
      expect(token).not.toHaveProperty("group");
    }
  );

  it("makes no group of a top-level name a group can't be called", () => {
    // Over the 80 characters a stored group's name may have: the color is
    // asked about instead, rather than refused when the site saves it.
    const long = "g".repeat(81);
    const [token] = dtcgToTokens({
      [long]: { blue: { $type: "color", $value: "#0000FF" } },
    }).tokens;
    expect(token?.name).toBe(`${long}.blue`);
    expect(token).not.toHaveProperty("group");
  });

  it("reads a color with this site's own data for its group alone", () => {
    const own = (data: object) => ({
      $type: "color",
      $value: "#1E40AF",
      $extensions: { [NEXTLY_EXTENSION]: data },
    });
    const [stated, none] = dtcgToTokens({
      Kit: { brand: own({ group: "Brand" }), ink: own({ label: "Ink" }) },
    }).tokens;
    // The group this site stated, not the file's top-level one.
    expect(stated?.group).toBe("Brand");
    // This site writes a group where a color has one, so none means none.
    expect(none).not.toHaveProperty("group");
  });
});
