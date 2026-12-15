/**
 * A rule outside the stylesheet's cascade layers outranks every rule inside
 * them, whatever its specificity. So an unlayered rule named like a Tailwind
 * utility (`.border-input`) beats that utility's own state variants, which
 * Tailwind writes into its `utilities` layer: `aria-invalid:border-destructive`
 * on an input that also carries `border-input` lost to it, and a field the
 * server refused kept its plain border instead of turning red.
 *
 * Read from the real `dist/styles/globals.css` this package's `build` writes,
 * which turbo runs before these tests, so what is checked is what ships.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Input,
  Select,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@nextlyhq/ui";
import { cleanup, render } from "@testing-library/react";
import postcss, {
  AtRule,
  type ChildNode,
  type Container,
  type Declaration,
  type Document,
  type Root,
  type Rule,
} from "postcss";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const BUILT_SHEET = resolve(here, "../../../dist/styles/globals.css");

function builtSheet(): Root {
  if (!existsSync(BUILT_SHEET)) {
    throw new Error(
      "dist/styles/globals.css does not exist; build @nextlyhq/admin (pnpm --filter @nextlyhq/admin... build) before this test"
    );
  }
  return postcss.parse(readFileSync(BUILT_SHEET, "utf8"));
}

/** The at-rules around a node, innermost first. */
function enclosingAtRules(node: ChildNode): AtRule[] {
  const found: AtRule[] = [];
  for (let p: Container | Document | undefined = node.parent; p; p = p.parent) {
    if (p instanceof AtRule) found.push(p);
  }
  return found;
}

/** The cascade layer a node sits in, or null when it sits in none. */
function layerOf(node: ChildNode): string | null {
  const layer = enclosingAtRules(node).find(at => at.name === "layer");
  return layer ? layer.params.trim() : null;
}

/** Splits on commas that are not inside parentheses or brackets. */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "\\") i++;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts.filter(Boolean);
}

type Specificity = [number, number, number];

/** A pseudo-class written with an argument, such as `:is(...)`. */
const FUNCTIONAL_PSEUDO = /:([\w-]+)\(/g;

/**
 * Lifts each `:name(...)` out of `selector`, with its balanced argument,
 * leaving the simple selectors around them.
 */
function liftFunctionalPseudos(selector: string): {
  plain: string;
  calls: Array<{ name: string; args: string }>;
} {
  const calls: Array<{ name: string; args: string }> = [];
  let plain = "";
  let from = 0;
  for (const match of selector.matchAll(FUNCTIONAL_PSEUDO)) {
    if (match.index < from) continue;
    let depth = 1;
    let end = match.index + match[0].length;
    for (; end < selector.length && depth > 0; end++) {
      if (selector[end] === "\\") end++;
      else if (selector[end] === "(") depth++;
      else if (selector[end] === ")") depth--;
    }
    const argsFrom = match.index + match[0].length;
    calls.push({
      name: match[1] ?? "",
      args: selector.slice(argsFrom, end - 1),
    });
    plain += selector.slice(from, match.index) + " ";
    from = end;
  }
  return { plain: plain + selector.slice(from), calls };
}

/** One simple selector: an id, class, attribute, pseudo or type. */
const SIMPLE_SELECTOR =
  /#(?:[\w-]|\\.)+|\.(?:[\w-]|\\.)+|\[(?:[^\]\\]|\\.)*\]|::?[\w-]+|[a-zA-Z][\w-]*/g;

function simpleWeight(token: string): Specificity {
  if (token.startsWith("#")) return [1, 0, 0];
  if (token.startsWith("::")) return [0, 0, 1];
  if (/^:(before|after|first-line|first-letter)$/.test(token)) return [0, 0, 1];
  if (/^[.[:]/.test(token)) return [0, 1, 0];
  return [0, 0, 1];
}

function pseudoWeight(name: string, args: string): Specificity {
  if (name === "where") return [0, 0, 0];
  if (/^(is|not|has|matches)$/.test(name)) {
    return (
      splitTopLevel(args).map(specificity).sort(compareSpecificity).pop() ?? [
        0, 0, 0,
      ]
    );
  }
  return [0, 1, 0];
}

/** Selectors Level 4 specificity of one complex selector. */
function specificity(selector: string): Specificity {
  const { plain, calls } = liftFunctionalPseudos(selector);
  const parts = [
    ...[...plain.matchAll(SIMPLE_SELECTOR)].map(m => simpleWeight(m[0])),
    ...calls.map(c => pseudoWeight(c.name, c.args)),
  ];
  return parts.reduce<Specificity>(
    (sum, p) => [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]],
    [0, 0, 0]
  );
}

function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Every property that can set an element's top border colour. */
const SETS_BORDER_COLOR =
  /^(border|border-top|border-color|border-top-color|border-block|border-block-color|border-block-start|border-block-start-color)$/;

interface Candidate {
  value: string;
  important: boolean;
  layerRank: number;
  specificity: Specificity;
  order: number;
  where: string;
}

/** Whether a rule's conditions hold on a 1440px screen with a mouse. */
function appliesOnDesktop(rule: Rule): boolean {
  return !enclosingAtRules(rule).some(
    at => at.name === "media" && /prefers-|max-width|width\s*</.test(at.params)
  );
}

/**
 * The selectors in `rule` that match `target`, by the browser's own selector
 * engine (jsdom's), so states the element is not in (`:hover`, `:focus`) do
 * not match. A selector the engine cannot read is recorded in `unreadable`
 * rather than taken as not matching, so a gap in the engine shows.
 */
function matchingSelectors(
  rule: Rule,
  target: HTMLElement,
  unreadable: string[]
): string[] {
  return splitTopLevel(rule.selector).filter(sel => {
    try {
      return target.matches(sel);
    } catch {
      unreadable.push(sel);
      return false;
    }
  });
}

/**
 * The declaration that wins `border-top-color` on `target` at rest, by the
 * cascade: importance, then layer, then specificity, then order.
 */
function winningBorderColor(
  root: Root,
  target: HTMLElement,
  unreadable: string[] = []
): Candidate {
  const layers: string[] = [];
  const rankOf = (name: string | null) => {
    if (name === null) return Number.POSITIVE_INFINITY;
    const top = name.split(".")[0] ?? name;
    if (!layers.includes(top)) layers.push(top);
    return layers.indexOf(top);
  };
  root.walkAtRules("layer", at => {
    for (const name of at.params.split(",")) rankOf(name.trim());
  });

  const candidates: Candidate[] = [];
  let order = 0;
  root.walkRules(rule => {
    order++;
    const decls = (rule.nodes ?? []).filter(
      (n): n is Declaration =>
        n.type === "decl" && SETS_BORDER_COLOR.test(n.prop)
    );
    if (decls.length === 0 || !appliesOnDesktop(rule)) return;
    const matching = matchingSelectors(rule, target, unreadable);
    const spec = matching.map(specificity).sort(compareSpecificity).pop();
    if (!spec) return;
    for (const decl of decls) {
      candidates.push({
        value: decl.value,
        // postcss leaves `important` undefined on a declaration without
        // `!important`; a boolean keeps the comparison below a number.
        important: decl.important === true,
        layerRank: rankOf(layerOf(rule)),
        specificity: spec,
        order,
        where: `${layerOf(rule) ?? "(no layer)"} ${rule.selector}`,
      });
    }
  });

  // Normal declarations: a later layer wins, an unlayered one most of all.
  // Important ones reverse that: an earlier layer wins, an unlayered one least.
  const layerWeight = (c: Candidate) => {
    if (!c.important) return c.layerRank;
    return c.layerRank === Number.POSITIVE_INFINITY
      ? -1
      : layers.length - c.layerRank;
  };
  candidates.sort(
    (a, b) =>
      Number(a.important) - Number(b.important) ||
      layerWeight(a) - layerWeight(b) ||
      compareSpecificity(a.specificity, b.specificity) ||
      a.order - b.order
  );
  const winner = candidates.pop();
  if (!winner) throw new Error("no rule sets the border colour");
  return winner;
}

function mountInAdmin(ui: ReactElement, dark = false): HTMLElement {
  const { container } = render(
    <div className={dark ? "nextly-admin dark" : "nextly-admin"}>{ui}</div>
  );
  const control = container.querySelector<HTMLElement>("[aria-invalid]");
  if (!control) throw new Error("no control carries aria-invalid");
  return control;
}

const REFUSED_CONTROLS: Array<[string, ReactElement]> = [
  ["Input", <Input key="input" aria-invalid="true" />],
  ["Textarea", <Textarea key="textarea" aria-invalid="true" />],
  [
    "Select",
    <Select key="select">
      <SelectTrigger aria-invalid="true">
        <SelectValue placeholder="Pick one" />
      </SelectTrigger>
    </Select>,
  ],
];

describe("admin stylesheet: unlayered rules and the utilities layer", () => {
  afterEach(() => cleanup());

  it("has no unlayered rule named like a utility the sheet also builds", () => {
    const root = builtSheet();
    const utilities = new Set<string>();
    const unlayered: Array<[string, string]> = [];
    // `.nextly-admin .x` (the scope, then one plain class) is a bare utility.
    const bare = /^\.nextly-admin \.((?:[\w-]|\\.)+)$/;
    root.walkRules(rule => {
      for (const sel of splitTopLevel(rule.selector)) {
        const name = bare.exec(sel)?.[1];
        if (!name) continue;
        if (layerOf(rule) === "utilities") utilities.add(name);
        else if (layerOf(rule) === null) unlayered.push([name, rule.selector]);
      }
    });
    expect(utilities.size).toBeGreaterThan(100);
    const shadowing = unlayered
      .filter(([name]) => utilities.has(name))
      .map(([, selector]) => selector);
    expect(shadowing).toEqual([]);
  });

  for (const dark of [false, true]) {
    for (const [name, ui] of REFUSED_CONTROLS) {
      it(`a refused ${name} draws the destructive border (${dark ? "dark" : "light"})`, () => {
        const unreadable: string[] = [];
        const winner = winningBorderColor(
          builtSheet(),
          mountInAdmin(ui, dark),
          unreadable
        );
        expect(unreadable).toEqual([]);
        expect(
          winner.value,
          `the border colour came from ${winner.where}`
        ).toBe("var(--nx-destructive)");
      });
    }
  }

  it("weighs selectors and layers as the cascade does", () => {
    expect(specificity(".nextly-admin .border-input")).toEqual([0, 2, 0]);
    expect(
      specificity(
        ".nextly-admin .aria-invalid\\:border-destructive[aria-invalid=true]"
      )
    ).toEqual([0, 3, 0]);
    // `:is()` weighs its heaviest argument: `:where(.group):hover *` is one pseudo-class.
    expect(
      specificity(".nextly-admin .group-hover\\:x:is(:where(.group):hover *)")
    ).toEqual([0, 3, 0]);
    expect(specificity("#a input:not(.b, #c)::before")).toEqual([2, 0, 2]);

    // A layered rule loses to an unlayered one whatever its specificity, and
    // an important layered rule beats an important unlayered one.
    const sheet = (css: string) => postcss.parse(css);
    const target = mountInAdmin(<Input aria-invalid="true" />);
    const layered = "@layer base, utilities;";
    expect(
      winningBorderColor(
        sheet(
          `${layered} @layer utilities { .nextly-admin input[aria-invalid=true] { border-color: red } } .nextly-admin input { border-color: blue }`
        ),
        target
      ).value
    ).toBe("blue");
    expect(
      winningBorderColor(
        sheet(
          `${layered} @layer base { input { border-color: red !important } } .nextly-admin input[aria-invalid] { border-color: blue !important }`
        ),
        target
      ).value
    ).toBe("red");
  });

  it("a control the server accepted keeps the input border", () => {
    const winner = winningBorderColor(
      builtSheet(),
      mountInAdmin(<Input aria-invalid="false" />)
    );
    expect(winner.value).toBe("var(--nx-input)");
  });
});
