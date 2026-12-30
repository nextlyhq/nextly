/**
 * The Content panel draws the person's preferences, read from the server
 * (`GET /me/preferences`), from its first drawn headings: it keeps its neutral
 * rows while that read is on its way, so a heading the person folded is never
 * drawn open first, and draws its headings once the read has answered or
 * failed. A link in the panel that opens a list keeps that list as the
 * person's last one (`PATCH /me/preferences`), without holding the link back,
 * and only when it is not already the one kept.
 *
 * The menu, the lists and the review scope are stood in, answered at once, so
 * the preferences read is the only answer the panel can be waiting for.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MY_PREFERENCES_PATH,
  type MyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  rememberLayout,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

/**
 * The preferences read and the change sent, as the server answers them, and
 * the record of an open a click in Recent sends.
 */
const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

/** The reader's collections and Singles, and the menu's headings over them. */
const lists = vi.hoisted(() => ({
  collections: [] as ApiCollection[],
  singles: [] as ApiSingle[],
  groups: [] as ContentMenuGroup[],
}));

vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<object>()),
  useContentMenuGroups: () => ({
    data: lists.groups,
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useSidebarCollectionList: () => ({
    items: lists.collections,
    data: { items: lists.collections },
    isLoading: false,
    isComplete: true,
    error: null,
    isPinned: () => false,
    togglePin: () => {},
  }),
  useSidebarSingleList: () => ({
    items: lists.singles,
    isLoading: false,
    isComplete: true,
    error: null,
    isPinned: () => false,
    togglePin: () => {},
  }),
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  useWaitingScope: () => ({
    data: { reviews: false, stages: 0 },
    isPending: false,
  }),
  // Nothing can wait for the reader here, so the Views ask for no count.
  useWaitingCount: () => ({ count: null, atLeast: false }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >("@admin/hooks/useCurrentUserPermissions");
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      hasPermission: () => true,
      canAccessCollection: () => true,
      capabilities: { canViewReleases: false },
    }),
  };
});
// What the admin's "open this document" rule reads for each Single's link:
// with no plugin's views published, every Single opens as its form.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEveryNavCollection: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEverySingle: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en" }),
}));
vi.mock("@admin/components/ui/link", () => ({
  Link: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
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
  SidebarMenuAction: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}));

import { ContentPanel } from "../ContentPanel";

const STAMP = "2026-01-01T00:00:00.000Z";

function collection(name: string, label: string): ApiCollection {
  return {
    id: name,
    name,
    label,
    tableName: name,
    schemaDefinition: { fields: [] },
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function single(slug: string, label: string): ApiSingle {
  return {
    id: slug,
    slug,
    label,
    tableName: slug,
    fields: [],
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function preferences(change: Partial<MyPreferences> = {}): MyPreferences {
  return {
    contentFolds: [],
    contentLastList: null,
    editorPanel: "open",
    mediaView: "grid",
    ...change,
  };
}

/** A promise settled from outside, for a read still on its way. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * The preferences read answers with what `answer` gives, made when the read
 * is sent, so a refusal is never left unhandled before then.
 */
function preferencesRead(answer: () => Promise<unknown>): void {
  api.get.mockImplementation(path =>
    path === MY_PREFERENCES_PATH
      ? answer()
      : Promise.reject(new Error(`unexpected ${path}`))
  );
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ContentPanel hasCollections hasSingles isActive={() => false} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The panel's navigation, where its headings and links are. */
function contentNav() {
  return screen.getByRole("navigation", { name: "Content" });
}

/** A heading's button, found by its label (its name also holds its count). */
function heading(label: string) {
  return within(contentNav()).getByRole("button", {
    name: new RegExp(`^${label}, \\d+$`),
  });
}

function ghostRows() {
  return within(contentNav()).queryAllByTestId("panel-ghost-row");
}

/** The panel's headings and links, in document order, as drawn. */
function outline(): string[] {
  return Array.from(
    contentNav().querySelectorAll<HTMLElement>("button, a")
  ).flatMap(element =>
    element.closest("[hidden]") ? [] : [element.textContent ?? ""]
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDeviceMemoryForTests();
  api.get.mockReset();
  api.patch.mockReset();
  api.post.mockReset();
  api.post.mockResolvedValue({ message: "Recorded.", recorded: true });
  // A change is drawn before its answer: the answer never comes here, so a
  // second click can only be judged against the change itself.
  api.patch.mockReturnValue(new Promise(() => {}));
  lists.collections = [
    collection("authors", "Authors"),
    collection("posts", "Posts"),
  ];
  lists.singles = [single("footer", "Footer"), single("homepage", "Homepage")];
  lists.groups = [
    {
      kind: "collections",
      items: [
        { kind: "collection", slug: "authors" },
        { kind: "collection", slug: "posts" },
      ],
    },
    {
      kind: "singles",
      items: [
        { kind: "single", slug: "footer" },
        { kind: "single", slug: "homepage" },
      ],
    },
  ];
});

afterEach(cleanup);

describe("the Content panel, waiting for the person's preferences", () => {
  // Fails against `arranging` that leaves the preferences read out: the
  // headings would be drawn while it is on its way.
  it("keeps its neutral rows while the read is on its way, and draws the headings once it answers", async () => {
    const read = deferred<MyPreferences>();
    preferencesRead(() => read.promise);
    renderPanel();

    expect(ghostRows().length).toBeGreaterThan(0);
    expect(outline()).toEqual([]);

    await act(async () => read.resolve(preferences()));

    await waitFor(() => expect(heading("Collections")).toBeInTheDocument());
    expect(ghostRows()).toHaveLength(0);
  });

  // Fails against `arranging` held until the preferences are known
  // (`data === undefined`, or `!isSuccess`): a failed read would leave the
  // panel in neutral rows for good.
  it("draws its headings when the read fails", async () => {
    preferencesRead(() => Promise.reject(new Error("offline")));
    renderPanel();

    await waitFor(() => expect(heading("Collections")).toBeInTheDocument());
    expect(ghostRows()).toHaveLength(0);
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "true");
  });

  // Fails against a panel that draws its headings before the read answers:
  // Singles would be drawn open and then folded. Fails too against folds
  // read from the device alone: Singles would stay open.
  it("draws a heading the person folded folded the first time it is drawn", async () => {
    const read = deferred<MyPreferences>();
    preferencesRead(() => read.promise);
    renderPanel();

    expect(
      within(contentNav()).queryByRole("button", { name: /^Singles/ })
    ).toBeNull();

    await act(async () =>
      read.resolve(preferences({ contentFolds: ["singles"] }))
    );

    await waitFor(() => expect(heading("Singles")).toBeInTheDocument());
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "false");
    // The control: only the folded heading is drawn folded.
    expect(heading("Collections")).toHaveAttribute("aria-expanded", "true");
    expect(outline()).toEqual([
      "Collections 2",
      "Authors",
      "Posts",
      "Singles 2",
    ]);
  });
});

describe("the Content panel's Recent, before its answers", () => {
  /** The places Recent takes, over the menu they would otherwise move. */
  const places = () =>
    screen
      .queryByRole("navigation", { name: "Recent", hidden: true })
      ?.querySelectorAll("li").length ?? 0;

  // Fails against a Recent drawn only once the panel's answers are in: its
  // rows would then push the menu down.
  it("holds the rows this device last drew, and no more once they are known", async () => {
    rememberLayout("recent-rows", 1);
    const read = deferred<MyPreferences>();
    api.get.mockImplementation(path => {
      if (path === MY_PREFERENCES_PATH) return read.promise;
      return Promise.resolve({
        items: ["Homepage", "Footer"].map(title => ({
          targetType: "single",
          targetSlug: title.toLowerCase(),
          entryId: "",
          title,
          openedAt: STAMP,
        })),
      });
    });
    renderPanel();
    expect(places()).toBe(1);

    await act(async () => read.resolve(preferences()));
    await waitFor(() => expect(heading("Collections")).toBeInTheDocument());
    expect(places()).toBe(1);
    // The one row held, then Show all, which ends Recent whatever it lists.
    expect(
      within(screen.getByRole("navigation", { name: "Recent" }))
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Homepage", "Show all"]);
  });

  it("holds nothing on a device that has drawn none", () => {
    preferencesRead(() => new Promise(() => {}));
    renderPanel();
    expect(places()).toBe(0);
  });
});

describe("the Content panel keeping the person's last list", () => {
  /**
   * Click `name`'s link in the panel, recording whether anything before the
   * document prevented the click's default action; the document then prevents
   * it itself, so jsdom does not try to navigate.
   */
  /**
   * Let what a click hands on run: the link is read once what sends changes
   * has loaded, after the click.
   */
  async function afterClicks(): Promise<void> {
    await act(async () => {
      await import("@admin/hooks/queries/my-preferences-sending");
      await new Promise(done => setTimeout(done, 0));
    });
  }

  function clickLink(name: string, prevented: boolean[]): void {
    const record = (event: Event) => {
      prevented.push(event.defaultPrevented);
      event.preventDefault();
    };
    document.addEventListener("click", record);
    try {
      fireEvent.click(within(contentNav()).getByRole("link", { name }));
    } finally {
      document.removeEventListener("click", record);
    }
  }

  // Fails against a handler that sends every click (two PATCHes), compares
  // against the preferences of the render before the click (the second
  // click comes before any re-render, so it would send again), or prevents
  // the link's navigation.
  it("sends a collection's list once, and never holds the link back", async () => {
    preferencesRead(() => Promise.resolve(preferences()));
    renderPanel();
    await waitFor(() => expect(heading("Collections")).toBeInTheDocument());

    const prevented: boolean[] = [];
    clickLink("Posts", prevented);
    clickLink("Posts", prevented);
    await afterClicks();

    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
      contentLastList: "collection:posts",
    });
    expect(prevented).toEqual([false, false]);
  });

  // Fails against a handler that ignores the list the server already keeps.
  // The Single in the same render is the control that the handler is caught
  // at all.
  it("sends nothing for the list already kept, and sends another", async () => {
    preferencesRead(() =>
      Promise.resolve(preferences({ contentLastList: "collection:posts" }))
    );
    renderPanel();
    await waitFor(() => expect(heading("Collections")).toBeInTheDocument());

    const prevented: boolean[] = [];
    clickLink("Posts", prevented);
    await afterClicks();
    expect(api.patch).not.toHaveBeenCalled();

    clickLink("Homepage", prevented);
    await afterClicks();
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
      contentLastList: "single:homepage",
    });
    expect(prevented).toEqual([false, false]);
  });

  // Fails against Recent drawn inside the Content nav, whose click capture
  // would keep the Single opened from Recent as the list Content opens next.
  // The same Single clicked under its heading is the control that the
  // capture is caught at all.
  it("keeps no last list for an item opened from Recent", async () => {
    api.get.mockImplementation(path => {
      if (path === MY_PREFERENCES_PATH) {
        return Promise.resolve(preferences());
      }
      if (path.startsWith("/me/recent")) {
        return Promise.resolve({
          items: [
            {
              targetType: "single",
              targetSlug: "homepage",
              entryId: "",
              title: "Homepage",
              openedAt: STAMP,
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    renderPanel();
    const recent = await screen.findByRole("navigation", { name: "Recent" });

    const record = (event: Event) => event.preventDefault();
    document.addEventListener("click", record);
    try {
      fireEvent.click(within(recent).getByRole("link", { name: "Homepage" }));
    } finally {
      document.removeEventListener("click", record);
    }
    await afterClicks();
    expect(api.patch).not.toHaveBeenCalled();
    // The open is recorded instead, as the person's recent item.
    expect(api.post).toHaveBeenCalledWith("/me/recent", {
      targetType: "single",
      targetSlug: "homepage",
    });

    clickLink("Homepage", []);
    await afterClicks();
    expect(api.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
      contentLastList: "single:homepage",
    });
  });
});
