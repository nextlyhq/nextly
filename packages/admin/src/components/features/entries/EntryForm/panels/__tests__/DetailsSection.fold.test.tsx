/**
 * Details folds to its heading and opens again from it, and its fold is
 * remembered for the person who chose it: the same after a reload, on an
 * entry and on a Single alike, and their own beside someone else's in the
 * same browser.
 *
 * The property separating this from a plausible broken fold is the memory
 * by person: a fold kept in component state passes the first test and fails
 * the reload, and one kept under one key for everyone fails the last.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

import { DetailsSection } from "../DetailsSection";
import { SingleDetailsSection } from "../SinglePanelSections";

const person = vi.hoisted(() => ({
  current: { id: "u1" } as { id: string } | undefined,
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: person.current }),
}));

const ENTRY = { id: "548e813c-8266-40c3-bd9c-ca1816f8" };

beforeEach(() => {
  person.current = { id: "u1" };
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

/** The Details heading's own button, and whether it says it is open. */
function foldButton(): HTMLElement {
  return screen.getByRole("button", { name: "Details" });
}

describe("Details' fold", () => {
  it("starts open for a person with no fold of their own, whatever was kept before they were known", async () => {
    // A fold kept while nobody was known yet, as on a slow first load.
    localStorage.setItem("nextly:admin:details-fold:signed-out", "folded");
    person.current = undefined;
    const view = render(<DetailsSection entry={ENTRY} />);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(foldButton()).toHaveAttribute("aria-expanded", "true");
    // The person becomes known, with nothing kept for them.
    person.current = { id: "u3" };
    view.rerender(<DetailsSection entry={ENTRY} />);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(foldButton()).toHaveAttribute("aria-expanded", "true");
  });

  it("takes the next person's own fold when the person changes while it is drawn", async () => {
    localStorage.setItem("nextly:admin:details-fold:u1", "folded");
    const view = render(<DetailsSection entry={ENTRY} />);
    await waitFor(() =>
      expect(foldButton()).toHaveAttribute("aria-expanded", "false")
    );
    person.current = { id: "u2" };
    view.rerender(<DetailsSection entry={ENTRY} />);
    await waitFor(() =>
      expect(foldButton()).toHaveAttribute("aria-expanded", "true")
    );
  });

  it("folds to its heading and opens again", async () => {
    render(<DetailsSection entry={ENTRY} />);
    expect(foldButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("ID")).toBeVisible();
    await userEvent.click(foldButton());
    expect(foldButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("ID")).not.toBeVisible();
    await userEvent.click(foldButton());
    expect(screen.getByText("ID")).toBeVisible();
  });

  it("stays folded for the same person after a reload", async () => {
    const first = render(<DetailsSection entry={ENTRY} />);
    await userEvent.click(foldButton());
    first.unmount();
    render(<DetailsSection entry={ENTRY} />);
    await waitFor(() =>
      expect(foldButton()).toHaveAttribute("aria-expanded", "false")
    );
  });

  it("is the same fold on a Single's Details", async () => {
    const first = render(<DetailsSection entry={ENTRY} />);
    await userEvent.click(foldButton());
    first.unmount();
    render(<SingleDetailsSection apiAddress={undefined} id={ENTRY.id} />);
    await waitFor(() =>
      expect(foldButton()).toHaveAttribute("aria-expanded", "false")
    );
  });

  it("keeps each person's own fold in one browser", async () => {
    const first = render(<DetailsSection entry={ENTRY} />);
    await userEvent.click(foldButton());
    first.unmount();
    person.current = { id: "u2" };
    render(<DetailsSection entry={ENTRY} />);
    // Given time to read a remembered fold, which this person has none of.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(foldButton()).toHaveAttribute("aria-expanded", "true");
  });
});
