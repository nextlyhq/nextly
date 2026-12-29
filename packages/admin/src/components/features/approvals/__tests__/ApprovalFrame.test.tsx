/**
 * The approval page's bar and card, as any page drawn on its own takes them:
 * the site's name, a way back to the admin and who is signed in, read by the
 * frame itself, over one card in the page's one `main`; nobody named while the
 * person isn't known; and the email standing in for a missing name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

const person = vi.hoisted(() => ({
  user: undefined as { name: string; email: string } | undefined,
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => person,
}));
vi.mock("@admin/context/providers/BrandingProvider", async importActual => ({
  ...(await importActual<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useAppName: () => "Harbor Cafe",
}));

import { ApprovalFrame } from "../ApprovalFrame";

beforeEach(() => {
  person.user = { name: "Sara Malik", email: "sara@example.test" };
});

const open = () =>
  render(
    <ApprovalFrame>
      <h1>Allow this app?</h1>
    </ApprovalFrame>
  );

describe("the approval frame", () => {
  it("draws the bar over one card, which holds what the page gives it", () => {
    open();
    const bar = screen.getByRole("banner");
    expect(within(bar).getByText("Harbor Cafe")).toBeInTheDocument();
    expect(
      within(bar).getByRole("link", { name: "Go to the admin" })
    ).toHaveAttribute("href", "/admin");
    expect(
      within(bar).getByRole("img", { name: "Signed in as Sara Malik" })
    ).toHaveTextContent("SM");
    // One main region, holding the page's own heading and none of the frame's.
    const main = screen.getAllByRole("main");
    expect(main).toHaveLength(1);
    expect(
      within(main[0]!)
        .getAllByRole("heading")
        .map(heading => heading.textContent)
    ).toEqual(["Allow this app?"]);
  });

  it("names the person by email where they have no name", () => {
    person.user = { name: "", email: "sara@example.test" };
    open();
    expect(
      screen.getByRole("img", { name: "Signed in as sara@example.test" })
    ).toBeInTheDocument();
  });

  it("names nobody until it is known who is signed in", () => {
    person.user = undefined;
    open();
    expect(screen.queryByRole("img", { name: /Signed in as/ })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Allow this app?" })
    ).toBeInTheDocument();
  });
});
