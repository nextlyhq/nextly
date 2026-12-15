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
      selectors: (prelude ?? "")
        .split(",")
        .map(each => each.trim().replace(/\s+/g, " ")),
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

  it("draws a typed field and its source as one box", () => {
    for (const box of [
      ".nx-inspector__field:not([data-side]) > .nx-style-inspector__numeric:has(> .nx-style-inspector__in-field-tag)",
      ".nx-colour-suggest:has(> .nx-style-inspector__in-field-tag)",
    ]) {
      expect(ruleOf(box).get("border")).toBe("1px solid var(--nx-input)");
      expect(valueOf(`${box} > input`, "border")).toBe("0");
    }
  });

  it("has room to be seen: hidden only well under the room it asks for", () => {
    // The label's own tag is out of sight while this one is in the box, so a
    // tag hidden at the width it asks for would leave the source nowhere.
    const tag = ruleOf(".nx-style-inspector__in-field-tag");
    const asked = /^0 1 ([\d.]+)rem$/.exec(tag.get("flex") ?? "")?.[1];
    const padding = Number.parseFloat(tag.get("padding-inline-end") ?? "");
    const hiddenAt =
      /@container \(max-width: ([\d.]+)rem\) \{\s*\.nx-style-inspector__in-field-tag > \*/.exec(
        CHROME
      )?.[1];
    // What is measured is the room inside the tag's padding.
    expect(Number(asked) - padding).toBeGreaterThan(Number(hiddenAt) + 1);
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

describe("Set here", () => {
  it("looks on while it is on", () => {
    const on = ruleOf('.nx-settings-search__toggle[aria-pressed="true"]');
    expect(on.get("background")).toBe("var(--nx-foreground)");
    expect(on.get("color")).toBe("var(--nx-background)");
  });
});
