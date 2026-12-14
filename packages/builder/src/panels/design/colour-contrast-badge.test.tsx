// @vitest-environment jsdom

/**
 * A new colour's contrast as one badge: "AA ✓" where the colour is readable
 * as text in light and dark, in at least one of its two uses (drawn on the
 * site's Background, or under the site's Text); the ratios and verdicts of
 * both uses in its tooltip, on hover or keyboard focus.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

  it("says Low contrast where neither use is readable in both modes", () => {
    // Mid grey: low beside white, and low under the near-black text.
    render(
      <ColourContrastBadge colour={{ light: "#9ca3af" }} partners={PARTNERS} />
    );
    expect(badge().textContent).toContain("Low contrast");
    expect(badge().textContent).not.toContain("AA ✓");
  });

  it("says Large text only where the best use reaches 3:1 but not 4.5:1", () => {
    // #8a8a8a on white is about 3.4:1; the near-black text on it is
    // about 5:1 in light but the light text on it about 3.4:1 in dark.
    render(
      <ColourContrastBadge colour={{ light: "#8a8a8a" }} partners={PARTNERS} />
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
    // With no dark value of its own, the colour keeps its light one.
    expect(tip.textContent).toContain("Same in dark mode");
    await act(async () => {
      badge().blur();
    });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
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
