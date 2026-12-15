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
  it("share a line at every width the panel takes, each half its width", () => {
    // A side-by-side row is a type of its own: no width query undoes it.
    expect(FLAT).not.toContain(
      "@container nx-inspector-fields (min-width: 18.5rem)"
    );
    const halves = FLAT.slice(
      FLAT.indexOf('[data-property="minWidth"],'),
      FLAT.indexOf("flex-basis: calc(50% - var(--nx-builder-row-gap) / 2)") + 1
    );
    for (const property of ["minWidth", "maxWidth", "minHeight", "maxHeight"]) {
      expect(halves).toContain(`[data-property="${property}"]`);
    }
  });

  it("leave every other row of the section the whole line", () => {
    expect(FLAT).toContain("> .nx-setting > * { flex: 1 1 100%;");
  });
});

describe("a shortcut's choices under its label", () => {
  // A Button's or an Icon's Size: Small, Medium, Large, and Custom while
  // the values are none of them. Four whole words are too wide beside a
  // label in a narrow panel, so the row is labelled above at every width
  // rather than moving its choices under the label only where they don't
  // fit: a row keeps its type whatever the panel's width.
  const ROW =
    ".nx-style-inspector .nx-inspector__field.nx-inspector__field--choices";

  it("is laid out by the shared row labelled above, with no grid of its own", () => {
    // The row says it is labelled above (`data-row`, from `FieldRow`); a
    // grid of its own would be a second answer to the shared row's question.
    expect(() => ruleBody(ROW)).toThrow();
    expect(() => ruleBody(`${ROW} > .nx-inspector__field-name`)).toThrow();
    expect(() => ruleBody(`${ROW} > .nx-segment`)).toThrow();
    const above = ruleBody('.nx-inspector__field[data-row="above"]');
    expect(above).toContain(
      "grid-template-columns: minmax(0, 1fr) var(--nx-field-end-slot)"
    );
    expect(above).not.toContain("flex-wrap");
  });

  it("puts the label on its own line across the row, the choices under it", () => {
    expect(
      ruleBody(
        '.nx-inspector__field[data-row="above"] > label, .nx-inspector__field[data-row="above"] > .nx-inspector__field-name'
      )
    ).toContain("grid-column: 1 / -1");
    expect(ruleBody('.nx-inspector__field[data-row="above"] > *')).toContain(
      "grid-column: 1"
    );
  });

  it("keeps four whole words in the row at the panel's narrowest", () => {
    // A narrower pad than other choices', so Small, Medium, Large and
    // Custom fit the narrowest panel's row, scrollbar and all.
    const option = ruleBody(`${ROW} .nx-segment__option`);
    expect(option).toContain("padding-inline: 0.25rem");
  });
});
