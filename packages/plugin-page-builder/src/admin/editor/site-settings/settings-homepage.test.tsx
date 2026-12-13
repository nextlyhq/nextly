// @vitest-environment jsdom
/**
 * Site settings' Homepage: the site's published pages to choose from, set
 * at once; read-only where the site's code serves `/`.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let homeRead: unknown;
const setHomePage = vi.fn<(id: string | null) => Promise<unknown>>();
vi.mock("../../home-page-client", () => ({
  useHomePage: () => homeRead,
  useSetHomePage: (onRefused: (error: Error) => void) => (id: string | null) =>
    setHomePage(id).catch((error: Error) => {
      onRefused(error);
      return undefined;
    }),
}));
// Two pages of the search, the second continued from where the first ends,
// as a site with more pages than one answer holds is read.
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  readPluginRoute: async ({ path }: { path: string }) =>
    path.includes("before=")
      ? {
          items: [
            {
              collection: "pages",
              id: "c",
              title: "Contact",
              status: "published",
            },
          ],
          meta: { hasNext: false },
        }
      : {
          items: [
            {
              collection: "pages",
              id: "h",
              title: "Home",
              status: "published",
            },
            {
              collection: "pages",
              id: "a",
              title: "About",
              status: "published",
            },
            { collection: "pages", id: "d", title: "Draft", status: "draft" },
            {
              collection: "posts",
              id: "p",
              title: "A post",
              status: "published",
            },
          ],
          meta: { hasNext: true, nextBefore: "after-a-post" },
        },
}));

// What Radix's select reaches for and jsdom lacks.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const { HomepageSetting } = await import("./settings-homepage");

const home = (id: string, title: string) => ({
  state: "ready",
  mode: "pages",
  pages: "pages",
  page: { collection: "pages", id, title, slug: id, status: "published" },
});

beforeEach(() => {
  homeRead = home("h", "Home");
  setHomePage.mockReset();
  setHomePage.mockResolvedValue({ page: "a", previous: "h" });
});
afterEach(cleanup);

describe("Site settings' Homepage", () => {
  it("offers the published pages alone, from every page of the search, and sets the one chosen", async () => {
    render(<HomepageSetting />);
    expect(screen.getByText("The page visitors see at /.")).toBeTruthy();
    const trigger = screen.getByRole("combobox", { name: "Homepage" });
    await waitFor(() => expect(trigger.textContent).toContain("Home"));
    await userEvent.click(trigger);
    const options = (await screen.findAllByRole("option")).map(
      option => option.textContent
    );
    expect(options).toEqual(["Home", "About", "Contact"]);
    await userEvent.click(screen.getByRole("option", { name: "About" }));
    await waitFor(() => expect(setHomePage).toHaveBeenCalledWith("a"));
  });

  it("says the site's code serves / and offers no choice", () => {
    homeRead = { state: "ready", mode: "code", page: null };
    render(<HomepageSetting />);
    expect(screen.getByText("Served by your site's code")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
