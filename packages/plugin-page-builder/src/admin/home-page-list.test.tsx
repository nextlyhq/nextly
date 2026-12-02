// @vitest-environment jsdom
/**
 * The homepage on the admin's Pages list: the badge on the homepage's row
 * alone, and "Set as homepage…", which asks first, naming both pages, and
 * says why a page can't be set.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let homeRead: unknown = { state: "ready", page: null, mode: "pages" };
const setHomePage = vi.fn<(id: string | null) => Promise<unknown>>();
vi.mock("./home-page-client", () => ({
  useHomePage: () => homeRead,
  homePageIdOf: (home: { state: string; page?: { id: string } | null }) =>
    home.state === "ready" ? (home.page?.id ?? null) : null,
  useSetHomePage: (onRefused: (error: Error) => void) => (id: string | null) =>
    setHomePage(id).catch((error: Error) => {
      onRefused(error);
      return undefined;
    }),
}));

let candidateRead: unknown;
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  readPluginRoute: async () => candidateRead,
}));

const toastSuccess = vi.fn();
vi.mock("@nextlyhq/ui", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    toast: { ...(real.toast as object), success: toastSuccess, error: vi.fn() },
  };
});

const { HomepageBadgeCell, SetHomepageRowAction } = await import(
  "./home-page-list"
);

const summary = (id: string, title: string, status = "published") => ({
  collection: "pages",
  id,
  title,
  slug: id,
  status,
});

beforeEach(() => {
  homeRead = { state: "ready", page: summary("h", "Home"), mode: "pages" };
  setHomePage.mockReset();
  toastSuccess.mockReset();
});
afterEach(cleanup);

describe("the Homepage badge", () => {
  it("is on the homepage's row alone", () => {
    render(<HomepageBadgeCell row={{ id: "h" }} />);
    expect(screen.getByText("Homepage")).toBeTruthy();
    cleanup();
    render(<HomepageBadgeCell row={{ id: "a" }} />);
    expect(screen.queryByText("Homepage")).toBeNull();
  });
});

describe("Set as homepage… on a row", () => {
  const open = (id: string) => {
    const onClose = vi.fn();
    render(
      <SetHomepageRowAction
        rows={[{ collection: "pages", id }]}
        onClose={onClose}
      />
    );
    return onClose;
  };

  it("asks first, naming the page and the homepage it replaces, then sets it", async () => {
    candidateRead = {
      page: summary("h", "Home"),
      mode: "pages",
      candidate: summary("a", "About"),
    };
    setHomePage.mockResolvedValue({ page: "a", previous: "h" });
    const onClose = open("a");
    expect(
      await screen.findByText('Set "About" as the homepage?')
    ).toBeTruthy();
    expect(
      screen.getByText('This replaces the current homepage: "Home".')
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Set homepage" }));
    await waitFor(() => expect(setHomePage).toHaveBeenCalledWith("a"));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Homepage updated.")
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("says to publish a draft first, and sets nothing", async () => {
    candidateRead = {
      page: summary("h", "Home"),
      mode: "pages",
      candidate: summary("d", "Draft", "draft"),
    };
    open("d");
    expect(
      await screen.findByText(
        "Only a published page can be the homepage. Publish it first."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set homepage" })).toBeNull();
  });

  it("says the homepage is already the homepage", async () => {
    candidateRead = {
      page: summary("h", "Home"),
      mode: "pages",
      candidate: summary("h", "Home"),
    };
    open("h");
    expect(
      await screen.findByText("This page is already the homepage.")
    ).toBeTruthy();
  });
});
