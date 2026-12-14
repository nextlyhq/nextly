/**
 * A row of choice buttons fills its field column, its options of equal
 * width, in the builder's own stylesheet: a row of words (Arrange, Width)
 * and a strip of icons (Text align, Overflow) alike. Sized to their words,
 * the options left an empty end to the row that read as a missing option.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

// Without its comments, so a comment above a rule is not read as selectors.
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
).replace(/\/\*[\s\S]*?\*\//g, "");

/** The bodies of every rule whose selector list names `selector`, joined. */
function rulesFor(selector: string): string {
  const bodies: string[] = [];
  for (const match of CHROME.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? "").split(",").map(each => each.trim());
    if (selectors.includes(selector)) bodies.push(match[2] ?? "");
  }
  return bodies.join("\n");
}

describe("a row of choices", () => {
  it("lays its options out in equal columns across the row", () => {
    const row = rulesFor(".nx-segment");
    expect(row).toMatch(/display:\s*grid/);
    expect(row).toMatch(/grid-auto-flow:\s*column/);
    expect(row).toMatch(/grid-auto-columns:\s*1fr/);
    // Not shrunk to its options' words.
    expect(row).not.toMatch(/display:\s*inline-flex/);
  });

  it("draws an icon choice centred in its share of the row", () => {
    expect(rulesFor(".nx-segment__option > svg")).toMatch(
      /margin-inline:\s*auto/
    );
  });
});

describe("a strip of icon choices", () => {
  it("grows across the field column rather than keeping its icons' width", () => {
    const strip = rulesFor(".nx-icon-choice__strip");
    expect(strip).toMatch(/flex:\s*1 0 auto/);
    expect(strip).not.toMatch(/flex:\s*none/);
    expect(rulesFor(".nx-icon-choice__group")).toMatch(/flex:\s*1 0 auto/);
  });

  it("shares the room out among its icons equally", () => {
    expect(
      rulesFor(".nx-icon-choice__group > .nx-icon-choice__option")
    ).toMatch(/flex:\s*1 0 auto/);
  });
});
