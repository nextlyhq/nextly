import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * The lists and quotes of a passage edited in the builder's own fields: the
 * panel's Rich text field and the full editor.
 *
 * The shared editor draws them with no classes of its own, so on the canvas
 * the page's own styles draw them as on the published page. In the builder's
 * fields there is no page: the admin's reset takes a list's markers and a
 * quote's indent away, so the builder's sheet draws them, or a list reads as
 * plain lines. jsdom applies no stylesheet, so the rules are held here.
 *
 * @module edited-passage-styles.test
 */
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
);

/** Every rule as its selector and body, with comments taken out. */
function rules(): { selector: string; body: string }[] {
  const sheet = CHROME.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
    selector: (match[1] ?? "").replace(/\s+/g, " ").trim(),
    body: match[2] ?? "",
  }));
}

/** The body of every rule whose selector names `field` and `element`. */
function drawn(field: string, element: RegExp): string {
  return rules()
    .filter(
      rule => rule.selector.includes(field) && element.test(rule.selector)
    )
    .map(rule => rule.body)
    .join("\n");
}

describe("a passage's lists and quotes in the builder's own fields", () => {
  for (const field of [
    ".nx-inspector__rich-text",
    ".nx-rich-text-editor__page",
  ]) {
    it(`draws a list's markers in ${field}`, () => {
      const lists = drawn(field, /\bul\b|\bol\b/);
      expect(lists).toMatch(/list-style-type:\s*revert/);
      expect(lists).toMatch(/padding-inline-start:/);
    });

    it(`draws a quote's line in ${field}`, () => {
      const quotes = drawn(field, /\bblockquote\b/);
      expect(quotes).toMatch(/border-inline-start:\s*4px solid var\(--nx-/);
      expect(quotes).toMatch(/padding-inline-start:/);
    });
  }
});
