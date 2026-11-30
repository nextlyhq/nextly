/**
 * The Design panel's rows and group headings, as the chrome stylesheet draws
 * them: a variable's name wraps onto a second line and is cut only past it,
 * a value is never cut, a folded group's summary takes the room between its
 * name and its ⋯, and a row's ⋯ is faded at rest by the one rule every row
 * action shares, shown while its row is pointed at, holds focus, or its menu
 * is open.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

const SHEET = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
).replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule as its selector and body, flat: no rule nests another here. */
const RULES = [...SHEET.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
  selector: (match[1] ?? "").replace(/\s+/g, " ").trim(),
  body: match[2] ?? "",
}));

const bodyOf = (selector: string): string =>
  RULES.filter(rule => rule.selector === selector)
    .map(rule => rule.body)
    .join("\n");

describe("a Design row's name and value", () => {
  it("wraps a name onto a second line, and cuts it only past two", () => {
    const name = bodyOf(".nx-vars__name");
    expect(name).toMatch(/-webkit-line-clamp:\s*2/);
    expect(name).toMatch(/overflow-wrap:\s*anywhere/);
    expect(name).not.toMatch(/white-space:\s*nowrap/);
  });

  it("puts the name and the value in one block that wraps, the value under the name where both do not fit", () => {
    expect(bodyOf(".nx-vars__row[data-variable-key]")).toMatch(
      /grid-template-columns:\s*22px minmax\(0, 1fr\)/
    );
    const words = bodyOf(".nx-vars__words");
    expect(words).toMatch(/display:\s*flex/);
    expect(words).toMatch(/flex-wrap:\s*wrap/);
    // The name takes the room there is; the value follows it.
    expect(bodyOf(".nx-vars__words > .nx-vars__name")).toMatch(
      /flex:\s*1 1 9rem/
    );
  });

  it("never cuts a value", () => {
    const chip = bodyOf(".nx-vars__chip");
    expect(chip).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(chip).not.toMatch(/max-width:\s*6rem/);
    expect(chip).toMatch(/overflow-wrap:\s*anywhere/);
    // Whole where the row has room: it moves under its bar before it breaks.
    expect(chip).toMatch(/min-width:\s*min\(100%, max-content\)/);
    expect(bodyOf(".nx-vars__tail")).toMatch(/flex-wrap:\s*wrap/);
    // A colour shown as its expression where no hex says it
    // (color-mix(...)) wraps within the row too.
    const hex = bodyOf(".nx-vars__hex");
    expect(hex).not.toMatch(/text-overflow/);
    expect(hex).not.toMatch(/white-space:\s*nowrap/);
    expect(hex).toMatch(/overflow-wrap:\s*anywhere/);
    expect(hex).toMatch(/max-width:\s*100%/);
  });
});

describe("a folded group's heading", () => {
  it("gives its summary the room between the name and the ⋯", () => {
    expect(bodyOf(".nx-vars__group-strip")).toMatch(/flex:\s*1/);
    expect(bodyOf(".nx-vars__group-summary")).toMatch(/flex:\s*1/);
  });
});

describe("a Design row's ⋯", () => {
  /** The one rule that fades a row's actions at rest, a sort key's ⋯ among them. */
  const fade = RULES.find(
    rule =>
      rule.selector.includes(".nx-list-sort__more") &&
      /:not\(\s*:hover,\s*:focus-within\s*\)/.test(rule.selector) &&
      /opacity:\s*0\s*;/.test(rule.body)
  );

  it("is faded at rest by the one rule every row action shares", () => {
    expect(fade).toBeDefined();
    const selector = fade?.selector ?? "";
    expect(selector).toContain(".nx-vars__line");
    expect(selector).toContain(".nx-vars__group-head");
    expect(selector).toContain(".nx-vars__more");
    // Shown while its own menu is open, wherever the pointer is.
    expect(selector).toContain('[data-state="open"]');
    // One rule: no second one fades the ⋯.
    expect(
      RULES.filter(
        rule =>
          rule.selector.includes("nx-vars__more") &&
          /opacity:\s*0\s*;/.test(rule.body)
      )
    ).toHaveLength(1);
  });
});
