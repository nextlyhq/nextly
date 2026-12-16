/**
 * The shared primary button's label keeps AA's 4.5:1 against the fill under
 * it in every state the pointer and keyboard put it in: at rest, hovered,
 * focused by keyboard, pressed by keyboard, and pressed by pointer (which is
 * hovered too). In light and dark, on the page, a card and a dialog, with the
 * default theme and under brands the admin's server stylesheet writes over it.
 *
 * The hover used to fade the whole button to 90% (`hover:opacity-90`). That
 * lets the surface show through the fill and the label alike, which pulls the
 * two toward the same colour: under the e2e suite's indigo `#6366f1`, whose
 * label is black, a dark dialog took the hovered pair to 3.96:1. Fading only
 * the fill (`hover:bg-primary/90`, as the sign-in screens drew it) fails the
 * same way. Hover now paints a named shade, `primary-hover`, which the theme
 * sets for its own fill and the server sets for a brand's, beside the label it
 * chooses.
 *
 * jsdom computes no stylesheet, so the colours a state paints are resolved
 * from the theme file and the classes the button carries, with the brand
 * declared the way `getBrandingCss` declares it. A disabled button is left
 * out: WCAG 1.4.3 exempts a control nobody can use.
 *
 * @module components/__tests__/primary-button-state-contrast.test
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen } from "@testing-library/react";
import { getBrandingCss } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

// The button from source, beside the colour helpers read from source: the
// test is of the classes this checkout draws, not of a build of them.
import { Button } from "../../../../ui/src/components/button";
import {
  compositeOver,
  contrastRatio,
  type Rgb,
} from "../../../../ui/src/styles/contrast/color";
import {
  parseThemeScale,
  parseThemeTokens,
  type TokenMap,
} from "../../../../ui/src/styles/contrast/parse-theme";
import {
  applyOpacity,
  resolveColor,
  type ResolveContext,
} from "../../../../ui/src/styles/contrast/resolve";

afterEach(cleanup);

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(
  resolve(here, "../../../../ui/src/styles/theme.css"),
  "utf8"
);
const theme = parseThemeTokens(themeCss);
const scale = parseThemeScale(themeCss);

/** AA for normal-size text; a button's label is normal text. */
const SMALL_TEXT = 4.5;

/** The surfaces a primary button sits on: the page, a card and a dialog. */
const SURFACES = ["background", "card", "popover"] as const;

/**
 * Each state as the variant prefixes in force while it lasts. Focus by
 * keyboard draws only an outline outside the fill; it is measured anyway, so
 * a focus fill added later is held to the same rule.
 */
const STATES: Record<string, readonly string[]> = {
  "at rest": [],
  hovered: ["hover"],
  "focused by keyboard": ["focus-visible"],
  "pressed by keyboard": ["focus-visible", "active"],
  "pressed by pointer": ["hover", "active"],
};

/**
 * The brands measured: none (the theme's own black and white), a light one
 * and a dark one, and the e2e suite's indigo, the brand the browser check
 * failed under.
 */
const BRANDS: Record<string, string | undefined> = {
  "the default theme": undefined,
  "a light brand (#f59e0b)": "#f59e0b",
  "a dark brand (#1e3a8a)": "#1e3a8a",
  "the e2e brand (#6366f1)": "#6366f1",
};

/** The declarations the admin's server stylesheet writes for a brand. */
function brandTokens(primary: string | undefined): TokenMap {
  if (primary === undefined) return new Map();
  const css = getBrandingCss({ colors: { primary } }) ?? "";
  return new Map(
    [...css.matchAll(/(--nx-[\w-]+)\s*:\s*([^;]+);/g)].map(
      ([, name, value]) => [name ?? "", (value ?? "").trim()]
    )
  );
}

function modes(primary: string | undefined): [string, ResolveContext][] {
  const brand = brandTokens(primary);
  return [
    ["light", { tokens: new Map([...theme.light, ...brand]), scale }],
    ["dark", { tokens: new Map([...theme.dark, ...brand]), scale }],
  ];
}

interface Paint {
  /** The fill, with the alpha of a `bg-token/NN` utility. */
  fill: Rgb;
  /** The label's colour. */
  label: Rgb;
  /** The element's own opacity, which fades fill and label together. */
  opacity: number;
}

/**
 * The last class for `property` that applies while `active` prefixes are in
 * force, as the cascade picks it: classes with more of the active prefixes
 * win over fewer (Tailwind orders variants after the plain utility), and an
 * arbitrary selector variant (`[.overflow-hidden>&]:...`) is skipped, since it
 * applies only inside a clipping parent and paints no fill.
 */
function classFor(
  classes: string[],
  active: readonly string[],
  pattern: RegExp,
  colour = true
): RegExpExecArray | undefined {
  let best: { match: RegExpExecArray; depth: number } | undefined;
  for (const name of classes) {
    const parts = name.split(":");
    const utility = parts.pop() ?? "";
    if (parts.some(prefix => prefix.startsWith("["))) continue;
    if (!parts.every(prefix => active.includes(prefix))) continue;
    const match = pattern.exec(utility);
    if (!match) continue;
    // `text-sm` is a size, not a colour: only a theme colour counts.
    if (colour && !scale.has(`--color-${match[1]}`)) continue;
    if (!best || parts.length >= best.depth) {
      best = { match, depth: parts.length };
    }
  }
  return best?.match;
}

function paintOf(
  classes: string[],
  active: readonly string[],
  ctx: ResolveContext
): Paint {
  const fill = classFor(classes, active, /^bg-([a-z-]+)(?:\/(\d+))?$/);
  const label = classFor(classes, active, /^text-([a-z-]+)$/);
  const opacity = classFor(classes, active, /^opacity-(\d+)$/, false);
  if (!fill?.[1] || !label?.[1]) {
    throw new Error(`no fill or label colour in "${classes.join(" ")}"`);
  }
  return {
    fill: applyOpacity(
      resolveColor(`var(--color-${fill[1]})`, ctx),
      fill[2] ? Number(fill[2]) / 100 : 1
    ),
    label: resolveColor(`var(--color-${label[1]})`, ctx),
    opacity: opacity?.[1] ? Number(opacity[1]) / 100 : 1,
  };
}

/** The label against the fill, as both reach the screen over `surface`. */
function ratioOver({ fill, label, opacity }: Paint, surface: Rgb): number {
  const ground = compositeOver(fill, surface);
  const words = compositeOver(label, ground);
  const faded = (colour: Rgb): Rgb =>
    compositeOver({ ...colour, alpha: opacity }, surface);
  return contrastRatio(faded(words), faded(ground));
}

/** Every state, mode, surface and brand where the label falls under AA. */
function failures(
  className: string,
  brands: Record<string, string | undefined> = BRANDS
): string[] {
  const classes = className.split(/\s+/).filter(Boolean);
  const found: string[] = [];
  for (const [brand, primary] of Object.entries(brands)) {
    for (const [mode, ctx] of modes(primary)) {
      for (const [state, active] of Object.entries(STATES)) {
        const paint = paintOf(classes, active, ctx);
        for (const surface of SURFACES) {
          const ground = resolveColor(`var(--color-${surface})`, ctx);
          const ratio = ratioOver(paint, ground);
          if (ratio < SMALL_TEXT) {
            found.push(
              `${state} on the ${surface}, ${mode}, ${brand}: ${ratio.toFixed(2)}:1`
            );
          }
        }
      }
    }
  }
  return found;
}

function renderedClasses(element: React.ReactElement): string {
  render(element);
  return screen.getByRole("button").getAttribute("class") ?? "";
}

describe("the shared primary button's label against its fill", () => {
  it.each(["default", "primary"] as const)(
    "keeps 4.5:1 in every state, mode and brand (variant %s)",
    variant => {
      const className = renderedClasses(
        <Button variant={variant}>Create page</Button>
      );
      expect(failures(className)).toEqual([]);
    }
  );

  it("keeps 4.5:1 for any brand colour the admin accepts", () => {
    // Every sixth step of each channel: 216 brands from black to white,
    // through the saturated corners, each with the label the server picks.
    const steps = ["00", "33", "66", "99", "cc", "ff"];
    const brands = Object.fromEntries(
      steps
        .flatMap(r => steps.flatMap(g => steps.map(b => `#${r}${g}${b}`)))
        .map(primary => [primary, primary])
    );
    const className = renderedClasses(<Button>Create page</Button>);
    expect(failures(className, brands)).toEqual([]);
  });
});

/**
 * The sign-in screens' submit buttons, as each file draws one: the shared
 * button with a class list of its own, merged over the variant's, so a hover
 * of their own would replace the shared one.
 */
const SUBMIT_FILES = [
  "../features/auth-login/index.tsx",
  "../features/auth-login/set-initial-password.tsx",
  "../features/auth-signup/index.tsx",
  "../features/auth-accept-invite/index.tsx",
  "../features/auth-forgot-password/index.tsx",
  "../features/auth-reset-password/index.tsx",
  "../features/auth-setup/index.tsx",
];

describe("the sign-in screens' primary buttons", () => {
  it.each(SUBMIT_FILES)("keep 4.5:1 in every state: %s", file => {
    const source = readFileSync(resolve(here, file), "utf8");
    const submit = [
      ...source.matchAll(
        /<Button\s(?:[^<>]|=>)*?type="submit"(?:[^<>]|=>)*?className="([^"]*)"/g
      ),
    ];
    expect(submit).toHaveLength(1);
    const className = renderedClasses(
      <Button size="md" type="submit" className={submit[0]?.[1]}>
        Continue
      </Button>
    );
    expect(failures(className)).toEqual([]);
  });
});

/** Every admin source file, tests left out. */
function adminSources(): string[] {
  const root = resolve(here, "../..");
  return readdirSync(root, { recursive: true })
    .map(String)
    .filter(
      file =>
        /\.tsx?$/.test(file) &&
        !/(^|\/)__tests__\//.test(file) &&
        !/\.test\.tsx?$/.test(file)
    )
    .map(file => join(root, file));
}

describe("the admin's own primary fills", () => {
  it("keep 4.5:1 in every state, wherever a class list paints one", () => {
    // A class list drawing the primary fill under its label, as a link, a
    // raw button or a selected option does, is held to the same rule as the
    // shared button: its hover is read from the same classes.
    const found: string[] = [];
    let measured = 0;
    for (const file of adminSources()) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/"([^"\n]*)"/g)) {
        const classes = (match[1] ?? "").split(/\s+/);
        if (
          !classes.includes("bg-primary") ||
          !classes.includes("text-primary-foreground")
        ) {
          continue;
        }
        measured++;
        const line = source.slice(0, match.index).split("\n").length;
        for (const failure of failures(match[1] ?? "")) {
          found.push(`${file.slice(file.indexOf("src/"))}:${line} ${failure}`);
        }
      }
    }
    // The scan reaches the fills it is for, rather than passing on none.
    expect(measured).toBeGreaterThan(5);
    expect(found).toEqual([]);
  });
});
