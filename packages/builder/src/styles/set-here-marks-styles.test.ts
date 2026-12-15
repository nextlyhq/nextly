import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * How the block panel marks a value set on the block and a value from
 * elsewhere, asserted against the sheet that decides it: jsdom applies no
 * stylesheet, so a render test passes whatever the sheet says.
 *
 * - A value set here has a dot before its label, always shown, not only
 *   while the field is pointed at or focused; the label keeps its colour.
 * - A value from elsewhere, shown as an empty field's placeholder, reads at
 *   full strength rather than at the half the admin draws a placeholder in,
 *   and its "from …" words are quiet text, not a bordered pill.
 * - "Set here", while on, is drawn pressed.
 *
 * @module set-here-marks-styles.test
 */
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
).replace(/\/\*[\s\S]*?\*\//g, "");

/** A rule's selectors, each on one line: split at the commas between them. */
function selectorsOf(prelude: string): string[] {
  const found = [""];
  let depth = 0;
  for (const letter of prelude) {
    if (letter === "(") depth += 1;
    if (letter === ")") depth -= 1;
    // A comma inside `:is(…)` or `:not(…)` is part of its selector.
    if (letter === "," && depth === 0) found.push("");
    else found[found.length - 1] += letter;
  }
  return found.map(each => each.trim().replace(/\s+/g, " "));
}

/** Every rule of the sheet: its selectors and its declarations. */
function rules(): { selectors: string[]; body: Map<string, string> }[] {
  const found: { selectors: string[]; body: Map<string, string> }[] = [];
  for (const [, prelude, body] of CHROME.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declared = new Map<string, string>();
    for (const [, name, value] of (body ?? "").matchAll(
      /([\w-]+)\s*:\s*([^;]+);/g
    )) {
      declared.set(name ?? "", (value ?? "").trim());
    }
    found.push({
      selectors: selectorsOf(prelude ?? ""),
      body: declared,
    });
  }
  return found;
}

/** The declarations of the last rule naming exactly `selector`. */
function ruleOf(selector: string): Map<string, string> {
  const matched = rules().filter(rule => rule.selectors.includes(selector));
  const last = matched.at(-1);
  if (last === undefined) throw new Error(`no rule for ${selector}`);
  return last.body;
}

/** What the sheet gives `name` on `selector`, the last rule saying it winning. */
function valueOf(selector: string, name: string): string | undefined {
  return rules()
    .filter(rule => rule.selectors.includes(selector) && rule.body.has(name))
    .at(-1)
    ?.body.get(name);
}

const SET_DOT = '.nx-style-inspector__provenance[data-provenance="authored"]';

describe("a value set on this block", () => {
  it("has its dot shown always, before the label's words", () => {
    const dot = ruleOf(SET_DOT);
    expect(dot.get("opacity")).toBe("1");
    expect(dot.get("order")).toBe("-1");
    expect(dot.get("background-color")).toBe("var(--nx-chart-2)");
  });

  it("is never faded back out by a rule naming it", () => {
    // A later rule matching the set dot alone and fading it would undo the
    // rule above without failing it.
    const fading = rules().filter(
      rule =>
        rule.selectors.some(each =>
          each.includes('[data-provenance="authored"]')
        ) && rule.body.get("opacity") === "0"
    );
    expect(fading).toEqual([]);
  });

  it("keeps its label in the label's own colour", () => {
    // Nothing colours a label, or its words, by what its field holds.
    const colouring = rules().filter(
      rule =>
        rule.selectors.some(
          each =>
            /label|field-label-text/.test(each) &&
            /authored|data-own|data-set\b/.test(each)
        ) && rule.body.has("color")
    );
    expect(colouring).toEqual([]);
  });
});

describe("a value from elsewhere", () => {
  it("reads at full strength in an empty field, in the muted text colour", () => {
    const placeholder = ruleOf(
      ".nx-style-inspector .nx-inspector__field input::placeholder"
    );
    expect(placeholder.get("opacity")).toBe("1");
    expect(placeholder.get("color")).toBe("var(--nx-builder-text-muted)");
  });

  it("says where it comes from in quiet words, not in a pill", () => {
    const tag = ruleOf(".nx-style-inspector__source-tag");
    expect(tag.get("color")).toBe("var(--nx-builder-text-muted)");
    expect(tag.has("border")).toBe(false);
    expect(tag.has("opacity")).toBe(false);
  });
});

describe("a value from elsewhere, in its field's box", () => {
  it("is followed by its source in a list, the chevron kept at the end", () => {
    const pair = ruleOf(".nx-style-inspector__with-source");
    expect(pair.get("display")).toBe("flex");
    // The pair counts none of its words in the room the row needs.
    expect(pair.get("flex")).toBe("1 1 0");
    expect(pair.get("inline-size")).toBe("0");
    // The value only as wide as its words, so the source follows them.
    for (const shown of [
      '[data-slot="select-value"]',
      ".nx-font-pick__value",
    ]) {
      const value = ruleOf(
        `.nx-style-inspector .nx-style-inspector__with-source > ${shown}`
      );
      expect(value.get("flex")).toBe("0 1 auto");
      expect(value.get("inline-size")).toBe("auto");
    }
  });

  it("draws a plain number and its source as one box, the value's room its own", () => {
    const box =
      ".nx-inspector__field:not([data-side]) > .nx-style-inspector__numeric:has(> .nx-style-inspector__in-field-tag)";
    expect(ruleOf(box).get("border")).toBe("1px solid var(--nx-input)");
    expect(valueOf(`${box} > input`, "border")).toBe("0");
    // As many characters as `InFieldSource` lets a value have beside it, and
    // no growing, so the source starts where the value ends.
    const value = ruleOf(
      `.nx-style-inspector ${box} > input:first-child:placeholder-shown`
    );
    expect(value.get("flex")).toBe("0 0 calc(5ch + 1rem)");
    expect(value.get("min-width")).toBe("0");
  });

  it("is never hidden for want of room: the label's own is out of sight", () => {
    const tag = ruleOf(".nx-style-inspector__in-field-tag");
    // All the room the value leaves, none of it asked of the label's column.
    expect(tag.get("flex")).toBe("1 1 0");
    expect(tag.get("container-type")).toBe("inline-size");
    // Only a value typed over the placeholder ends it.
    const hiding = rules().filter(
      rule =>
        rule.selectors.some(each =>
          each.includes("nx-style-inspector__in-field-tag")
        ) && rule.body.get("display") === "none"
    );
    expect(hiding.flatMap(rule => rule.selectors)).toEqual([
      ".nx-style-inspector__numeric:has(> input:not(:placeholder-shown)) > .nx-style-inspector__in-field-tag",
      ".nx-style-inspector .nx-position__offsets .nx-style-inspector__numeric > .nx-style-inspector__in-field-tag",
    ]);
    // In a list it is never narrower than "from site", and never hidden.
    const listed = ruleOf(
      ".nx-style-inspector__with-source > .nx-style-inspector__in-field-tag"
    );
    expect(listed.get("min-width")).toBe("3rem");
    expect(listed.get("container-type")).toBe("normal");
  });

  it("is in small quiet words", () => {
    expect(ruleOf(".nx-style-inspector__source-tag").get("font-size")).toBe(
      "0.65625rem"
    );
  });
});

describe("a value from elsewhere, said with its label", () => {
  const ROW =
    '.nx-style-inspector .nx-inspector__field[data-row="beside"]:not( :has(.nx-style-inspector__in-field-tag) ) > :is(label, .nx-inspector__field-name)';

  it("takes the line under the label's words, the whole column wide", () => {
    expect(
      ruleOf(`${ROW}:has( > .nx-style-inspector__source-tag )`).get("flex-wrap")
    ).toBe("wrap");
    const tag = ruleOf(`${ROW} > .nx-style-inspector__source-tag`);
    expect(tag.get("flex")).toBe("0 0 100%");
    expect(tag.get("order")).toBe("1");
  });

  it("goes out of sight while something is typed, its line kept", () => {
    const typed = ruleOf(
      '.nx-style-inspector .nx-inspector__field:has( input[placeholder]:not([placeholder=""], :placeholder-shown) ) > label > .nx-style-inspector__source-tag'
    );
    expect(typed.get("visibility")).toBe("hidden");
    expect(typed.has("display")).toBe(false);
  });

  it("makes the row no taller: both lines fit the control's height", () => {
    const rem = (value: string | undefined): number =>
      Number(/^([\d.]+)rem$/.exec(value ?? "")?.[1]);
    const token = (name: string): number =>
      rem(new RegExp(`${name}:\\s*([^;]+);`).exec(CHROME)?.[1]?.trim());
    const tag = ruleOf(`${ROW} > .nx-style-inspector__source-tag`);
    const lines =
      token("--nx-builder-line-height") + rem(tag.get("line-height"));
    expect(lines).toBeGreaterThan(0);
    // The room its letters have past that line, given back to the row.
    expect(tag.get("padding-block")).toBe("1px");
    expect(tag.get("margin-block")).toBe("-1px");
    expect(lines).toBeLessThanOrEqual(token("--nx-builder-control-height"));
  });
});

describe("a colour field", () => {
  it("is not widened by a source in its box, so its label keeps its column", () => {
    // A rule sizing the colour's input by its own text made the control
    // wider than its column at the narrowest panel, over the label.
    const naming = rules().filter(rule =>
      rule.selectors.some(
        each =>
          each.includes("nx-colour-suggest") && each.includes("in-field-tag")
      )
    );
    expect(naming).toEqual([]);
  });
});

describe("Set here", () => {
  it("looks on while it is on", () => {
    const on = ruleOf('.nx-settings-search__toggle[aria-pressed="true"]');
    expect(on.get("background")).toBe("var(--nx-foreground)");
    expect(on.get("color")).toBe("var(--nx-background)");
  });
});
