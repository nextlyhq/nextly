/**
 * A shadow read as CSS reads it: its layers, and in each layer the parts an
 * author would set as fields, and what is certainly wrong with one.
 */
import { describe, expect, it } from "vitest";

import { shadowLayerParts } from "./css-value";
import {
  shadowColourOpacity,
  writeShadowColourOpacity,
} from "./css-value-shadow";
import { emitTokenBlocks, type SiteTokenSet } from "./site-tokens";
import { checkTokenKind, tokenKindExample } from "./site-token-kind";

/** Each layer's parts as `kind:text`, the shape a reader compares. */
function partsOf(text: string): string[][] {
  return shadowLayerParts(text).map(layer =>
    layer.map(part => `${part.kind}:${part.text}`)
  );
}

describe("a shadow's layers and parts", () => {
  it("reads one layer's sizes and colour", () => {
    expect(partsOf("0 4px 12px rgba(0, 0, 0, 0.2)")).toEqual([
      ["length:0", "length:4px", "length:12px", "colour:rgba(0, 0, 0, 0.2)"],
    ]);
  });

  it("splits layers at the commas between them, not inside a function", () => {
    expect(
      partsOf("inset 0 1px 0 rgba(255,255,255,.2), 0 2px 4px #0003")
    ).toEqual([
      [
        "inset:inset",
        "length:0",
        "length:1px",
        "length:0",
        "colour:rgba(255,255,255,.2)",
      ],
      ["length:0", "length:2px", "length:4px", "colour:#0003"],
    ]);
  });

  it("keeps a reference apart from a colour, since it may stand for either", () => {
    expect(partsOf("0 2px 4px var(--site-color-text)")).toEqual([
      [
        "length:0",
        "length:2px",
        "length:4px",
        "reference:var(--site-color-text)",
      ],
    ]);
  });

  it("names a size through a function, a bare number and a word for what they are", () => {
    expect(partsOf("calc(1px + 1px) 2 shady")).toEqual([
      ["function:calc(1px + 1px)", "unitless:2", "unknown:shady"],
    ]);
  });

  it("reads a negative offset with its amount", () => {
    const [layer] = shadowLayerParts("-2px 3px");
    expect(layer?.map(part => part.amount)).toEqual([-2, 3]);
  });
});

describe("a shadow variable's value", () => {
  it.each([
    "0 1px 2px rgba(0,0,0,.2)",
    "none",
    "inset 0 1px 0 #fff",
    "0 1px 2px red, inset 0 0 0 1px var(--site-color-border)",
    "0 0 0 1px currentcolor",
    "1px 2px",
    "0 2px 4px 1px #000",
    // A size through a function this does not compute still passes.
    "calc(1px + 2px) 2px 4px #000",
    "var(--shadow-a), 0 1px 2px #000",
    // Its third size may be anywhere once a variable comes first.
    "var(--x) -2px 4px #000",
    "inherit",
  ])("stays quiet about %s", value => {
    expect(checkTokenKind("shadow", value)).toBeUndefined();
  });

  it.each([
    ["0 4px 12pxred", '"12pxred", which is not a size or a colour'],
    ["0 4 12px #000", '"4", a number with no unit where a size goes'],
    ["0 2px banana", '"banana", which is not a size or a colour'],
    ["4px #000", "no X and Y offset"],
    ["1px 2px 3px 4px 5px #000", "more than four sizes"],
    ["0 2px 4px red blue", "two colours"],
    ["0 2px -4px #000", "a negative blur"],
    ["0 2px 4px #000,", "an empty layer"],
    ["inset inset 0 2px", '"inset" twice'],
    // A blur written as a number before a variable is still certain.
    ["0 4px -12px var(--site-color-text)", "a negative blur"],
    ["inset 0 4px -1px var(--site-color-text)", "a negative blur"],
    ["0 2px 20deg #000", '"20deg", which is not a size or a colour'],
  ])("says what is wrong with %s", (value, said) => {
    expect(checkTokenKind("shadow", value)).toContain(said);
  });

  it("offers an example to copy", () => {
    expect(tokenKindExample("shadow")).toBe(
      "a shadow, such as 0 2px 4px rgba(0, 0, 0, 0.2)"
    );
  });
});

describe("a layer colour at an opacity", () => {
  it("writes a colour variable at 10% as a mix with transparent, and reads it back", () => {
    const css = writeShadowColourOpacity("var(--site-ink)", 10);
    expect(css).toBe("color-mix(in srgb, var(--site-ink) 10%, transparent)");
    expect(shadowColourOpacity(css)).toEqual({
      colour: "var(--site-ink)",
      opacity: 10,
    });
  });

  it("writes a colour of its own the same way, and reads it back", () => {
    const css = writeShadowColourOpacity("#0f172a", 35.5);
    expect(css).toBe("color-mix(in srgb, #0f172a 35.5%, transparent)");
    expect(shadowColourOpacity(css)).toEqual({
      colour: "#0f172a",
      opacity: 35.5,
    });
  });

  it("writes the colour itself at 100%, and holds the opacity to 0-100", () => {
    expect(writeShadowColourOpacity("var(--site-ink)", 100)).toBe(
      "var(--site-ink)"
    );
    expect(writeShadowColourOpacity("red", 140)).toBe("red");
    // An opacity that rounds to 100 is the colour whole.
    expect(writeShadowColourOpacity("red", 99.996)).toBe("red");
    // A function name in capitals is the same function.
    expect(
      shadowColourOpacity(
        "color-mix(in srgb, VAR(--site-ink) 10%, transparent)"
      )
    ).toEqual({ colour: "VAR(--site-ink)", opacity: 10 });
    // No finite number: the colour whole, never "NaN%".
    expect(writeShadowColourOpacity("red", Number.NaN)).toBe("red");
    expect(writeShadowColourOpacity("red", Number.POSITIVE_INFINITY)).toBe(
      "red"
    );
    expect(writeShadowColourOpacity("red", -5)).toBe(
      "color-mix(in srgb, red 0%, transparent)"
    );
  });

  it("reads only that exact form, so any other mix stays CSS", () => {
    for (const text of [
      "color-mix(in oklch, var(--site-ink) 10%, transparent)",
      "color-mix(in srgb, var(--site-ink) 10%, white)",
      "color-mix(in srgb, var(--site-ink, red) 10%, transparent)",
      "color-mix(in srgb, notacolour 10%, transparent)",
      "color-mix(in srgb, red 120%, transparent)",
      "var(--site-ink)",
      "rgba(0, 0, 0, 0.1)",
    ]) {
      expect(shadowColourOpacity(text), text).toBe(undefined);
    }
  });

  it("reads a colour with commas in it, as the builder's default colour has", () => {
    const css = writeShadowColourOpacity("rgba(0, 0, 0, 0.2)", 10);
    expect(css).toBe("color-mix(in srgb, rgba(0, 0, 0, 0.2) 10%, transparent)");
    expect(shadowColourOpacity(css)).toEqual({
      colour: "rgba(0, 0, 0, 0.2)",
      opacity: 10,
    });
  });

  it("reads 0% as an opacity, and writes 0", () => {
    expect(writeShadowColourOpacity("var(--site-ink)", 0)).toBe(
      "color-mix(in srgb, var(--site-ink) 0%, transparent)"
    );
    expect(
      shadowColourOpacity("color-mix(in srgb, var(--site-ink) 0%, transparent)")
    ).toEqual({ colour: "var(--site-ink)", opacity: 0 });
  });

  it("keeps as CSS what it would not write back the same: 100%, three decimals, an env()", () => {
    for (const text of [
      "color-mix(in srgb, red 100%, transparent)",
      "color-mix(in srgb, red 33.333%, transparent)",
      "color-mix(in srgb, env(--x) 10%, transparent)",
    ]) {
      expect(shadowColourOpacity(text), text).toBe(undefined);
    }
    // Two decimals is what it writes, so it reads them back.
    expect(
      shadowColourOpacity("color-mix(in srgb, red 33.33%, transparent)")
    ).toEqual({ colour: "red", opacity: 33.33 });
  });

  it("is one colour part of a layer, so the shadow check takes it", () => {
    const [layer] = shadowLayerParts(
      "0 4px 12px color-mix(in srgb, var(--site-ink) 10%, transparent)"
    );
    expect(layer?.map(part => part.kind)).toEqual([
      "length",
      "length",
      "length",
      "colour",
    ]);
  });
});

describe("a shadow coloured by a variable at an opacity, compiled", () => {
  const set: SiteTokenSet = {
    tokens: [
      {
        name: "color.ink",
        kind: "color",
        values: { light: "#111111", dark: "#eeeeee" },
      },
      {
        name: "shadow.soft",
        kind: "shadow",
        values: {
          light: `0 4px 12px ${writeShadowColourOpacity("var(--site-color-ink)", 10)}`,
        },
      },
    ],
  };
  const SOFT =
    "--site-shadow-soft:0 4px 12px color-mix(in srgb, var(--site-color-ink) 10%, transparent)";

  /** Each block's selector and its declarations, as the sheet lists them. */
  function blocksOf(css: string): { selector: string; body: string }[] {
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
      selector: (match[1] ?? "").replace(/^@media[^{]*\{/, "").trim(),
      body: match[2] ?? "",
    }));
  }

  it("is declared again in every mode's block, beside the colour's value there, so it draws the colour's dark value in dark mode", () => {
    const blocks = blocksOf(emitTokenBlocks(set, ":root").css);
    // Light, device-dark, dark, and the light marker.
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      expect(block.body, block.selector).toContain(SOFT);
    }
    // Where the shadow is declared in dark, the colour it mixes is dark.
    expect(blocks[1]?.body).toContain("--site-color-ink:#eeeeee");
    expect(blocks[2]?.body).toContain("--site-color-ink:#eeeeee");
    expect(blocks[0]?.body).toContain("--site-color-ink:#111111");
    // And each block is the mode it says: the device's dark preference wraps
    // the dark value, ahead of it in the sheet.
    const css = emitTokenBlocks(set, ":root").css;
    const darkMedia = css.search(/prefers-color-scheme:\s*dark/);
    expect(darkMedia).toBeGreaterThan(-1);
    expect(darkMedia).toBeLessThan(css.indexOf("--site-color-ink:#eeeeee"));
    expect(css.indexOf("--site-color-ink:#111111")).toBeLessThan(darkMedia);
  });
});
