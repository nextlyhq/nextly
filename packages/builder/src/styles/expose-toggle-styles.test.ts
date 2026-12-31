import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * Where the expose icon sits beside a property in a component's own view,
 * asserted against the sheet that decides it.
 *
 * jsdom applies no stylesheet, so a render test passes whatever the sheet
 * says about columns. The plausible broken layout is the one this replaced: a
 * column of its own for the icon, which takes its width from the CONTROL's
 * column and clips a wide control (a heading's H1 to H6) or wraps it ("This
 * tab · A new tab"). The property that separates the two is that the prop row
 * keeps ONE column, the field's own, and the icon is drawn in the field's
 * first row at the end of its label column, the label keeping room for it.
 *
 * @module expose-toggle-styles.test
 */
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
);

/** The declarations of one rule, found by its exact selector. */
function ruleBody(selector: string): string {
  const open = CHROME.indexOf(`${selector} {`);
  if (open === -1) throw new Error(`no rule for selector: ${selector}`);
  const start = open + `${selector} {`.length;
  return CHROME.slice(start, CHROME.indexOf("}", start));
}

/** The label column's width, as the field grid declares it. */
function labelColumn(): string {
  // The one label column every row type shares, by its token.
  const columns =
    /grid-template-columns:\s*var\((--nx-field-label-column)\)/.exec(
      ruleBody(".nx-inspector__field")
    );
  if (columns?.[1] === undefined) throw new Error("no label column");
  return `var(${columns[1]})`;
}

/**
 * Every rule of the chrome as its selector list, comments dropped and
 * whitespace folded, and its body.
 */
const RULES: readonly (readonly [string, string])[] = [
  ...CHROME.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g),
].map(([, prelude, body]) => [
  (prelude ?? "").replace(/\s+/g, " ").trim(),
  body ?? "",
]);

/**
 * The body of the one rule whose selector list, its whitespace folded, starts
 * with `start` and holds `part`: a rule whose list the formatter wraps.
 */
function ruleWhere(start: string, part: string): string {
  const found = RULES.filter(([prelude]) => {
    return prelude.startsWith(start) && prelude.includes(part);
  });
  if (found.length !== 1) {
    throw new Error(`${String(found.length)} rules for ${start} … ${part}`);
  }
  return found[0]?.[1] ?? "";
}

/** How a prop row's padded label rule starts, its whitespace folded. */
const LABEL_ABOVE =
  '.nx-inspector__prop .nx-inspector__field[data-row="above"]';

/** The value one declaration of a rule's body holds. */
function declared(body: string, property: string): string {
  const found = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(body);
  if (found?.[1] === undefined) throw new Error(`no ${property}`);
  return found[1].replace(/\s+/g, " ").trim();
}

/** A custom property's value as the chrome declares it. */
function customProperty(name: string): string {
  const found = new RegExp(`${name}:\\s*([^;]+);`).exec(CHROME);
  if (found?.[1] === undefined) throw new Error(`no ${name}`);
  return found[1].trim();
}

/**
 * A length the sheet writes, in rem: a rem number, a custom property the
 * chrome declares, or a calc() of those with + - * / and brackets.
 */
function remOf(value: string): number {
  const tokens = value
    .replace(/var\((--[\w-]+)\)/g, (_, name: string) =>
      String(remOf(customProperty(name)))
    )
    .replace(/calc\(/g, "(")
    .replace(/(-?\d*\.?\d+)rem/g, "$1")
    .match(/\d*\.?\d+|[-+*/()]/g);
  if (tokens === null) throw new Error(`not a length: ${value}`);
  let at = 0;
  const atom = (): number => {
    const token = tokens[at++];
    if (token === "(") {
      const inner = sum();
      at++;
      return inner;
    }
    if (token === "-") return -atom();
    return Number(token);
  };
  const product = (): number => {
    let value = atom();
    while (tokens[at] === "*" || tokens[at] === "/") {
      value = tokens[at++] === "*" ? value * atom() : value / atom();
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[at] === "+" || tokens[at] === "-") {
      value = tokens[at++] === "+" ? value + product() : value - product();
    }
    return value;
  };
  return sum();
}

describe("the expose icon beside a property", () => {
  it("takes no column of the control's: the prop row keeps the field's one", () => {
    const row = ruleBody(".nx-inspector__prop");
    expect(row).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(row).not.toMatch(/auto/);
  });

  it("is drawn in the field's first row, at the end of its label column", () => {
    const toggle = ruleBody(".nx-expose__toggle");
    expect(toggle).toContain("grid-column: 1;");
    expect(toggle).toContain("grid-row: 1;");
    expect(toggle).toContain("justify-self: start;");
    // The label column's own width, less the icon's: its trailing edge,
    // reaching half into the gap before the control and no further.
    // Read with its line breaks folded: the formatter wraps a long calc.
    expect(toggle.replace(/\s+/g, " ")).toContain(
      `margin-left: calc( ${labelColumn()} + var(--nx-field-gap) / 2 - var(--nx-expose-toggle-size) );`
    );
    expect(ruleBody(".nx-inspector__field")).toContain(
      "column-gap: var(--nx-field-gap);"
    );
  });

  it("goes to the row's end where the label sits above its field", () => {
    // At the label column's end it would sit on the label spanning the row.
    const at = CHROME.indexOf(
      '.nx-inspector__prop:has([data-row="above"]) .nx-expose__toggle,'
    );
    expect(at).toBeGreaterThan(-1);
    const open = CHROME.indexOf("{", at);
    const body = CHROME.slice(open + 1, CHROME.indexOf("}", open));
    expect(body).toContain("justify-self: end;");
    expect(body).toContain("margin-left: 0;");
  });

  it("stays on the label's line where the label sits above its field, clear of the bind button and the row above", () => {
    // The plausible broken layouts, measured in the browser: the icon at the
    // row's end, 0.25rem down and 1.5rem tall, reached 0.5rem into the
    // control's line, where the end slot draws "Connect to a field", so a
    // press meant for one could open the other; centred on the 1rem label
    // line instead, it reached 0.25rem into the section header above. The
    // icon must lie inside the label's line, top and foot.
    const aboveSelector =
      '.nx-inspector__prop:has([data-row="above"]) .nx-expose__toggle';
    // Its own rule's top margin where it has one, else the icon's own.
    const above = CHROME.includes(`${aboveSelector} {`)
      ? ruleBody(aboveSelector)
      : ruleBody(".nx-expose__toggle");
    const top = remOf(declared(above, "margin-top"));
    const size = remOf("var(--nx-expose-toggle-size)");
    // The label's line: its line height, and any padding a prop row gives it.
    const labels = RULES.some(([prelude]) => prelude.startsWith(LABEL_ABOVE));
    const padding = labels
      ? remOf(declared(ruleWhere(LABEL_ABOVE, "> label"), "padding-block"))
      : 0;
    const line = remOf("var(--nx-builder-line-height)") + 2 * padding;
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + size).toBeLessThanOrEqual(line);
    // And the bind button stays on the control's line, below the label's,
    // in the prop row as in any other row: the label's line and the gap.
    const bindTop = remOf(
      declared(
        ruleWhere(".nx-inspector__prop .nx-binding-row", "__bind"),
        "margin-block-start"
      )
    );
    expect(bindTop).toBeCloseTo(line + 0.25);
  });

  it("goes to the row's end where the prop is named by a note across the row", () => {
    // A prop the panel draws no control for ("Open in a new tab" inside a
    // link group) is a note spanning the row, so at the label column's end
    // the icon was drawn over the note's words.
    const end = RULES.find(
      ([prelude, body]) =>
        prelude.includes(
          ".nx-inspector__prop:has(> .nx-inspector__note:first-child) .nx-expose__toggle"
        ) && body.includes("justify-self: end;")
    );
    expect(end).toBeDefined();
  });

  it("leaves the label room for it, held or not", () => {
    // Found by the rule's first selector: a long selector list is wrapped
    // across lines by the formatter, so the whole list is read up to `{`.
    const first = ".nx-inspector__prop > .nx-inspector__field > label,";
    const at = CHROME.indexOf(first);
    expect(at).toBeGreaterThan(-1);
    const open = CHROME.indexOf("{", at);
    const selectors = CHROME.slice(at, open).replace(/\s+/g, " ");
    const body = CHROME.slice(open + 1, CHROME.indexOf("}", open));
    expect(selectors).toContain(
      ".nx-inspector__prop > .nx-inspector__held > .nx-inspector__field > label"
    );
    expect(body).toContain("padding-right: var(--nx-expose-toggle-size);");
  });

  it("is drawn over the Shown row's words too, not on a row of its own", () => {
    expect(ruleBody(".nx-expose-shown .nx-expose__shown")).toContain(
      "grid-row: 1;"
    );
  });
});

describe("a variant's value row", () => {
  it("reuses the inspector's row grid rather than a copy of its own", () => {
    // The row is an `.nx-inspector__field` (see the variants panel test), so
    // its columns are that grid's; a template of its own here is the copy
    // that drifted, with a wider label and a narrower value.
    expect(ruleBody(".nx-variants__value")).not.toContain(
      "grid-template-columns"
    );
    expect(ruleBody(".nx-inspector__field")).toMatch(
      /grid-template-columns:\s*var\(--nx-field-label-column\) minmax\(0, 1fr\)\s*var\(--nx-field-end-slot\);/
    );
  });

  it("keeps its dot in the label column, and Reset in a 24px slot", () => {
    const label = ruleBody(".nx-variants__value > .nx-variants__value-label");
    expect(label).toContain("grid-column: 1;");
    expect(label).toContain("grid-row: 1;");
    const slot = ruleBody(".nx-variants__reset-slot");
    expect(slot).toContain("flex: 0 0 1.5rem;");
    expect(slot).toContain("width: 1.5rem;");
  });
});

describe("a placement's make-a-property row", () => {
  it("draws its two buttons at rest, never faded until hovered", () => {
    // The row's only controls: faded at rest, as a field's bind button is,
    // the row read as a name alone, and the button found by its name opened
    // a picker nobody had seen. No rule naming the row may fade them.
    const rowRules = RULES.filter(([prelude]) =>
      prelude.includes("nx-make-setting")
    );
    expect(rowRules.length).toBeGreaterThan(0);
    for (const [prelude, body] of rowRules) {
      expect(`${prelude}{${body}}`).not.toMatch(/opacity:\s*0;/);
    }
    // And the hover-to-show rule's rows leave it out.
    const fade = RULES.find(([prelude]) =>
      prelude.includes(":not(:hover, :focus-within)")
    );
    expect(fade).toBeDefined();
    expect(fade?.[0]).not.toContain("nx-make-setting");
    expect(ruleBody(".nx-make-setting")).toContain("display: grid;");
    // Its columns read the field rows' end slot, which must be declared for
    // it: an undeclared one voids the whole template, and the buttons fell
    // under the name, one per line.
    const scope = RULES.find(([, body]) =>
      body.includes("--nx-field-end-slot:")
    );
    expect(scope?.[0]).toContain(".nx-make-setting");
  });
});
