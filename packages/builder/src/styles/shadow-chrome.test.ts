/**
 * The shadow control's styles: one size a row, its slider beside its number,
 * so a layer fits the panel at its narrowest; a block's shadow row stacked in
 * the Style tab; admin tokens for every colour and corner, and a preview card
 * that wears only the shadow it shows.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
);

/** Every rule whose selector names the shadow control, with its body. */
function shadowRules(): { selector: string; body: string }[] {
  const sheet = CHROME.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...sheet.matchAll(/([^{}]*\.nx-shadow[^{}]*)\{([^{}]*)\}/g)].map(
    match => ({ selector: (match[1] ?? "").trim(), body: match[2] ?? "" })
  );
}

describe("the shadow control's styles", () => {
  it("are in the chrome stylesheet", () => {
    expect(shadowRules().length).toBeGreaterThan(0);
  });

  it("lays a layer's sizes out one to a row, a slider beside its number, each free to shrink", () => {
    const sizes = shadowRules().find(
      rule => rule.selector === ".nx-shadow__sizes"
    );
    expect(sizes?.body).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    // The slider takes what is left beside the number, and neither holds the
    // row wider than the panel.
    const field = shadowRules().find(
      rule => rule.selector === ".nx-shadow__sizes .nx-shadow__field"
    );
    expect(field?.body).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*[\d.]+rem\)/
    );
  });

  it("stacks a block's shadow row in the Style tab at every width, its label above the builder", () => {
    // Beside a label, each size's number kept its width and its slider shrank
    // to nothing; stacked, the builder has the row.
    const rule = (selector: string) =>
      shadowRules().find(
        each => each.selector.replace(/\s+/g, " ") === selector
      );
    const row =
      ".nx-style-inspector .nx-inspector__field:has(.nx-shadow-field)";
    expect(rule(row)?.body).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+1\.5rem;/
    );
    expect(rule(`${row} > *`)?.body).toMatch(/grid-column:\s*1;/);
    expect(
      rule(
        `${row} > .nx-style-inspector__breakpoint-action[data-action="reset"]`
      )?.body
    ).toMatch(/grid-column:\s*2;[\s\S]*grid-row:\s*2;/);
  });

  it("writes no colour or corner of its own, only the admin's tokens", () => {
    for (const { selector, body } of shadowRules()) {
      expect(body, selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      const radius = /border-radius:\s*([^;]+)/.exec(body)?.[1];
      if (radius !== undefined) {
        expect(radius, selector).toMatch(/var\(--radius/);
      }
    }
  });

  it("keeps a shadow's editor and its colour picker inside the window, scrolling within", () => {
    // Two layers make the variable's editor taller than a laptop window, and
    // the colour picker with its custom colour open is taller still.
    const sheet = CHROME.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const selector of [
      '[data-slot="popover-content"].nx-vars-editor',
      '[data-slot="popover-content"].nx-style-inspector__picker',
    ]) {
      const bodies = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(match => (match[1] ?? "").trim() === selector)
        .map(match => match[2] ?? "")
        .join(";");
      expect(bodies, selector).toMatch(
        /max-height:\s*var\(--radix-popover-content-available-height/
      );
      expect(bodies, selector).toMatch(/overflow-y:\s*auto/);
    }
  });

  it("says a colour's notes at the panel's small size, outside the inspector too", () => {
    const note = shadowRules().find(
      rule => rule.selector === ".nx-shadow .nx-inspector__note"
    );
    expect(note?.body).toMatch(/font-size:\s*var\(--text-xs\)/);
  });

  it("draws a preview card with no shadow of its own, under the one it shows", () => {
    const card = shadowRules().find(
      rule => rule.selector === ".nx-shadow__card"
    );
    expect(card?.body).toBeDefined();
    expect(card?.body).not.toMatch(/box-shadow:/);
  });
});
