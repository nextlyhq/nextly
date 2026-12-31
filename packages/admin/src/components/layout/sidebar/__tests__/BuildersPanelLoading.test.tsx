/**
 * The Builders panel's placeholder, drawn while the panel loads: the panel's
 * own frame, find box and loading line, so nothing moves when it arrives.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BUILDERS_PANEL_CLASS,
  BuildersPanelLoading,
} from "../BuildersPanelLoading";

afterEach(cleanup);

describe("the Builders panel's placeholder", () => {
  it("draws the panel's frame, its find box waiting, and that it is loading", () => {
    render(<BuildersPanelLoading />);
    const nav = screen.getByRole("navigation", { name: "Builders" });
    expect(nav).toHaveClass(...BUILDERS_PANEL_CLASS.split(" "));
    expect(
      screen.getByRole("textbox", {
        name: "Find a collection, Single or field group",
      })
    ).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });
});
