/**
 * The row a position's four offsets are drawn in, as the stylesheet lays it
 * out: two by two at every width the block panel takes, its narrowest
 * included, and four across only where a container has room for four whole
 * fields. Layout itself is measured in the browser; these hold the rules
 * that make it.
 *
 * @module position-offsets-styles.test
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

// Comments replaced by a marker, so a rule's prose never answers for its
// declarations.
const FLAT = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
)
  .replace(/\/\*[\s\S]*?\*\//g, "*/")
  .replace(/\s+/g, " ");

/** The declarations of the one rule with this selector, within some CSS. */
function ruleBody(selector: string, within: string = FLAT): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [
    ...within.matchAll(new RegExp(`(?:}|\\*/|\\{) ?${escaped} \\{`, "g")),
  ];
  if (matches.length !== 1) {
    throw new Error(`${matches.length} rules for selector: ${selector}`);
  }
  const start = (matches[0]?.index ?? 0) + (matches[0]?.[0].length ?? 0);
  return within.slice(start, within.indexOf("}", start));
}

/** The body of the one at-rule opened by `prelude`, braces matched. */
function atRuleBody(prelude: string): string {
  const from = FLAT.indexOf(`${prelude} {`);
  if (from === -1) throw new Error(`no at-rule: ${prelude}`);
  const start = from + prelude.length + 2;
  let depth = 1;
  let at = start;
  while (depth > 0 && at < FLAT.length) {
    if (FLAT[at] === "{") depth += 1;
    if (FLAT[at] === "}") depth -= 1;
    at += 1;
  }
  return FLAT.slice(start, at - 1);
}

/** The block panel's widest field column: a 520px panel less its padding. */
const PANEL_WIDEST_REM = (520 - 24) / 16;

/** The width a container query on the fields asks for, in rem. */
function queriedRem(prelude: string): number {
  const rem = /min-width: ([\d.]+)rem/.exec(prelude)?.[1];
  if (rem === undefined) throw new Error(`no rem width in ${prelude}`);
  return Number(rem);
}

describe("a position's offsets", () => {
  const ROW = ".nx-position__offsets";
  const FOUR = "@container nx-inspector-fields (min-width: 34rem)";

  it("are two by two, outside any query, so the narrowest panel holds them", () => {
    // The side-by-side row's own layout, which the offsets row is.
    expect(ruleBody(".nx-field-pair", FLAT.split(FOUR)[0])).toContain(
      "grid-template-columns: repeat(2, minmax(0, 1fr))"
    );
  });

  it("go four across only where four whole fields fit, wider than the panel gets", () => {
    // The query's first rule opens its body.
    expect(ruleBody(ROW, `{${atRuleBody(FOUR)}`)).toContain(
      "grid-template-columns: repeat(4, minmax(0, 1fr))"
    );
    expect(queriedRem(FOUR)).toBeGreaterThan(PANEL_WIDEST_REM);
  });

  it("put each label over its field, its reset at the label's end, as every side-by-side cell does", () => {
    // The shared cell's layout alone: a Style cell restates none of it.
    expect(() =>
      ruleBody(".nx-style-inspector .nx-field-pair > .nx-inspector__field")
    ).toThrow();
    const cell = ".nx-field-pair > .nx-inspector__field";
    expect(ruleBody(cell)).toContain(
      "grid-template-columns: minmax(0, 1fr) var(--nx-field-end-slot)"
    );
    expect(ruleBody(`${cell} > *`)).toContain("grid-column: 1 / -1");
    const label = ruleBody(`${cell} > :is(label, .nx-inspector__field-name)`);
    expect(label).toContain("grid-row: 1");
    expect(label).toContain("min-block-size: var(--nx-field-end-slot)");
    const end = ruleBody(`${cell} > .nx-inspector__field-end`);
    expect(end).toContain("grid-column: 2");
    expect(end).toContain("grid-row: 1");
  });

  it("let the number give up a character before a field overflows", () => {
    expect(
      ruleBody(
        ".nx-style-inspector .nx-position__offsets .nx-style-inspector__numeric:has(> .nx-style-inspector__unit) > input:first-child"
      )
    ).toContain("min-width: calc(3ch + 0.75rem)");
  });

  it('put "From Desktop" under the field, never the field over its label', () => {
    // Across the cell, after the field: the rule that lays a jump under a
    // beside row's label, the field spanning both lines, is a beside row's.
    expect(
      ruleBody(
        '.nx-style-inspector .nx-inspector__field[data-row="above"] > :is([data-action="jump"], .nx-inspector__error), .nx-style-inspector .nx-field-pair > .nx-inspector__field > [data-action="jump"]'
      )
    ).toContain("grid-column: 1 / -1");
    expect(
      FLAT.match(
        /[^{}]*\[data-action="jump"\]\)[^{}]*\{ grid-row: 1 \/ span 2;/g
      )
    ).toEqual([
      ' .nx-style-inspector .nx-inspector__field[data-row="beside"]:has(> [data-action="jump"]) > :not( label, .nx-inspector__field-name, [data-action="jump"], .nx-inspector__error ) { grid-row: 1 / span 2;',
    ]);
  });

  it("name a value's source on the label's line, not in the number's box", () => {
    expect(
      ruleBody(
        ".nx-style-inspector .nx-position__offsets .nx-style-inspector__numeric > .nx-style-inspector__in-field-tag"
      )
    ).toContain("display: none");
    expect(
      ruleBody(
        ".nx-style-inspector .nx-position__offsets > .nx-inspector__field:has(.nx-style-inspector__in-field-tag) > label .nx-style-inspector__source-tag"
      )
    ).toContain("clip-path: none");
  });
});
