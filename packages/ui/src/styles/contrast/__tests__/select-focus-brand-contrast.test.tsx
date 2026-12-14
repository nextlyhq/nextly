// @vitest-environment jsdom
/**
 * The focused select item's words read on the tint that marks the focus, under
 * a brand the admin's server stylesheet has written over the theme.
 *
 * `--nx-primary` is a fill a site's brand may set to any colour. Drawn as the
 * words of the focused item, on that same colour at 5% over the popover, the
 * e2e suite's indigo `#6366f1` reads under AA's 4.5:1 in both modes -- the
 * capture run measured it at 4.0:1. So the item draws its words in the
 * foreground colour and keeps the tint as the highlight. Each case renders the
 * item, then measures the colour its classes paint the way the admin's
 * selected-text suite does: jsdom computes no stylesheet, so the colours are
 * resolved from the theme file and the classes as written.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { compositeOver, contrastRatio, type Rgb } from "../color";
import {
  parseThemeScale,
  parseThemeTokens,
  type TokenMap,
} from "../parse-theme";
import { applyOpacity, resolveColor, type ResolveContext } from "../resolve";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "../../../components/select";

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(resolve(here, "../../theme.css"), "utf8");
const theme = parseThemeTokens(themeCss);
const scale = parseThemeScale(themeCss);

afterEach(cleanup);

/** AA for small text. */
const SMALL_TEXT = 4.5;

/** The e2e suite's brand: too light for small text on a light surface. */
const INDIGO = "#6366f1";

/**
 * The declarations the admin's server stylesheet writes that this pair
 * reaches. Only `--nx-primary` does: the item's words and its highlight are
 * both painted from it, and the foreground and the popover beneath stay the
 * theme's own under any brand.
 */
function branded(primary: string): TokenMap {
  return new Map([["--nx-primary", primary]]);
}

const MODES: Record<"light" | "dark", ResolveContext> = {
  light: { tokens: new Map([...theme.light, ...branded(INDIGO)]), scale },
  dark: { tokens: new Map([...theme.dark, ...branded(INDIGO)]), scale },
};

/** The colour class an element paints for one variant and prefix. */
function colourClass(
  element: Element,
  variant: string,
  prefix: "text" | "bg"
): { token: string; alpha: number } | undefined {
  const variantPart = variant === "" ? "" : `${variant}:`;
  for (const name of (element.getAttribute("class") ?? "").split(/\s+/)) {
    const match = new RegExp(
      `^${variantPart}${prefix}-([a-z-]+)(?:/(\\d+))?$`
    ).exec(name);
    const token = match?.[1];
    if (token && scale.has(`--color-${token}`)) {
      return { token, alpha: match?.[2] ? Number(match[2]) / 100 : 1 };
    }
  }
  return undefined;
}

/** The background colour class of the element, or of its nearest ancestor. */
function nearestSurface(element: Element): { token: string; alpha: number } {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const found = colourClass(at, "", "bg");
    if (found) return found;
  }
  throw new Error("no background colour on or above the element");
}

function paint(
  { token, alpha }: { token: string; alpha: number },
  ctx: ResolveContext
): Rgb {
  return applyOpacity(resolveColor(`var(--color-${token})`, ctx), alpha);
}

/** The focused tint composited over the popover it is painted on. */
function focusedGround(ctx: ResolveContext, item: HTMLElement): Rgb {
  const fill = colourClass(item, "focus", "bg");
  if (!fill) throw new Error("the focused item paints no highlight");
  return compositeOver(paint(fill, ctx), paint(nearestSurface(item), ctx));
}

function renderFocusedItem(): HTMLElement {
  // jsdom draws no layout: the list observes its size and scrolls its
  // highlighted item into view, and neither exists there.
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  render(
    <Select open>
      <SelectTrigger aria-label="Status" />
      <SelectContent>
        <SelectItem value="open">Open</SelectItem>
      </SelectContent>
    </Select>
  );
  return screen.getByRole("option");
}

describe("the focused select item's words under a branded primary", () => {
  it("are drawn in the foreground colour, which clears AA on the tint in both modes", () => {
    const item = renderFocusedItem();
    const ink = colourClass(item, "focus", "text");
    if (!ink) throw new Error("the focused item paints no focused words");
    expect(ink).toEqual({ token: "foreground", alpha: 1 });
    for (const [mode, ctx] of Object.entries(MODES)) {
      const ground = focusedGround(ctx, item);
      const words = compositeOver(paint(ink, ctx), ground);
      const ratio = contrastRatio(words, ground);
      expect(
        ratio,
        `focus:text-foreground on the focused tint over the popover reads ` +
          `${ratio.toFixed(2)}:1 in ${mode}`
      ).toBeGreaterThanOrEqual(SMALL_TEXT);
    }
  });

  it("leaves the primary-as-words pair below AA, so a revert is caught here", () => {
    // The control: the pair the axe capture measured at 4.0:1. The primary is
    // the fill colour the brand recolours, and a mid-tone brand primary is
    // too light for small text on the tint in both modes.
    const item = renderFocusedItem();
    for (const [mode, ctx] of Object.entries(MODES)) {
      const ground = focusedGround(ctx, item);
      const words = paint({ token: "primary", alpha: 1 }, ctx);
      const ratio = contrastRatio(words, ground);
      expect(
        ratio,
        `focus:text-primary on the focused tint over the popover reads ` +
          `${ratio.toFixed(2)}:1 in ${mode}`
      ).toBeLessThan(SMALL_TEXT);
    }
  });

  it("clear AA for any brand, bounded by the black and white extremes", () => {
    // Every brand lies between black and white channel by channel, and both
    // the composite and the luminance rise with each channel, so the two
    // extremes bound the ratio; indigo is the brand the capture ran with.
    const item = renderFocusedItem();
    const ink = colourClass(item, "focus", "text");
    if (!ink) throw new Error("the focused item paints no focused words");
    const themeModes = [
      ["light", theme.light],
      ["dark", theme.dark],
    ] as const;
    for (const brand of ["#000000", "#ffffff", INDIGO]) {
      for (const [mode, tokens] of themeModes) {
        const ctx: ResolveContext = {
          tokens: new Map([...tokens, ...branded(brand)]),
          scale,
        };
        const ground = focusedGround(ctx, item);
        const words = compositeOver(paint(ink, ctx), ground);
        const ratio = contrastRatio(words, ground);
        expect(
          ratio,
          `focus:text-foreground on the focused tint over the popover reads ` +
            `${ratio.toFixed(2)}:1 with the brand ${brand} in ${mode}`
        ).toBeGreaterThanOrEqual(SMALL_TEXT);
      }
    }
  });
});
