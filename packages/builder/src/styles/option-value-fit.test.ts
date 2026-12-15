import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * A closed menu's chosen option, words and value ("Section — a themed part
 * of the page" and `<section>`), stays inside its field at the panel's
 * narrowest.
 *
 * The field's value cuts its text with an ellipsis, but the value was an
 * inline box after the words, laid out past the field's clipped end and past
 * the panel's edge: hidden, yet still overflow. The words and the value are
 * two boxes on one line now. The words take what room is left and are cut
 * with an ellipsis; the value keeps its size, and is never wider than the
 * field, with its gap inside its own box so that holds.
 *
 * jsdom lays nothing out, so this reads the rules as written; the browser
 * spec `builder-panel-quality` measures the panel at its narrowest.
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
  it("sets the words and the value side by side on one line", () => {
    const row = ruleOf(`${VALUE} > .nx-inspector__option`);
    expect(row.get("display")).toBe("flex");
    expect(row.get("min-width")).toBe("0");
  });

  it("cuts the words with an ellipsis where the field is narrow", () => {
    const words = ruleOf(`${VALUE} .nx-inspector__option-words`);
    expect(words.get("min-width")).toBe("0");
    expect(words.get("overflow")).toBe("hidden");
    expect(words.get("text-overflow")).toBe("ellipsis");
    expect(words.get("white-space")).toBe("nowrap");
  });

  it("keeps the value's size, never wider than the field, its gap inside its box", () => {
    const value = ruleOf(`${VALUE} .nx-inspector__option-value`);
    expect(value.get("flex")).toBe("none");
    expect(value.get("max-width")).toBe("100%");
    expect(value.get("overflow")).toBe("hidden");
    expect(value.get("text-overflow")).toBe("ellipsis");
    // A margin sits outside the box, so `max-width` would not hold it.
    expect(value.get("margin-inline-start")).toBe("0");
    expect(value.get("padding-inline-start")).toBe("0.5rem");
  });
});
