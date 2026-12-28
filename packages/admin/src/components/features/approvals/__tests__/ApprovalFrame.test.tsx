/**
 * The approval page's bar and card, as any page drawn on its own takes them:
 * the site's name, a way back to the admin and who is signed in, read by the
 * frame itself, over one card in the page's one `main`; nobody named while the
 * person isn't known; and the email standing in for a missing name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, within } from "@admin/__tests__/utils";

const signOut = vi.hoisted(() => vi.fn(async () => undefined));
const person = vi.hoisted(() => ({
  user: undefined as { name: string; email: string } | undefined,
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => person,
}));
vi.mock("@admin/hooks/useLogout", () => ({ useLogout: () => signOut }));
vi.mock("@admin/context/providers/BrandingProvider", async importActual => ({
  ...(await importActual<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useAppName: () => "Harbor Cafe",
}));

import { ApprovalFrame } from "../ApprovalFrame";

beforeEach(() => {
  person.user = { name: "Sara Malik", email: "sara@example.test" };
  signOut.mockClear();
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

  it("tells its page the site's name and the person's, and never their email", () => {
    const told = vi.fn(() => <h1>Allow this app?</h1>);
    const drawn = render(<ApprovalFrame>{told}</ApprovalFrame>);
    expect(told).toHaveBeenLastCalledWith({
      site: "Harbor Cafe",
      personName: "Sara Malik",
    });
    drawn.unmount();
    person.user = { name: "", email: "sara@example.test" };
    render(<ApprovalFrame>{told}</ApprovalFrame>);
    expect(told).toHaveBeenLastCalledWith({
      site: "Harbor Cafe",
      personName: null,
    });
  });

  it.each([
    [{ name: "Sara Malik", email: "sara@example.test" }, "Not Sara?"],
    [{ name: "", email: "sara@example.test" }, "Not you?"],
    [
      {
        name: "Wolfeschlegelsteinhausenbergerdorff B.",
        email: "w@example.test",
      },
      "Not Wolfeschlegelsteinhausenbergerdorff?",
    ],
  ])("lets another person begin, in %o's place", (user, words) => {
    person.user = user;
    render(
      <ApprovalFrame nextPersonOpens="/admin/api/begin?as=new">
        <h1>Allow this app?</h1>
      </ApprovalFrame>
    );
    const bar = within(screen.getByRole("banner"));
    const button = bar.getByRole("button", { name: words });
    // Never wider than its share, whatever the name: a phone has no more room.
    expect(button).toHaveClass("max-w-[45%]", "truncate");
    fireEvent.click(button);
    expect(signOut).toHaveBeenCalledWith({ opens: "/admin/api/begin?as=new" });
  });

  it("asks nobody whether they are someone else on a page that has no place for it", () => {
    open();
    expect(screen.queryByRole("button")).toBeNull();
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
