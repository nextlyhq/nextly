/**
 * The Content panel drawn from what the device remembered, before the server
 * answers, is the same one list the real panel draws: Collections then
 * Singles under their headings with their counts, a collection's group under
 * its sub-heading, the remembered icons, and the person's folds from the
 * first paint, so nothing moves when the real panel replaces it.
 *
 * The frame is drawn before the session is known, so it never reads the
 * person's preferences: the folds drawn are the ones the server last answered
 * on this device. A fold is sent, and the device keeps the server's answer to
 * it, never the fold as drawn.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MyPreferences } from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
  type RememberedMenu,
} from "@admin/lib/device-memory/device-memory";

/** The preferences read and the change sent, never answered unless set. */
const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

/** The person each test is signed in as. */
const PERSON = "user-a";

/** Where the device keeps the server's last answer, for that person. */
const ANSWERED_KEY = `nextly:admin:preferences-answered:${PERSON}`;

vi.mock("../index", () => ({
  SidebarMenu: ({ children }: { children: React.ReactNode }) => (
    <ul>{children}</ul>
  ),
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => (
    <li>{children}</li>
  ),
  SidebarMenuButton: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

import { RememberedContentBody } from "../RememberedMenu";

const MENU: RememberedMenu = {
  rail: [],
  parts: { collections: true, singles: true },
  // Kept in the panel's order: the groups first, then the ungrouped.
  collections: [
    {
      slug: "products",
      label: "Products",
      icon: "Archive",
      group: { slug: "shop", label: "Online shop" },
    },
    { slug: "posts", label: "Posts" },
  ],
  singles: [{ slug: "homepage", label: "Homepage" }],
};

/** Drawn as a fresh tab draws it: a new query cache, nothing answered yet. */
function draw(menu: RememberedMenu = MENU, pathname = "/admin") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RememberedContentBody menu={menu} pathname={pathname} />
    </QueryClientProvider>
  );
}

/** The headings, sub-headings and links drawn, in order. */
function outline(): string[] {
  const nav = screen.getByRole("navigation", { name: "Content" });
  return Array.from(nav.querySelectorAll<HTMLElement>("button, a")).flatMap(
    element => (element.closest("[hidden]") ? [] : [element.textContent ?? ""])
  );
}

beforeEach(() => {
  localStorage.clear();
  resetDeviceMemoryForTests();
  // Confirmed as signed in, as the page is once the startup request answers.
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
  api.get.mockReset();
  api.patch.mockReset();
  api.get.mockReturnValue(new Promise(() => {}));
  api.patch.mockReturnValue(new Promise(() => {}));
});

describe("RememberedContentBody", () => {
  it("draws both headings with their counts, and the group under Collections", () => {
    draw();

    expect(outline()).toEqual([
      "Collections 2",
      "Online shop",
      "Products",
      "Posts",
      "Singles 1",
      "Homepage",
    ]);
    expect(
      screen.queryByRole("navigation", { name: "Content type" })
    ).not.toBeInTheDocument();
    const iconOf = (name: string) =>
      screen.getByRole("link", { name }).querySelector("svg");
    expect(iconOf("Posts")).toHaveClass("lucide-list");
    expect(iconOf("Products")).toHaveClass("lucide-archive");
    expect(iconOf("Homepage")).toHaveClass("lucide-panels-top-left");
  });

  // Fails against a frame that draws its folds from the defaults, or from
  // anything but the server's answer the device kept: the fold is drawn on
  // the second, fresh tab only because the server answered it.
  it("draws the headings the person folded, folded", async () => {
    // The server keeps the fold and answers with the person's preferences.
    const answer: MyPreferences = {
      contentFolds: ["group:shop"],
      contentLastList: null,
      editorPanel: "open",
      mediaView: "grid",
    };
    api.patch.mockResolvedValue({ item: answer });
    const user = userEvent.setup();
    const first = draw();
    await user.click(
      within(screen.getByRole("navigation", { name: "Content" })).getByRole(
        "button",
        { name: "Online shop" }
      )
    );
    // Waited for: the fold is sent once what sends changes has loaded, which
    // it does with the first change, however long its imports take.
    await waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        ["/me/preferences", { contentFolds: { "group:shop": true } }],
      ])
    );
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(ANSWERED_KEY) ?? "null")).toEqual(
        answer
      )
    );
    first.unmount();

    resetDeviceMemoryForTests();
    draw();
    expect(screen.getByRole("button", { name: "Online shop" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(outline()).toEqual([
      "Collections 2",
      "Online shop",
      "Posts",
      "Singles 1",
      "Homepage",
    ]);
  });

  // Fails against a frame whose folds send the preferences read: it is drawn
  // before the session is known, and a read sent then could send a signed-out
  // person elsewhere.
  it("sends no preferences read", async () => {
    localStorage.setItem(
      ANSWERED_KEY,
      JSON.stringify({
        contentFolds: ["group:shop"],
        contentLastList: null,
        editorPanel: "open",
      })
    );
    draw();
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });

    expect(api.get).not.toHaveBeenCalled();
    // Control: the frame drew its folds, from the device's copy.
    expect(screen.getByRole("button", { name: "Online shop" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });

  it.each([
    ["a document's editor", "/admin/collections/posts/e1", 1],
    // Before the site's plugins are known, so the view itself isn't yet.
    [
      "a document's view of a plugin's",
      "/admin/collections/pages/e1/builder",
      1,
    ],
    ["a list", "/admin/collections/posts", 0],
  ])("holds Recent's room for %s, on a first visit", (_, pathname, rows) => {
    draw(MENU, pathname);

    expect(screen.queryAllByTestId("panel-ghost-row")).toHaveLength(rows);
  });

  it("draws no heading for a kind the panel did not show", () => {
    draw({ ...MENU, parts: { collections: false, singles: true } });

    expect(outline()).toEqual(["Singles 1", "Homepage"]);
  });
});
