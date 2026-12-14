// @vitest-environment jsdom

/**
 * A new colour's contrast as one badge: "AA ✓" where the colour is readable
 * as text in each mode it has a value for, in at least one of its two uses
 * (drawn on the site's Background, or under the site's Text); the ratios and
 * verdicts of both uses in its tooltip, on hover or keyboard focus.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ColourContrastBadge } from "./colour-contrast-badge";
import { contrastLine } from "./variable-contrast";

afterEach(cleanup);

/** White page, near-black text, as most sites start. */
const PARTNERS = {
  background: { light: "#ffffff", dark: "#0b0f19" },
  text: { light: "#111827", dark: "#f9fafb" },
};

/** The badge: one button, named by what it shows. */
const badge = (): HTMLElement =>
  screen.getByRole("button", { name: /^Contrast/ });

/** The words the table says for one pair, for comparing with the tooltip. */
const said = (foreground: string, background: string): string => {
  const line = contrastLine(foreground, background);
  return `${line?.ratio}, ${line?.band}`;
};

describe("a new colour's contrast badge", () => {
  it('says "AA ✓" for a colour readable as text in light and dark', () => {
    // As text on the page: dark blue on white, and its own dark value,
    // light blue, on the dark page.
    render(
      <ColourContrastBadge
        colour={{ light: "#1d4ed8", dark: "#93c5fd" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toContain("AA ✓");
    // One badge, no table.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("passes a colour readable under the site's text, a light fill", () => {
    // Pale yellow is low contrast as text on white, but the site's
    // near-black text reads well on it in light mode, and its dark value
    // carries the light text in dark mode.
    render(
      <ColourContrastBadge
        colour={{ light: "#fef9c3", dark: "#1e293b" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toContain("AA ✓");
  });

  it('says "AA ✓" for a colour with only a light value, readable as text in light, against partners with dark values', () => {
    // Dark blue on white is about 6.7:1. In dark mode the same value would
    // be low on the dark page and under the light text, but a colour with
    // no dark value of its own is judged in light mode only.
    expect(said("#1d4ed8", "#ffffff")).toMatch(/Readable as text$/);
    expect(said("#1d4ed8", "#0b0f19")).toMatch(/Low contrast$/);
    expect(said("#111827", "#1d4ed8")).toMatch(/Low contrast$/);
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    expect(badge().textContent).toContain("AA ✓");
  });

  it("judges a colour with a dark value in both modes", () => {
    // The same dark blue as its own dark value: low on the dark page, and
    // the near-black text is low on it in light, so neither use reads in
    // both modes.
    render(
      <ColourContrastBadge
        colour={{ light: "#1d4ed8", dark: "#1d4ed8" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toContain("Low contrast");
    expect(badge().textContent).not.toContain("AA ✓");
  });

  it("says Low contrast where neither use is readable in both modes", () => {
    // Mid grey in both modes: low beside white and under the light text
    // in dark, so each use has a low mode.
    render(
      <ColourContrastBadge
        colour={{ light: "#9ca3af", dark: "#9ca3af" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toContain("Low contrast");
    expect(badge().textContent).not.toContain("AA ✓");
  });

  it("says Large text only where the best use reaches 3:1 but not 4.5:1", () => {
    // #7c7c7c in light: about 4.2:1 on white, and the near-black text on
    // it about 4.2:1 too.
    expect(said("#7c7c7c", "#ffffff")).toMatch(/Large text only$/);
    expect(said("#111827", "#7c7c7c")).toMatch(/Large text only$/);
    render(
      <ColourContrastBadge colour={{ light: "#7c7c7c" }} partners={PARTNERS} />
    );
    expect(badge().textContent).toContain("Large text only");
  });

  it("shows the details of both uses on hover", async () => {
    render(
      <ColourContrastBadge
        colour={{ light: "#1d4ed8", dark: "#93c5fd" }}
        partners={PARTNERS}
      />
    );
    fireEvent.pointerMove(badge());
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    const text = tip.textContent ?? "";
    expect(text).toContain("On background");
    expect(text).toContain(`Light ${said("#1d4ed8", "#ffffff")}`);
    expect(text).toContain(`Dark ${said("#93c5fd", "#0b0f19")}`);
    expect(text).toContain("With text");
    expect(text).toContain(`Light ${said("#111827", "#1d4ed8")}`);
  });

  it("shows the details on keyboard focus too", async () => {
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    await act(async () => {
      badge().focus();
    });
    const tip = await screen.findByRole("tooltip");
    // With no dark value of its own, only light mode is judged and shown.
    expect(tip.textContent).toContain(`Light ${said("#1d4ed8", "#ffffff")}`);
    expect(tip.textContent).not.toContain("Dark");
    await act(async () => {
      badge().blur();
    });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  it("draws its details above the Add color form it sits in", async () => {
    // The form is a popover, drawn on the popover layer; a tooltip left on
    // its own lower layer opens behind the form, where it can't be read.
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    fireEvent.pointerMove(badge());
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    const content = document.querySelector('[data-slot="tooltip-content"]');
    expect(content?.classList.contains("nx-colour-badge__tip")).toBe(true);
    const read = (path: string): string =>
      readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
    const popoverLayer = Number(
      /"z-\[(\d+)\]/.exec(
        read("../../../../ui/src/components/popover.tsx")
      )?.[1]
    );
    const tipLayer = Number(
      /\[data-slot="tooltip-content"\]\.nx-colour-badge__tip\s*\{[^}]*z-index:\s*(\d+)/.exec(
        read("../../styles/colour-editor.css")
      )?.[1]
    );
    expect(popoverLayer).toBeGreaterThan(0);
    expect(tipLayer).toBeGreaterThan(popoverLayer);
  });

  it("says a value that can't be measured, and draws nothing with no partner", () => {
    const { rerender } = render(
      <ColourContrastBadge
        colour={{ light: "var(--brand)" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toContain("Can't be measured");
    rerender(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={{}} />
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
