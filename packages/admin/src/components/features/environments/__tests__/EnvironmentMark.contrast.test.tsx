/**
 * The environment mark's contrast, in light and dark, measured from what is
 * drawn: each strip and the Live label are rendered, the colour utilities on
 * each part are read, and each is resolved through `theme.css` as the
 * admin's stylesheet resolves it, `color-mix()` surfaces included.
 *
 * - the environment's name, the site's label and the address on the strip
 *   reach AA for small text (4.5:1);
 * - HELD's words reach 4.5:1 on its red;
 * - the strip's edge reaches 3:1 against the page it rules off;
 * - hovered, the strip's button draws a ring and no fill, so the words keep
 *   those ratios.
 *
 * jsdom computes no stylesheet, so a class that moves to another token, or a
 * token that moves, is judged again; the test keeps no colours of its own.
 *
 * @module components/features/environments/__tests__/EnvironmentMark.contrast.test
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  compositeOver,
  contrastRatio,
  type Rgb,
} from "../../../../../../ui/src/styles/contrast/color";
import {
  parseThemeScale,
  parseThemeTokens,
} from "../../../../../../ui/src/styles/contrast/parse-theme";
import {
  resolveColor,
  type ResolveContext,
} from "../../../../../../ui/src/styles/contrast/resolve";

const fetched = vi.hoisted(() => ({ answer: undefined as unknown }));
vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return { ...actual, fetcher: async () => fetched.answer };
});

import { EnvironmentMark } from "../EnvironmentMark";

// The drawn mark is its own lazily loaded module: loaded once here, so the
// first test's wait is for the answer, not for the module's first transform.
beforeAll(async () => {
  await import("../EnvironmentMarkView");
});

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(
  resolve(here, "../../../../../../ui/src/styles/theme.css"),
  "utf8"
);
const theme = parseThemeTokens(themeCss);
const scale = parseThemeScale(themeCss);
const MODES: Record<"light" | "dark", ResolveContext> = {
  light: { tokens: theme.light, scale },
  dark: { tokens: theme.dark, scale },
};

/** The answer for each state the strip is drawn in. */
const SITE = (environment: string) => ({
  environment,
  source: "config",
  runMode: "next start",
  label: "QA box",
  stamp: null,
  defaults: { email: "log", webhooks: "off", search: "noindex" },
  changedDefaults: [],
  sends: { email: "log", emailNeedsTestInbox: false, webhooks: "off" },
});
const STATES = {
  local: { held: false, site: SITE("local") },
  staging: { held: false, site: SITE("staging") },
  "held staging": {
    held: true,
    reason: {
      kind: "differs-from-stamp",
      stamped: "production",
      environment: "staging",
    },
    site: SITE("staging"),
  },
  "held production": {
    held: true,
    reason: {
      kind: "differs-from-stamp",
      stamped: "local",
      environment: "production",
    },
    site: SITE("production"),
  },
} as const;

/** The theme colour a part's resting `<kind>-*` class paints, if any. */
function token(
  element: Element,
  kind: "text" | "bg" | "border"
): string | null {
  const classes = (element.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter(name => name !== "" && !name.includes(":"));
  for (const name of classes) {
    const found = new RegExp(`^${kind}-([a-z-]+)$`).exec(name)?.[1];
    if (found !== undefined && scale.has(`--color-${found}`)) return found;
  }
  return null;
}

/** The colour of `name` in a mode, laid over `ground` where it is see-through. */
function colour(name: string, ctx: ResolveContext, ground?: Rgb): Rgb {
  const rgb = resolveColor(`var(--color-${name})`, ctx);
  return ground === undefined ? rgb : compositeOver(rgb, ground);
}

/** The words' colour: the nearest `text-*` up from `element`, else the page's. */
function inkOf(element: Element, stop: Element): string {
  for (
    let at: Element | null = element;
    at !== null && at !== stop.parentElement;
    at = at.parentElement
  ) {
    const found = token(at, "text");
    if (found !== null) return found;
  }
  return "foreground";
}

/** Draw one state and give back its strip. */
async function drawnStrip(answer: unknown): Promise<HTMLElement> {
  fetched.answer = answer;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <EnvironmentMark place="strip" />
      <EnvironmentMark place="bar" asked={false} />
    </QueryClientProvider>
  );
  let found: HTMLElement | null = null;
  await waitFor(() => {
    found = document.querySelector<HTMLElement>("[data-environment-strip]");
    expect(found).not.toBeNull();
  });
  return found as unknown as HTMLElement;
}

describe("the environment mark's contrast", () => {
  for (const [state, answer] of Object.entries(STATES)) {
    for (const [mode, ctx] of Object.entries(MODES)) {
      it(`${state}, ${mode}: every word on the strip 4.5:1, the edge 3:1 on the page`, async () => {
        const strip = await drawnStrip(answer);
        const page = colour("background", ctx);
        const surfaceName = token(strip, "bg");
        expect(surfaceName, "the strip paints a surface").not.toBeNull();
        const surface = colour(surfaceName ?? "", ctx, page);

        // Every element holding words of its own, HELD's tag apart.
        const worded = Array.from(strip.querySelectorAll("span")).filter(
          span =>
            span.getAttribute("data-testid") !== "held-tag" &&
            Array.from(span.childNodes).some(
              node => node.nodeType === 3 && node.textContent?.trim() !== ""
            )
        );
        expect(worded.length).toBeGreaterThanOrEqual(3);
        for (const span of worded) {
          const ink = colour(inkOf(span, strip), ctx, surface);
          expect(
            contrastRatio(ink, surface),
            `${span.textContent} (${inkOf(span, strip)} on ${surfaceName})`
          ).toBeGreaterThanOrEqual(4.5);
        }

        // Hovered, the strip's button draws a ring, never a fill: the words
        // keep the ground measured above.
        const button = strip.querySelector("button");
        expect(button).not.toBeNull();
        expect(
          (button?.getAttribute("class") ?? "")
            .split(/\s+/)
            .filter(name => name.startsWith("hover:bg-"))
        ).toEqual([]);

        const edge = token(strip, "border");
        expect(edge).not.toBeNull();
        expect(
          contrastRatio(colour(edge ?? "", ctx, page), page),
          `edge ${edge}`
        ).toBeGreaterThanOrEqual(3);

        const tag = strip.querySelector("[data-testid='held-tag']");
        if (state.startsWith("held")) {
          expect(tag).not.toBeNull();
          const red = colour(token(tag!, "bg") ?? "", ctx, surface);
          const words = colour(token(tag!, "text") ?? "", ctx, red);
          expect(contrastRatio(words, red), "HELD").toBeGreaterThanOrEqual(4.5);
        } else {
          expect(tag).toBeNull();
        }
      });
    }
  }

  it("resolves the theme it measures with: a ground and its words far apart, a ground against itself not at all", () => {
    // The control: a resolver that answered one colour for everything would
    // fail every case above, and one that answered black and white for
    // everything would pass them all.
    for (const ctx of Object.values(MODES)) {
      const page = colour("background", ctx);
      expect(contrastRatio(colour("foreground", ctx), page)).toBeGreaterThan(
        15
      );
      expect(
        contrastRatio(colour("environment-local-surface", ctx, page), page)
      ).toBeLessThan(1.3);
    }
  });
});
