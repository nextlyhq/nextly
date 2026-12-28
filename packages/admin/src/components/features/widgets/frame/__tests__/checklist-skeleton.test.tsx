/**
 * The setup card loading as the checklist it is: the checklist's own bar and
 * step lines, one for each step a project is usually offered, so the cards
 * under it stay where they are when its steps arrive. How tall the lines
 * stand is the browser's to say (`e2e/tests/loading-frame.spec`).
 */
import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CardSkeleton } from "../states";

describe("a checklist card's loading state", () => {
  it("draws a line for each step a project is usually offered", () => {
    const { container } = render(<CardSkeleton shape="checklist" />);
    const steps = container.querySelectorAll("ol > li");
    // The account, email, a style, the team, a collection, an entry and the
    // Singles: storage and sample content are not offered on every project.
    expect(steps).toHaveLength(7);
    // Each a checklist step, drawn by the checklist's own line.
    for (const step of steps) {
      expect(step.getAttribute("data-status")).toBe("open");
    }
    // No list rows stand in for the steps.
    expect(container.querySelector('[data-shape="checklist"]')).not.toBeNull();
  });

  it.each([
    [
      "email",
      1,
      /^Settings → Email, with a test send \(/,
      "Open email settings",
    ],
    ["style", 2, "Comes with the style presets", "Later"],
  ])(
    "holds the room of the %s step's hint and buttons, unseen",
    (_, place, hint, action) => {
      const { container } = render(<CardSkeleton shape="checklist" />);
      const step = container.querySelectorAll<HTMLElement>("ol > li")[place];
      for (const words of [hint, action, "Skip"]) {
        const held = within(step).getByText(words);
        expect(held.closest(".invisible")).not.toBeNull();
      }
    }
  );

  it("is hidden from assistive technology but says it is loading", () => {
    const { getByText, container } = render(<CardSkeleton shape="checklist" />);
    expect(getByText("Loading")).toBeTruthy();
    expect(
      container.querySelector("ol")?.closest('[aria-hidden="true"]')
    ).not.toBeNull();
  });
});
