/**
 * The selected version row's muted captions read on the fill that marks the
 * selection, under a brand as well as under the default theme.
 *
 * The row marks its selection with `bg-accent`, and its secondary lines — the
 * version number and the changed-fields summary — are drawn in the colour the
 * row's own override class gives every muted caption on it. That colour is not
 * free to be just the page's foreground: a site's brand recolours the accent
 * to any colour (the e2e suite's amber among them), and a light fill in dark
 * mode leaves the page's white ink short of AA's 4.5:1. The ink that reaches
 * the minimum on every accent is the one the theme pairs with it,
 * `--nx-accent-foreground`, which the brand stylesheet picks by measured
 * contrast against the accent itself.
 *
 * Each case renders the selected row, then measures the colour each caption
 * renders in — the override on the row's button outranks the caption's own
 * muted class, two classes beating one — against the row's fill composited
 * over each surface the sheet can sit on: the page, a card and a popover.
 *
 * jsdom computes no stylesheet, so the colours are resolved from the theme
 * file and the classes as written.
 *
 * @module components/features/versions/__tests__/HistoryStoryRows.selected-caption-contrast.test
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen, within } from "@admin/__tests__/utils";
import type { VersionMeta, VersionScope } from "@admin/services/versionApi";
import { getBrandingCss } from "nextly/config";
import { describe, expect, it, vi } from "vitest";

import {
  compositeOver,
  contrastRatio,
  type Rgb,
} from "../../../../../../ui/src/styles/contrast/color";
import {
  parseThemeScale,
  parseThemeTokens,
  type TokenMap,
} from "../../../../../../ui/src/styles/contrast/parse-theme";
import {
  applyOpacity,
  resolveColor,
  type ResolveContext,
} from "../../../../../../ui/src/styles/contrast/resolve";

import { VersionStoryRow } from "../HistoryStoryRows";
import type { Predecessor } from "../version-pairing";

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(
  resolve(here, "../../../../../../ui/src/styles/theme.css"),
  "utf8"
);
const theme = parseThemeTokens(themeCss);
const scale = parseThemeScale(themeCss);

/** The brand the e2e suite configures for the playground's admin: indigo, on an amber accent. */
const INDIGO = "#6366f1";
const AMBER = "#f59e0b";
const BRAND = { colors: { primary: INDIGO, accent: AMBER } };

/** The declarations the admin's server stylesheet writes for the brand. */
const brandTokens: TokenMap = new Map(
  [
    ...(getBrandingCss(BRAND) ?? "").matchAll(/(--nx-[\w-]+)\s*:\s*([^;]+);/g),
  ].map(([, name, value]) => [name ?? "", (value ?? "").trim()])
);

/** The theme and brand in each mode: the four states the row can render under. */
const CONTEXTS: Record<string, ResolveContext> = {
  "light with the default theme": { tokens: theme.light, scale },
  "dark with the default theme": { tokens: theme.dark, scale },
  "light under the brand": {
    tokens: new Map([...theme.light, ...brandTokens]),
    scale,
  },
  "dark under the brand": {
    tokens: new Map([...theme.dark, ...brandTokens]),
    scale,
  },
};

/** The surfaces the history sheet's list can sit on. */
const SURFACES = ["background", "card", "popover"] as const;

/** AA for small text. */
const SMALL_TEXT = 4.5;

function bareClasses(element: Element): string[] {
  return (element.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter(name => name !== "" && !name.includes(":"));
}

/** The theme colour a `text-*` or `bg-*` class paints, with its opacity. */
function colourClass(
  element: Element,
  prefix: "text" | "bg"
): { token: string; opacity: number } | undefined {
  for (const name of bareClasses(element)) {
    const match = new RegExp(`^${prefix}-([a-z-]+)(?:/(\\d+))?$`).exec(name);
    const token = match?.[1];
    if (token && scale.has(`--color-${token}`)) {
      return { token, opacity: match?.[2] ? Number(match[2]) / 100 : 1 };
    }
  }
  return undefined;
}

function paint(
  { token, opacity }: { token: string; opacity: number },
  ctx: ResolveContext
): Rgb {
  return applyOpacity(resolveColor(`var(--color-${token})`, ctx), opacity);
}

/** The colour class of the element, or of its nearest ancestor with one. */
function nearestColour(
  element: Element,
  prefix: "text" | "bg"
): { token: string; opacity: number } {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const found = colourClass(at, prefix);
    if (found) return found;
  }
  throw new Error(`no ${prefix} colour on or above the element`);
}

/** The classes a selected row's button overrides its inner captions with: the class each selector matches, and the ink that selector paints. */
const OVERRIDES = [
  {
    selector: "text-muted-foreground",
    ink: /\[&_\.text-muted-foreground\]:text-([a-z-]+)\b/,
  },
  {
    selector: "text-foreground",
    ink: /\[&_\.text-foreground\]:text-([a-z-]+)\b/,
  },
];

/**
 * Whether the override `carrier` writes for `selector` reaches the caption:
 * the selector must match the caption itself or a wrapper of it below the
 * carrier, since that matched element is where the colour is set and
 * inherited from. An override for another caption's class never colours
 * this one.
 */
function overrideReaches(
  caption: Element,
  carrier: Element,
  selector: string
): boolean {
  for (
    let at: Element | null = caption;
    at && at !== carrier.parentElement;
    at = at.parentElement
  ) {
    if (bareClasses(at).includes(selector)) return true;
  }
  return false;
}

/**
 * The colour an inner caption renders in: the row button's override where one
 * governs it (its two-class selector outranks the caption's own class, so it
 * is the colour that renders), else the caption's own.
 */
function effectiveInk(caption: Element): { token: string; opacity: number } {
  for (
    let at: Element | null = caption.parentElement;
    at;
    at = at.parentElement
  ) {
    const classes = at.getAttribute("class") ?? "";
    for (const { selector, ink } of OVERRIDES) {
      const found = ink.exec(classes);
      if (found?.[1] && overrideReaches(caption, at, selector)) {
        return { token: found[1], opacity: 1 };
      }
    }
  }
  return nearestColour(caption, "text");
}

/**
 * The contrast the caption reaches on the row's fill, over each surface, in
 * each of the four theme-and-brand states, lowest first, with the class it is
 * painted with.
 */
function contrasts(caption: HTMLElement): {
  inkClass: string;
  measured: { ratio: number; where: string }[];
} {
  const ink = effectiveInk(caption);
  const fill = nearestColour(caption, "bg");
  const measured = Object.entries(CONTEXTS).flatMap(([state, ctx]) =>
    SURFACES.map(surface => {
      const ground = compositeOver(
        paint(fill, ctx),
        paint({ token: surface, opacity: 1 }, ctx)
      );
      const words = compositeOver(paint(ink, ctx), ground);
      return {
        ratio: contrastRatio(words, ground),
        where: `${state} ${surface}`,
      };
    })
  );
  measured.sort((a, b) => a.ratio - b.ratio);
  return { inkClass: `text-${ink.token}`, measured };
}

function expectReadable(caption: HTMLElement): void {
  const { inkClass, measured } = contrasts(caption);
  const [lowest] = measured;
  if (!lowest) throw new Error("nothing measured");
  expect(
    lowest.ratio,
    `"${caption.textContent}" in ${inkClass} reads ${lowest.ratio.toFixed(2)}:1 on ${lowest.where}`
  ).toBeGreaterThanOrEqual(SMALL_TEXT);
}

/**
 * The fill a hovered selected row paints, from its classes as written: the
 * row's own important hover fill wins while it is selected, and without one
 * the base translucent hover fill is what the hovered row paints.
 */
function hoveredFill(row: HTMLElement): { token: string; opacity: number } {
  const classes = row.getAttribute("class") ?? "";
  if (classes.includes("hover:bg-accent!")) {
    return { token: "accent", opacity: 1 };
  }
  const base = /hover:bg-accent\/(\d+)/.exec(classes);
  return { token: "accent", opacity: base ? Number(base[1]) / 100 : 1 };
}

/** The hovered row's fill under the ink each caption reads in, lowest first. */
function hoveredContrasts(
  caption: HTMLElement,
  row: HTMLElement
): {
  inkClass: string;
  measured: { ratio: number; where: string }[];
} {
  const ink = effectiveInk(caption);
  const fill = hoveredFill(row);
  const measured = Object.entries(CONTEXTS).flatMap(([state, ctx]) =>
    SURFACES.map(surface => {
      const ground = compositeOver(
        paint(fill, ctx),
        paint({ token: surface, opacity: 1 }, ctx)
      );
      const words = compositeOver(paint(ink, ctx), ground);
      return {
        ratio: contrastRatio(words, ground),
        where: `hovered ${state} ${surface}`,
      };
    })
  );
  measured.sort((a, b) => a.ratio - b.ratio);
  return { inkClass: `text-${ink.token}`, measured };
}

function expectReadableHovered(caption: HTMLElement, row: HTMLElement): void {
  const { inkClass, measured } = hoveredContrasts(caption, row);
  const [lowest] = measured;
  if (!lowest) throw new Error("nothing measured");
  expect(
    lowest.ratio,
    `"${caption.textContent}" in ${inkClass} reads ${lowest.ratio.toFixed(2)}:1 on ${lowest.where}`
  ).toBeGreaterThanOrEqual(SMALL_TEXT);
}

/**
 * The fill an unselected row paints while hovered, from its classes as
 * written: its one `hover:bg-*` class, with its opacity.
 */
function unselectedHoverFill(row: HTMLElement): {
  token: string;
  opacity: number;
} {
  const found = /(?:^|\s)hover:bg-([a-z-]+)(?:\/(\d+))?(?=\s|$)/.exec(
    row.getAttribute("class") ?? ""
  );
  const token = found?.[1];
  if (!token || !scale.has(`--color-${token}`)) {
    throw new Error("no hover fill on the row");
  }
  return { token, opacity: found[2] ? Number(found[2]) / 100 : 1 };
}

/** A caption's own ink on the unselected row's hovered fill, lowest first. */
function expectReadableOnHover(caption: HTMLElement, row: HTMLElement): void {
  const ink = nearestColour(caption, "text");
  const fill = unselectedHoverFill(row);
  const measured = Object.entries(CONTEXTS).flatMap(([state, ctx]) =>
    SURFACES.map(surface => {
      const ground = compositeOver(
        paint(fill, ctx),
        paint({ token: surface, opacity: 1 }, ctx)
      );
      const words = compositeOver(paint(ink, ctx), ground);
      return {
        ratio: contrastRatio(words, ground),
        where: `hovered ${state} ${surface}`,
      };
    })
  );
  measured.sort((a, b) => a.ratio - b.ratio);
  const [lowest] = measured;
  if (!lowest) throw new Error("nothing measured");
  expect(
    lowest.ratio,
    `"${caption.textContent}" in text-${ink.token} reads ${lowest.ratio.toFixed(2)}:1 on ${lowest.where}`
  ).toBeGreaterThanOrEqual(SMALL_TEXT);
}

const scope: VersionScope = {
  kind: "collection",
  slug: "posts",
  entryId: "e1",
};

function version(versionNo: number, minutes: number): VersionMeta {
  return {
    id: `v${versionNo}`,
    versionNo,
    status: "draft",
    isAutosave: false,
    label: null,
    locale: "en",
    sourceVersionNo: null,
    createdBy: "u1",
    author: { kind: "person", id: "u1", name: "Ana" },
    createdAt: new Date(Date.UTC(2026, 9, 14, 9, minutes)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 9, 14, 9, minutes)).toISOString(),
  };
}

const FIRST: Predecessor = { kind: "first" };

function renderSelectedRow(): void {
  render(
    <VersionStoryRow
      scope={scope}
      entry={{ version: version(3, 3), parts: [], publish: false, folded: [] }}
      previous={() => FIRST}
      partsLabel={(): string => ""}
      summarised={false}
      selected={3}
      onSelect={vi.fn()}
    />
  );
}

function selectedRow(): HTMLElement {
  return screen.getByRole("button", { name: /Version 3/ });
}

describe("the selected version row's muted captions", () => {
  it("the version number reads on the fill that marks the selection", () => {
    renderSelectedRow();
    const row = selectedRow();
    // The selection is marked by the row's own fill.
    expect(bareClasses(row)).toContain("bg-accent");
    const number = screen.getByText("Version").parentElement;
    if (!number) throw new Error("no version-number caption");
    // Written muted, so the row's override is what colours it here.
    expect(bareClasses(number)).toContain("text-muted-foreground");
    expectReadable(number);
  });

  it("the changed-fields line reads on it too", () => {
    renderSelectedRow();
    const row = selectedRow();
    const summary = within(row).getByText("The first recorded version");
    expect(bareClasses(summary)).toContain("text-muted-foreground");
    expectReadable(summary);
  });

  it("the lead text reads on it as well, not just the muted lines", () => {
    // The row's own words — the time and the actor — carry the page's
    // foreground class, which the fill must also carry under a brand.
    renderSelectedRow();
    const row = selectedRow();
    const lead = row.querySelector("time");
    if (!lead) throw new Error("no lead time in the row");
    expect(bareClasses(lead)).toContain("text-foreground");
    expectReadable(lead);
  });

  it("the row reads on the hovered fill too", () => {
    // Hovering swaps the selected row's fill for the base hover fill unless
    // the selected row holds its own: the translucent one composites over
    // the sheet, and a light brand accent over a dark sheet leaves the
    // paired ink short of the minimum. The fill the row paints while
    // hovered must carry the ink in every state.
    renderSelectedRow();
    const row = selectedRow();
    const lead = row.querySelector("time");
    if (!lead) throw new Error("no lead time in the row");
    expectReadableHovered(lead, row);
  });
});

describe("an unselected version row while hovered", () => {
  // The hover only says "this row can be chosen": the row keeps its own
  // inks, so the fill under them must carry those inks in every state. A
  // brand recolours the accent to any colour, and a translucent accent under
  // the muted caption fell to about 2.2:1 in dark mode under the e2e brand.
  function renderUnselectedRow(): HTMLElement {
    render(
      <VersionStoryRow
        scope={scope}
        entry={{
          version: version(3, 3),
          parts: [],
          publish: false,
          folded: [],
        }}
        previous={() => FIRST}
        partsLabel={(): string => ""}
        summarised={false}
        selected={null}
        onSelect={vi.fn()}
      />
    );
    return screen.getByRole("button", { name: /Version 3/ });
  }

  it("keeps the version number and the changed-fields line readable", () => {
    const row = renderUnselectedRow();
    const number = screen.getByText("Version").parentElement;
    if (!number) throw new Error("no version-number caption");
    expect(bareClasses(number)).toContain("text-muted-foreground");
    expectReadableOnHover(number, row);
    const summary = within(row).getByText("The first recorded version");
    expect(bareClasses(summary)).toContain("text-muted-foreground");
    expectReadableOnHover(summary, row);
  });

  it("keeps the lead text readable", () => {
    const row = renderUnselectedRow();
    const lead = row.querySelector("time");
    if (!lead) throw new Error("no lead time in the row");
    expectReadableOnHover(lead, row);
  });
});
