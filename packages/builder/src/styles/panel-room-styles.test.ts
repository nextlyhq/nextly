/**
 * The room the block panel keeps, as the stylesheet draws it: a colour's
 * notes take a line each before they say anything, so a note arriving after
 * a change moves nothing below, and the minimum and maximum of a dimension
 * sit side by side from a 320px panel. Layout itself is measured in the
 * browser; these hold the rules that make it.
 *
 * @module panel-room-styles.test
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

/** The declarations of the one rule whose selector ends a rule or comment. */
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

describe("a colour's notes", () => {
  it("keep a line for each note before it says anything", () => {
    expect(ruleBody(".nx-style-inspector__colour-notes")).toContain(
      "min-block-size: var(--nx-colour-note-line)"
    );
    expect(
      ruleBody('.nx-style-inspector__colour-notes[data-reserve="2"]')
    ).toContain("min-block-size: calc(2 * var(--nx-colour-note-line))");
  });

  it("are one line each, so the room kept is the room they take", () => {
    const note = ruleBody(".nx-style-inspector__colour-notes > *");
    expect(note).toContain("white-space: nowrap");
    expect(note).toContain("text-overflow: ellipsis");
  });

  it("span the whole row, so a note is not squeezed beside the label", () => {
    expect(
      ruleBody(
        ".nx-style-inspector .nx-inspector__field > .nx-style-inspector__colour-notes"
      )
    ).toContain("grid-column: 1 / -1");
  });

  it("sit the same way under a copy's Style row, below its label and menu", () => {
    const notes = ruleBody(
      ".nx-inspector__field--exposed > .nx-style-inspector__colour-notes"
    );
    expect(notes).toContain("grid-column: 1 / -1");
    expect(notes).toContain("grid-row: 2");
  });
});

describe("the minimum and maximum of a dimension", () => {
  const WIDE = "@container nx-inspector-fields (min-width: 18.5rem)";

  it("share a line from a 320px panel, each half its width", () => {
    const wide = atRuleBody(WIDE);
    const halves = wide.slice(0, wide.indexOf("}"));
    for (const property of ["minWidth", "maxWidth", "minHeight", "maxHeight"]) {
      expect(halves).toContain(`[data-property="${property}"]`);
    }
    expect(halves).toContain(
      "flex-basis: calc(50% - var(--nx-builder-row-gap) / 2)"
    );
  });

  it("take a whole line each below that, as every other row does", () => {
    // Outside the query the pairs are rows like any other: the whole line.
    expect(FLAT.split(WIDE)[0]).toContain(
      "> .nx-setting > * { flex: 1 1 100%;"
    );
  });
});

describe("a shortcut's choices beside its label", () => {
  const ROW =
    ".nx-style-inspector .nx-inspector__field.nx-inspector__field--choices";

  it("move under the label where they don't fit beside it", () => {
    const row = ruleBody(ROW);
    expect(row).toContain("display: flex");
    expect(row).toContain("flex-wrap: wrap");
  });

  it("never cut the label to make room, and keep it to the label column", () => {
    const label = ruleBody(`${ROW} > .nx-inspector__field-name`);
    expect(label).toContain("flex: 1000 0 auto");
    expect(label).toContain("max-inline-size: 7.5rem");
  });

  it("keep each choice's words whole, and end where a reset's slot begins", () => {
    const choices = ruleBody(`${ROW} > .nx-segment`);
    expect(choices).toContain("flex: 1 0 auto");
    expect(choices).toContain("margin-inline-end: 2rem");
  });
});
