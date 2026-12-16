// @vitest-environment jsdom

/**
 * The "Reuse" column's cells: a linked library's row says Linked, a saved
 * section's row says Copy, each with the builder's mark and its tip.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CopyMarkCell, LinkedMarkCell } from "./reuse-mark-cell";

afterEach(cleanup);

describe("the Reuse column's cell", () => {
  it("says Linked on a linked library's row", () => {
    render(<LinkedMarkCell />);
    const mark = screen.getByText("Linked").closest(".nx-reuse-mark");
    expect(mark?.getAttribute("data-family")).toBe("linked");
    expect(mark?.getAttribute("title")).toBe(
      "Linked: change it once, and every page that uses it changes."
    );
    // Inside the builder's tokens, so the admin draws the builder's colours.
    expect(mark?.closest(".nx-builder-tokens")).not.toBeNull();
  });

  it("says Copy on a saved section's row", () => {
    render(<CopyMarkCell />);
    expect(
      screen
        .getByText("Copy")
        .closest(".nx-reuse-mark")
        ?.getAttribute("data-family")
    ).toBe("copy");
  });
});

describe("where the admin draws the mark", () => {
  it("loads the builder's stylesheet with the cells and the overview", () => {
    // The mark's look is the builder sheet's: a part that drew it without
    // the sheet would show a bare word with no colour.
    const entry = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "index.ts"),
      "utf8"
    );
    for (const part of [
      "./reuse-mark-cell",
      "./overview/PageBuilderOverview",
    ]) {
      expect(entry, part).toContain(`withEditorStylesheet(import("${part}"))`);
    }
  });
});
