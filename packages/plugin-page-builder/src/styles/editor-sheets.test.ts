/**
 * What the page editor's own sheets (`src/styles/editor/*.css`) may read and
 * how they draw focus.
 *
 * Asserted over the source: jsdom applies no stylesheet, so a render here would
 * pass whatever the sheets say. What each rule draws is checked in a browser.
 *
 * - Every `--nx-builder-*` token a sheet reads is one the builder or the plugin
 *   declares. An undeclared one resolves to nothing, so a hover or open ground
 *   written with it never draws, and no error says so.
 * - No rule is raised over the admin's stylesheet with a `.nextly-admin`
 *   prefix. The admin's sheet no longer keeps unlayered copies of utilities,
 *   so a plain class wins over the layered ones as it is.
 * - A control that takes away the browser's focus outline draws a ring or an
 *   underline of its own, so keyboard focus always shows.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type CssNode,
  type Declaration,
  generate,
  parse,
  walk,
} from "css-tree";
import { describe, expect, it } from "vitest";

const STYLES = dirname(fileURLToPath(import.meta.url));
const EDITOR_SHEETS = join(STYLES, "editor");
const BUILDER_STYLES = resolve(STYLES, "../../../builder/src/styles");

function cssFilesIn(dir: string): string[] {
  return readdirSync(dir)
    .filter(file => file.endsWith(".css"))
    .sort()
    .map(file => join(dir, file));
}

/** A sheet's text with its comments taken out, so prose is never read as CSS. */
function source(file: string): string {
  return readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

const editorSheets = [join(STYLES, "editor.css"), ...cssFilesIn(EDITOR_SHEETS)];

/** The custom properties a text declares, by name. */
function declaredTokens(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/(--nx-builder-[a-z0-9-]+)\s*:/g)].map(
      match => match[1] as string
    )
  );
}

/** The `--nx-builder-*` tokens a text reads through `var()`. */
function readTokens(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/var\(\s*(--nx-builder-[a-z0-9-]+)/g)].map(
      match => match[1] as string
    )
  );
}

interface StyleRule {
  readonly file: string;
  readonly selector: string;
  readonly declarations: ReadonlyMap<string, string>;
}

/** Every style rule of a sheet, those inside `@media` and `@container` too. */
function rulesOf(file: string): StyleRule[] {
  const rules: StyleRule[] = [];
  walk(parse(source(file)), {
    visit: "Rule",
    enter(node: CssNode) {
      if (node.type !== "Rule") return;
      const declarations = new Map<string, string>();
      node.block.children.forEach(child => {
        if (child.type !== "Declaration") return;
        const declaration = child as Declaration;
        declarations.set(
          declaration.property,
          generate(declaration.value).trim()
        );
      });
      rules.push({ file, selector: generate(node.prelude), declarations });
    },
  });
  return rules;
}

const editorRules = editorSheets.flatMap(rulesOf);

/** The selectors of a rule, one by one. */
function selectorsOf(rule: StyleRule): string[] {
  return rule.selector.split(",").map(part => part.trim());
}

/** True where a rule leaves an element with no focus outline. */
function removesOutline(rule: StyleRule): boolean {
  const outline = rule.declarations.get("outline");
  const style = rule.declarations.get("outline-style");
  return (
    style === "none" ||
    outline === "none" ||
    outline === "0" ||
    (outline !== undefined && /\bnone\b/.test(outline))
  );
}

/**
 * True where a rule draws something in the outline's place: a ring, or the
 * underline a link in a list takes (the Pages panel's page names).
 */
function showsFocus(rule: StyleRule): boolean {
  const shadow = rule.declarations.get("box-shadow");
  const decoration = rule.declarations.get("text-decoration-line");
  return (
    (shadow !== undefined && shadow !== "none") || decoration === "underline"
  );
}

describe("the editor's sheets", () => {
  it("CONTROL: the readers find declarations, reads and rules", () => {
    // Asked of known samples, so a pattern that matched nothing fails here
    // rather than letting the checks below pass on empty sets.
    const sample =
      ".a { --nx-builder-x: red; color: var(--nx-builder-y, var(--nx-z)); }";
    expect([...declaredTokens(sample)]).toEqual(["--nx-builder-x"]);
    expect([...readTokens(sample)]).toEqual(["--nx-builder-y"]);
    expect(editorSheets.length).toBeGreaterThan(5);
    expect(
      editorRules.some(rule =>
        selectorsOf(rule).includes(".nx-pb-title-switcher")
      )
    ).toBe(true);
  });

  it("read only builder tokens that are declared", () => {
    const declared = new Set<string>();
    for (const file of [...cssFilesIn(BUILDER_STYLES), ...editorSheets]) {
      for (const token of declaredTokens(source(file))) declared.add(token);
    }
    // The builder's own colours, so a misread builder folder fails here.
    expect(declared.has("--nx-builder-text")).toBe(true);
    expect(declared.has("--nx-builder-border")).toBe(true);

    const undeclared = editorSheets.flatMap(file =>
      [...readTokens(source(file))]
        .filter(token => !declared.has(token))
        .map(token => `${file.slice(STYLES.length + 1)}: ${token}`)
    );
    expect(undeclared).toEqual([]);
  });

  it("are not raised over the admin's stylesheet", () => {
    const raised = editorRules
      .filter(rule =>
        selectorsOf(rule).some(selector => selector.startsWith(".nextly-admin"))
      )
      .map(rule => rule.selector);
    expect(raised).toEqual([]);
  });

  it("draw the refused site code box's red edge on its own class", () => {
    const refused = editorRules.find(
      rule => rule.selector === ".nx-pb-site-code__box--refused"
    );
    expect(refused?.declarations.get("border-color")).toBe(
      "var(--nx-builder-danger)"
    );
  });

  it("never take away a control's focus outline without drawing another mark", () => {
    const hidden = editorRules
      .filter(rule => rule.selector.includes(":focus"))
      .filter(rule => removesOutline(rule) && !showsFocus(rule))
      .map(rule => rule.selector);
    expect(hidden).toEqual([]);
  });

  it.each([".nx-pb-title-switcher", ".nx-pb-history__button"])(
    "draw a 2px ring in the ring colour on %s's keyboard focus",
    control => {
      const focus = editorRules.filter(rule =>
        selectorsOf(rule).includes(`${control}:focus-visible`)
      );
      const outline = focus
        .map(rule => rule.declarations.get("outline"))
        .find(value => value !== undefined);
      expect(outline).toBe("2px solid var(--nx-ring)");
    }
  );
});
