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
