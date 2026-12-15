// @vitest-environment jsdom

/**
 * A new colour's contrast as one badge: the better pair of its two uses
 * (drawn on the site's Background, or under the site's Text) named, with its
 * verdict in light and in dark; the whole table opens on hover, keyboard
 * focus or a click, and stays until the author closes it.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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

/** A band as the badge says it, its short word and the rest read aloud. */
const SAID = {
  "Readable as text": "AA ✓",
  "Large text only": "Large text only",
  "Low contrast": "Low contrast",
} as const;

/** What the badge says of one pair of colours, by the table's own measure. */
const says = (foreground: string, background: string): string => {
  const line = contrastLine(foreground, background);
  return line === undefined ? "nothing" : SAID[line.band];
};

/** The table the badge opens. */
const table = (): HTMLElement | null =>
  screen.queryByRole("dialog", { name: "Contrast" });

/** The table once a resting pointer has opened it. */
async function hovered(): Promise<HTMLElement> {
  fireEvent.pointerEnter(badge(), { pointerType: "mouse" });
  return screen.findByRole("dialog", { name: "Contrast" }, { timeout: 2000 });
}

describe("a new colour's contrast badge", () => {
  it("names the pair it checked and its verdict in light and in dark", () => {
    // As text on the page: dark blue on white, and its own dark value,
    // light blue, on the dark page.
    render(
      <ColourContrastBadge
        colour={{ light: "#1d4ed8", dark: "#93c5fd" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toBe(
      "Contrast: Text on Page background, Light: AA ✓, Dark: AA ✓"
    );
    // One badge, no table until it is asked for.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("names the site's text on the colour where that is the better pair, a light fill", () => {
    // Pale yellow is low contrast as text on white, but the site's
    // near-black text reads well on it in light mode, and its dark value
    // carries the light text in dark mode.
    render(
      <ColourContrastBadge
        colour={{ light: "#fef9c3", dark: "#1e293b" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toBe(
      "Contrast: Text on this color, Light: AA ✓, Dark: AA ✓"
    );
  });

  it("chooses the pair of a colour with only a light value by light mode, and still says dark", () => {
    // Dark blue on white is about 6.7:1. In dark mode the same value is low
    // on the dark page, which is said, but doesn't choose the pair: judged in
    // both modes, neither pair would be the better one.
    expect(says("#1d4ed8", "#ffffff")).toBe("AA ✓");
    expect(says("#1d4ed8", "#0b0f19")).toBe("Low contrast");
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    expect(badge().textContent).toBe(
      "Contrast: Text on Page background, Light: AA ✓, Dark: Low contrast"
    );
  });

  it("chooses the pair of a colour with a dark value by both modes", () => {
    // In light alone the first pair is the better: the blue reads on white,
    // and the near-black text on it is for large text only. Its dark value is
    // nearly the dark page's own, where only the light text on it reads, so
    // across both modes the second pair is the better.
    const colour = { light: "#2563eb", dark: "#1e293b" };
    expect(says(colour.dark, "#0b0f19")).toBe("Low contrast");
    expect(says(colour.light, "#ffffff")).toBe("AA ✓");
    expect(says("#111827", colour.light)).toBe("Large text only");
    expect(says("#f9fafb", colour.dark)).toBe("AA ✓");
    render(<ColourContrastBadge colour={colour} partners={PARTNERS} />);
    expect(badge().textContent).toBe(
      "Contrast: Text on this color, Light: Large text only, Dark: AA ✓"
    );
  });

  it("says Large text only where the pair reaches 3:1 but not 4.5:1", () => {
    // #7c7c7c in light: about 4.2:1 on white, and the near-black text on
    // it about 4.2:1 too.
    expect(says("#7c7c7c", "#ffffff")).toBe("Large text only");
    expect(says("#111827", "#7c7c7c")).toBe("Large text only");
    render(
      <ColourContrastBadge colour={{ light: "#7c7c7c" }} partners={PARTNERS} />
    );
    expect(badge().textContent).toContain("Light: Large text only");
  });

  it("opens the full table on hover, and keeps it once the pointer leaves", async () => {
    render(
      <ColourContrastBadge
        colour={{ light: "#1d4ed8", dark: "#93c5fd" }}
        partners={PARTNERS}
      />
    );
    const opened = await hovered();
    const rows = within(opened).getAllByRole("row");
    // Its head, then both uses, each with a figure in light and in dark.
    expect(rows).toHaveLength(3);
    const ratio = (foreground: string, background: string) =>
      contrastLine(foreground, background)?.ratio ?? "";
    expect(rows[1]?.textContent).toContain("On background");
    expect(rows[1]?.textContent).toContain(ratio("#1d4ed8", "#ffffff"));
    expect(rows[1]?.textContent).toContain(ratio("#93c5fd", "#0b0f19"));
    expect(rows[2]?.textContent).toContain("With text");
    expect(rows[2]?.textContent).toContain(ratio("#111827", "#1d4ed8"));
    fireEvent.pointerLeave(badge(), { pointerType: "mouse" });
    // Longer than a tooltip would take to go.
    await act(() => new Promise(resolve => setTimeout(resolve, 500)));
    expect(table()).not.toBeNull();
  });

  it("opens no table for a pointer passing over", async () => {
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    fireEvent.pointerEnter(badge(), { pointerType: "mouse" });
    fireEvent.pointerLeave(badge(), { pointerType: "mouse" });
    await act(() => new Promise(resolve => setTimeout(resolve, 500)));
    expect(table()).toBeNull();
  });

  it("opens the table on keyboard focus, and Escape closes it with focus left on the badge", async () => {
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    await act(async () => badge().focus());
    expect(
      await screen.findByRole("dialog", { name: "Contrast" })
    ).toBeDefined();
    // It opens beside the form, taking no focus from it.
    expect(document.activeElement).toBe(badge());
    fireEvent.keyDown(badge(), { key: "Escape" });
    await waitFor(() => expect(table()).toBeNull());
    expect(document.activeElement).toBe(badge());
  });

  it("opens the table on a click, and a second click keeps it", async () => {
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    fireEvent.click(badge());
    expect(
      await screen.findByRole("dialog", { name: "Contrast" })
    ).toBeDefined();
    fireEvent.click(badge());
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(table()).not.toBeNull();
  });

  it("closes the table with its ×, handing focus to the badge without opening it again", async () => {
    render(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={PARTNERS} />
    );
    fireEvent.click(badge());
    const opened = await screen.findByRole("dialog", { name: "Contrast" });
    const close = within(opened).getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(table()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(badge()));
    expect(table()).toBeNull();
  });

  it("says a value that can't be measured, and draws nothing with no partner", () => {
    const { rerender } = render(
      <ColourContrastBadge
        colour={{ light: "var(--brand)" }}
        partners={PARTNERS}
      />
    );
    expect(badge().textContent).toBe("Contrast: Can't be measured");
    rerender(
      <ColourContrastBadge colour={{ light: "#1d4ed8" }} partners={{}} />
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
