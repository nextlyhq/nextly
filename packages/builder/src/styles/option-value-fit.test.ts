import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * A closed menu's chosen option, words and value ("Section — a themed part
 * of the page" and `<section>`), stays inside its field at the panel's
 * narrowest, and never reads as a word cut to a couple of letters.
 *
 * The field cuts its text with an ellipsis, but the value was an inline box
 * after the words, laid out past the field's clipped end and past the
 * panel's edge: hidden, yet still overflow. Cut to fit beside it, the words
 * then read "Se…". Now the value always shows whole, and the words show
 * beside it, cut, only while 6em of them fit; with less room they wrap onto
 * a line the one-line box hides, and the value shows alone.
 *
 * jsdom lays nothing out, so this reads the rules as written; the browser
 * specs `builder-option-value-fit` and `builder-panel-quality` measure the
 * field in the panel.
 *
 * @module styles/option-value-fit.test
 */
const HERE = dirname(fileURLToPath(import.meta.url));

const CSS = readFileSync(join(HERE, "inspector-fields.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);

/** The declarations of the first rule whose selector list holds `selector`. */
function ruleOf(selector: string): Map<string, string> {
  for (const [, prelude, body] of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (prelude ?? "")
      .split(",")
      .map(each => each.replace(/\s+/g, " ").trim());
    if (!selectors.includes(selector)) continue;
    const found = new Map<string, string>();
    for (const [, name, value] of (body ?? "").matchAll(
      /([\w-]+)\s*:\s*([^;]+);/g
    )) {
      if (name !== undefined && value !== undefined) {
        found.set(name, value.trim());
      }
    }
    return found;
  }
  return new Map();
}

const VALUE = '[data-slot="select-value"]';

describe("a closed menu's chosen option and its value", () => {
  it("wraps the words and the value in a box one line tall, which hides a second line", () => {
    const row = ruleOf(`${VALUE} > .nx-inspector__option`);
    expect(row.get("display")).toBe("flex");
    expect(row.get("flex-flow")).toBe("row-reverse wrap");
    // Packed at the field's start, the value alone as much as beside words.
    expect(row.get("justify-content")).toBe("flex-end");
    expect(row.get("height")).toBe("1lh");
    expect(row.get("overflow")).toBe("hidden");
    expect(row.get("min-width")).toBe("0");
  });

  it("lays the value out first, so it is the one kept on the line, whole", () => {
    const value = ruleOf(`${VALUE} .nx-inspector__option-value`);
    expect(value.get("order")).toBe("-1");
    expect(value.get("flex")).toBe("none");
    // Never wider than the field, and no margin outside its box.
    expect(value.get("max-width")).toBe("100%");
    expect(value.get("margin-inline-start")).toBe("0");
    expect(value.get("overflow")).toBe("hidden");
    expect(value.get("text-overflow")).toBe("ellipsis");
  });

  it("drops the words where fewer than 6em of them fit, and cuts them with an ellipsis above that", () => {
    const words = ruleOf(`${VALUE} .nx-inspector__option-words`);
    // Wrapping is decided on the base size: 6em, or less for shorter words.
    expect(words.get("flex")).toBe("1 1 6em");
    expect(words.get("max-width")).toBe("max-content");
    // Below 6em they wrap away rather than shrink to a couple of letters,
    // and never wider than the field on the line they wrap to.
    expect(words.get("min-width")).toBe("min(6em, 100%)");
    expect(words.get("overflow")).toBe("hidden");
    expect(words.get("text-overflow")).toBe("ellipsis");
    expect(words.get("white-space")).toBe("nowrap");
    // The gap is inside the words' box, so it goes with them.
    expect(words.get("padding-inline-end")).toBe("0.5rem");
  });
});
