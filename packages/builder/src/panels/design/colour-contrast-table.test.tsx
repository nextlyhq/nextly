// @vitest-environment jsdom

/**
 * A colour's contrast in its editor, as a table: "On background" and "With
 * text" down the side, "Light" and "Dark" across, each cell a ratio and a
 * verdict in words.
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import { cleanup, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ColourContrastTable,
  contrastPartnersOf,
} from "./colour-contrast-table";
import { contrastLine } from "./variable-contrast";

afterEach(cleanup);

const colour = (name: string, light: string, dark?: string): SiteToken =>
  ({
    name,
    kind: "color",
    values: dark === undefined ? { light } : { light, dark },
  }) as SiteToken;

const SITE: SiteTokenSet = {
  tokens: [
    colour("color.background", "#ffffff", "#0b0f19"),
    colour("color.text", "#111827", "#f9fafb"),
    colour("color.brand", "#6b7280", "#9ca3af"),
  ],
} as SiteTokenSet;

const none = (): undefined => undefined;

/** The table's cells as text, row by row, headings included. */
function cells(): string[][] {
  const table = screen.getByRole("table", { name: "Contrast" });
  return within(table)
    .getAllByRole("row")
    .map(row =>
      [...row.querySelectorAll("th, td")].map(cell =>
        (cell.textContent ?? "").replace(/\s+/g, " ").trim()
      )
    );
}

const said = (foreground: string, background: string): string => {
  const line = contrastLine(foreground, background);
  return `${line?.ratio} ${line?.band}`;
};

describe("a colour's contrast table", () => {
  it("lays out On background and With text by Light and Dark, each a ratio and a verdict", () => {
    const brand = SITE.tokens[2]!;
    render(
      <ColourContrastTable
        colour={brand.values}
        partners={contrastPartnersOf(brand, SITE, none)}
      />
    );
    expect(cells()).toEqual([
      ["", "Light", "Dark"],
      ["On background", said("#6b7280", "#ffffff"), said("#9ca3af", "#0b0f19")],
      ["With text", said("#111827", "#6b7280"), said("#f9fafb", "#9ca3af")],
    ]);
    // Each verdict is one of the three phrases.
    expect(cells()[1]?.[1]).toMatch(
      /(Readable as text|Large text only|Low contrast)$/
    );
  });

  it('says "Same in dark mode" in a dark cell where the colour keeps its light value', () => {
    const muted = colour("color.muted", "#6b7280");
    render(
      <ColourContrastTable
        colour={muted.values}
        partners={contrastPartnersOf(muted, SITE, none)}
      />
    );
    // Dark cells only, and only where the partner changes in dark mode.
    expect(cells()[1]?.[2]).toMatch(/Same in dark mode$/);
    expect(cells()[1]?.[1]).not.toMatch(/Same in dark mode/);
    cleanup();
    const brand = SITE.tokens[2]!;
    render(
      <ColourContrastTable
        colour={brand.values}
        partners={contrastPartnersOf(brand, SITE, none)}
      />
    );
    expect(cells()[1]?.[2]).not.toMatch(/Same in dark mode/);
    cleanup();
    // A partner that doesn't change in dark mode: nothing to say.
    const lightOnly = {
      tokens: [colour("color.background", "#ffffff"), muted],
    } as SiteTokenSet;
    render(
      <ColourContrastTable
        colour={muted.values}
        partners={contrastPartnersOf(muted, lightOnly, none)}
      />
    );
    expect(cells()[1]?.[2]).not.toMatch(/Same in dark mode/);
  });

  it("leaves out the row a colour would be measured against itself", () => {
    const background = SITE.tokens[0]!;
    render(
      <ColourContrastTable
        colour={background.values}
        partners={contrastPartnersOf(background, SITE, none)}
      />
    );
    expect(cells().map(row => row[0])).toEqual(["", "With text"]);
  });

  it("reads a partner the site's code supplies when the site stores none", () => {
    const brand = colour("color.brand", "#2563eb");
    const supplied = (identity: string) =>
      identity === "color.background" ? SITE.tokens[0] : undefined;
    render(
      <ColourContrastTable
        colour={brand.values}
        partners={contrastPartnersOf(
          brand,
          { tokens: [brand] } as SiteTokenSet,
          supplied
        )}
      />
    );
    expect(cells().map(row => row[0])).toEqual(["", "On background"]);
  });

  it("says a value that can't be measured, and draws nothing with no partner", () => {
    const odd = colour("color.odd", "var(--x)");
    const { unmount } = render(
      <ColourContrastTable
        colour={odd.values}
        partners={contrastPartnersOf(odd, SITE, none)}
      />
    );
    expect(cells()[1]?.[1]).toBe("Can't be measured");
    unmount();
    const { container } = render(
      <ColourContrastTable colour={odd.values} partners={{}} />
    );
    expect(container.innerHTML).toBe("");
  });
});
