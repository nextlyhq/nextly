import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect } from "vitest";

/** The admin's two colour modes, by the class its theme sets on its container. */
export const MODES = ["light", "dark"] as const;

export type Mode = (typeof MODES)[number];

/** Draws `ui` inside the admin's container in `mode`, where every `--nx-*` token takes that mode's value. */
export function renderIn(mode: Mode, ui: ReactElement): RenderResult {
  return render(
    <div className={`nextly-admin${mode === "dark" ? " dark" : ""}`}>{ui}</div>
  );
}

/** A colour of its own in markup: a literal, or a palette or arbitrary colour class. */
const OWN_COLOUR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|\b(?:bg|text|border|ring|fill|stroke)-(?:\[#|(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d))/i;

/** Every element under `root` takes its colours from the theme's tokens alone. */
export function expectThemeColours(root: HTMLElement): void {
  for (const element of [root, ...root.querySelectorAll("*")]) {
    const written = `${element.getAttribute("class") ?? ""} ${element.getAttribute("style") ?? ""}`;
    expect(written, element.outerHTML.slice(0, 120)).not.toMatch(OWN_COLOUR);
  }
}
