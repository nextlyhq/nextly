import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * A Form's field list stays within the right panel however long a label is.
 *
 * The rows are a grid's items, and a grid item's automatic minimum width is
 * its content's, so one long unbroken label widened the whole column past the
 * panel and the label's own "…" never applied. The column is held to the list
 * (`minmax(0, 1fr)`) and each row may shrink below its content, so the label
 * is cut with "…" inside its row instead.
 *
 * The row's own controls keep their size: the label takes all of the room a
 * long label lacks, so a row with a 300-letter label has its handle and
 * Remove exactly where every other row has them. A flex item shrinks by its
 * share of its basis, and a long label's share was so large that the handle
 * and Remove shrank too, a few pixels further out than in a short row.
 *
 * jsdom lays nothing out, so this reads the rules as written; the browser
 * spec `builder-form-long-words` measures the rows in the panel.
 *
 * @module styles/form-fields-overflow.test
 */
const HERE = dirname(fileURLToPath(import.meta.url));

const CSS = readFileSync(join(HERE, "form-fields.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);

/** The declarations of the first rule whose selector list holds `selector`. */
function ruleOf(selector: string): Map<string, string> {
  for (const [, prelude, body] of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (prelude ?? "").split(",").map(each => each.trim());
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

describe("a Form's field list in the panel", () => {
  it("holds its column to the list's width, not its widest label", () => {
    expect(ruleOf(".nx-form-fields").get("grid-template-columns")).toBe(
      "minmax(0, 1fr)"
    );
    expect(ruleOf(".nx-form-fields__rows").get("grid-template-columns")).toBe(
      "minmax(0, 1fr)"
    );
  });

  it("lets a row shrink below its label, which is cut with an ellipsis", () => {
    expect(ruleOf(".nx-form-fields__row").get("min-width")).toBe("0");
    const label = ruleOf(".nx-form-fields__label");
    expect(label.get("overflow")).toBe("hidden");
    expect(label.get("text-overflow")).toBe("ellipsis");
    expect(label.get("white-space")).toBe("nowrap");
  });

  it("keeps the handle and Remove at their size beside a long label", () => {
    expect(ruleOf(".nx-form-fields__grip").get("flex-shrink")).toBe("0");
    expect(ruleOf(".nx-form-fields__remove").get("flex-shrink")).toBe("0");
    // The label's button takes the row's room from nothing, not from its
    // label's whole width, so it alone gives way.
    expect(ruleOf(".nx-form-fields__title").get("flex")).toBe("1 1 0");
    expect(ruleOf(".nx-form-fields__title").get("min-inline-size")).toBe("0");
  });
});
