/**
 * The Content panel is one list: collections under a Collections heading,
 * then Singles under a Singles heading, each with its count, under one box
 * that opens the command palette. These pin what a person relies on: the
 * panel's order top to bottom, the counts, the Content menu group
 * sub-headings, a box that never filters the list, folds kept for the person
 * on the server, the icons, and that a kind the reader may not read has no
 * heading.
 *
 * The lists are the real ones, fed from mocked data through the real filter
 * and sort, so a list that stopped drawing what its heading counts, or the
 * group order the panel draws, fails here.
 *
 * The person's preferences are read from the server (`GET /me/preferences`),
 * stood in here and answering the defaults unless a test says otherwise. The
 * panel keeps its neutral rows until that read answers, so each render waits
 * for the headings. A fold is sent (`PATCH /me/preferences`) and drawn at
 * once; its answer never comes here unless a test stands in a server, so
 * what is drawn is the change itself. A change is sent once the one before it
 * is answered, so a test that sends several answers them.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyPreferencesChange,
  MY_PREFERENCES_PATH,
  type MyPreferences,
  type MyPreferencesChange,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  forgetPerson,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import {
  drawnText,
  nameHoldsDrawnText,
} from "@admin/__tests__/helpers/label-in-name";
import type { ContentMenuGroup } from "@admin/services/collectionApi";
import { CONTENT_VIEW_COUNTS_PATH } from "@admin/services/contentViewsApi";
import type { AdminBranding } from "@admin/types/branding";

type FixtureCollection = {
  id: string;
  name: string;
  label: string;
  admin?: {
    group?: string;
    sidebarGroup?: string;
    icon?: string;
    order?: number;
  };
  workflow?: { slug: string; label: string } | null;
  /** Marked as the server marks a collection removed from code. */
  removedFromCode?: true;
};
type FixtureSingle = {
  id: string;
  slug: string;
  label: string;
  admin?: { icon?: string; group?: string };
};

const lists = vi.hoisted(() => ({
  collections: [] as FixtureCollection[],
  singles: [] as FixtureSingle[],
  singlesComplete: true,
  collectionsComplete: true,
  branding: {} as AdminBranding,
  /** The headings the server answers; null derives them from the lists. */
  groups: null as ContentMenuGroup[] | null,
  /** The slugs the reader has pinned. */
  pinned: [] as string[],
}));

/** The preferences read and the change sent, as the server answers them. */
const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

function preferences(change: Partial<MyPreferences> = {}): MyPreferences {
  return {
    contentFolds: [],
    contentLastList: null,
    editorPanel: "open",
    mediaView: "grid",
    ...change,
  };
}

/**
 * The preferences read answers with what `answer` gives, made when the read
 * is sent, so a refusal is never left unhandled before then.
 */
function preferencesRead(answer: () => Promise<unknown>): void {
  api.get.mockImplementation(path =>
    path === MY_PREFERENCES_PATH
      ? answer()
      : path === CONTENT_VIEW_COUNTS_PATH
        ? views.counts()
        : Promise.reject(new Error(`unexpected ${path}`))
  );
}

/**
 * The Views' numbers as the server answers them, made when the read is sent:
 * none of either unless a test says otherwise.
 */
const views = vi.hoisted(() => ({
  counts: (): Promise<unknown> =>
    Promise.resolve({
      drafts: { count: 0, atLeast: false },
      scheduled: { count: 0, atLeast: false },
    }),
}));

/** How many times the Views' numbers were asked for. */
function countsReads(): number {
  return api.get.mock.calls.filter(
    ([path]) => path === CONTENT_VIEW_COUNTS_PATH
  ).length;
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

/** A change's answer: the preferences the server holds after it. */
type ChangeAnswer = (path: string, change: unknown) => Promise<unknown>;

/**
 * A server holding the person's preferences from `start`, standing in for the
 * change: each change sent is applied to them, and answered with them all.
 * Returns the answer, for a test that holds one back.
 */
function serverKeeping(start: MyPreferences): ChangeAnswer {
  let held = start;
  const answer: ChangeAnswer = async (path, change) => {
    if (path !== MY_PREFERENCES_PATH) throw new Error(`unexpected ${path}`);
    held = applyPreferencesChange(held, change as MyPreferencesChange);
    return { item: held };
  };
  api.patch.mockImplementation(answer);
  return answer;
}

/** Let every settled promise's handlers and the render's effects run. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(done => setTimeout(done, 0));
  });
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** The page's query client; a reload replaces it. */
let client: QueryClient;

/**
 * The headings a server arranging these fixtures answers, for the cases that
 * do not set them: each `admin.group` where its first type falls, in the
 * fixtures' order, then the ungrouped collections, then the ungrouped Singles.
 * The arrangement itself is the server's and is tested there.
 */
function derivedGroups(): ContentMenuGroup[] {
  const groups = new Map<string, ContentMenuGroup & { kind: "group" }>();
  const collections: ContentMenuGroup = { kind: "collections", items: [] };
  const singles: ContentMenuGroup = { kind: "singles", items: [] };
  const place = (
    kind: "collection" | "single",
    slug: string,
    group: string | undefined
  ) => {
    const name = group?.trim();
    if (!name) {
      (kind === "collection" ? collections : singles).items.push({
        kind,
        slug,
      });
      return;
    }
    const key = name.toLowerCase();
    const heading = groups.get(key) ?? {
      kind: "group" as const,
      key,
      name,
      items: [],
    };
    heading.items.push({ kind, slug });
    groups.set(key, heading);
  };
  // By label, as a server arranging fixtures that set no order and are not
  // declared in code lists them.
  const byLabel = <T extends { label: string }>(items: readonly T[]) =>
    [...items].sort((a, b) => a.label.localeCompare(b.label));
  for (const c of byLabel(lists.collections))
    place("collection", c.name, c.admin?.group);
  for (const s of byLabel(lists.singles))
    place("single", s.slug, s.admin?.group);
  return [...groups.values(), collections, singles].filter(
    g => g.items.length > 0
  );
}

vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<object>()),
  useContentMenuGroups: () => ({
    data: lists.groups ?? derivedGroups(),
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@admin/hooks/useSidebarContentLists", async () => {
  const landing = await import("@admin/lib/sidebar-landing");
  const { buildCapabilities } = await vi.importActual<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >("@admin/hooks/useCurrentUserPermissions");
  // Every kind readable: which kinds show is the panel's `has*` props.
  const capabilities = buildCapabilities([], true, {
    isSuperAdmin: true,
    validUntil: null,
    entities: {},
  });
  return {
    useSidebarCollectionList: () => {
      const items = landing.getSidebarCollectionsForLanding(
        lists.collections as never,
        {
          groups: lists.groups ?? derivedGroups(),
          capabilities,
          pinnedCollections: new Set(),
        }
      );
      return {
        items,
        data: { items },
        isLoading: false,
        isComplete: lists.collectionsComplete,
        error: null,
        isPinned: (slug: string) => lists.pinned.includes(slug),
        togglePin: () => {},
      };
    },
    useSidebarSingleList: () => ({
      items: landing.getSidebarSinglesForLanding(lists.singles as never, {
        groups: lists.groups ?? derivedGroups(),
        capabilities,
        pinnedSingles: new Set(),
      }),
      isLoading: false,
      isComplete: lists.singlesComplete,
      isPinned: (slug: string) => lists.pinned.includes(slug),
      togglePin: () => {},
    }),
  };
});
const scope = vi.hoisted(() => ({
  reviews: false,
  pending: false,
  /** How many parts wait for the reader, as the waiting list counts them. */
  waiting: 0,
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  // A pending scope answers nothing yet, as a read on its way does.
  useWaitingScope: () =>
    scope.pending
      ? { data: undefined, isPending: true }
      : { data: { reviews: scope.reviews, stages: 0 }, isPending: false },
  useWaitingCount: ({ enabled }: { enabled: boolean }) =>
    enabled
      ? { count: scope.waiting, atLeast: false }
      : { count: null, atLeast: false },
}));
/** Whether the reader may read releases, by the admin's one releases capability. */
const releases = vi.hoisted(() => ({ readable: true }));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => lists.branding,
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
      capabilities: { canViewReleases: releases.readable },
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

import {
  isPaletteOpen,
  setPaletteOpen,
} from "@admin/components/shared/command-palette/palette-store";

import { useDashboardPins } from "@admin/hooks/queries/useDashboardPins";
import { useRecentItems } from "@admin/hooks/queries/useRecentItems";

import { ContentPanel } from "../ContentPanel";

/** The panel as the sidebar draws it. */
function Panel(
  props: Partial<React.ComponentProps<typeof ContentPanel>>
): React.JSX.Element {
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ContentPanel
          hasCollections
          hasSingles
          isActive={() => false}
          {...props}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/**
 * The panel, once its headings are drawn: it keeps its neutral rows until the
 * preferences read has answered (or failed).
 */
async function renderPanel(
  props: Partial<React.ComponentProps<typeof ContentPanel>> = {}
) {
  const view = render(<Panel {...props} />);
  await waitFor(() => expect(ghostRows()).toHaveLength(0));
  return view;
}

/**
 * Settle the page client's preferences read before the panel draws, as the
 * startup request has it, so the read is not what the panel waits for.
 */
async function preferencesKnown(): Promise<void> {
  const { result, unmount } = renderHook(() => useMyPreferences(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  unmount();
}

/**
 * Settle the person's recent items read before the panel draws, so it is not
 * what the panel waits for either: answered with none, as for a person who
 * has opened nothing yet, so Recent is hidden. The other reads are answered
 * as before.
 */
async function recentKnown(): Promise<void> {
  const others = api.get.getMockImplementation();
  api.get.mockImplementation(path =>
    path.startsWith("/me/recent")
      ? Promise.resolve({ items: [] })
      : (others?.(path) ?? Promise.reject(new Error(`unexpected ${path}`)))
  );
  const { result, unmount } = renderHook(() => useRecentItems(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  unmount();
}

/** The panel's navigation, where its headings and links are. */
function contentNav() {
  return screen.getByRole("navigation", { name: "Content" });
}

/** The panel's Views, under the box. */
function viewsNav() {
  return screen.getByRole("navigation", { name: "Views" });
}

/** The Views' links, each by its name and where it leads, in order. */
function viewLinks(): Array<[string, string | null]> {
  return within(viewsNav())
    .queryAllByRole("link")
    .map(link => [
      link.getAttribute("aria-label") ?? link.textContent ?? "",
      link.getAttribute("href"),
    ]);
}

/** The person's recent items answered with `items` when the panel asks. */
function recentAnswered(items: unknown[]): void {
  const others = api.get.getMockImplementation();
  api.get.mockImplementation(path =>
    path.startsWith("/me/recent")
      ? Promise.resolve({ items })
      : (others?.(path) ?? Promise.reject(new Error(`unexpected ${path}`)))
  );
}

/** The neutral rows the panel draws where its headings will be. */
function ghostRows() {
  return within(contentNav()).queryAllByTestId("panel-ghost-row");
}

/** A heading's button, found by its label (its name also holds its count). */
function heading(label: string) {
  return within(contentNav()).getByRole("button", {
    name: new RegExp(`^${label}, \\d+$`),
  });
}

/** The panel's headings, sub-headings and links, in document order. */
function outline(): string[] {
  return Array.from(
    contentNav().querySelectorAll<HTMLElement>("button, a")
  ).flatMap(element =>
    element.closest("[hidden]") ? [] : [element.textContent ?? ""]
  );
}

/** The person each test is signed in as. */
const PERSON = "user-a";

/**
 * A fresh page, confirmed as signed in as the person, as a page is once the
 * startup request answers: the device keeps their preferences under their id.
 */
function newPage(): void {
  resetDeviceMemoryForTests();
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  newPage();
  lists.collections = [
    { id: "c1", name: "posts", label: "Posts" },
    { id: "c2", name: "authors", label: "Authors" },
  ];
  lists.singles = [
    { id: "s1", slug: "homepage", label: "Homepage" },
    { id: "s2", slug: "footer", label: "Footer" },
  ];
  lists.singlesComplete = true;
  lists.groups = null;
  lists.pinned = [];
  lists.collectionsComplete = true;
  lists.branding = {};
  scope.reviews = false;
  scope.pending = false;
  scope.waiting = 0;
  releases.readable = true;
  views.counts = () =>
    Promise.resolve({
      drafts: { count: 0, atLeast: false },
      scheduled: { count: 0, atLeast: false },
    });
  client = newClient();
  api.get.mockReset();
  api.patch.mockReset();
  preferencesRead(() => Promise.resolve(preferences()));
  // A change is drawn before its answer: the answer never comes here unless
  // a test stands in a server, so a press is judged against the change
  // itself. A test sending several changes answers them.
  api.patch.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  cleanup();
  // The box opens the palette, held outside React: closed for the next test.
  setPaletteOpen(false);
});

describe("ContentPanel — Waiting for my review", () => {
  it("offers Waiting for my review among the Views where anything can wait for the reader, opening the waiting view", async () => {
    scope.reviews = true;
    await renderPanel();

    expect(
      within(viewsNav()).getByRole("link", { name: "Waiting for my review" })
    ).toHaveAttribute("href", "/admin/content/waiting");
    // Moved into the Views: the Content navigation leads with its headings.
    expect(outline()[0]).toBe("Collections 2");
  });

  it("holds the Views and the headings back while the review scope is on its way, then draws them in one go", async () => {
    // The headings first and the row a moment later moved every heading down
    // by the row's height: the panel keeps its neutral rows until both are known.
    // The preferences, the recent items and the pins are known before the
    // panel draws, so its neutral rows here wait on the review scope alone.
    await preferencesKnown();
    await recentKnown();
    await pinsKnown();
    scope.reviews = true;
    scope.pending = true;
    const { rerender } = render(<Panel />);

    expect(outline()).toEqual([]);
    expect(ghostRows().length).toBeGreaterThan(0);
    expect(screen.queryByRole("navigation", { name: "Views" })).toBeNull();

    scope.pending = false;
    rerender(<Panel />);

    expect(
      within(viewsNav()).getByRole("link", { name: "Waiting for my review" })
    ).toBeInTheDocument();
    expect(heading("Collections")).toBeInTheDocument();
    expect(
      within(contentNav()).queryAllByTestId("panel-ghost-row")
    ).toHaveLength(0);
  });

  it("draws no Waiting for my review where nothing can wait for the reader", async () => {
    scope.reviews = false;
    await renderPanel();

    expect(
      within(viewsNav()).queryByRole("link", {
        name: /^Waiting for my review/,
      })
    ).not.toBeInTheDocument();
  });
});

describe("ContentPanel — Views", () => {
  it("lists Recently edited, Drafts, Scheduled and Waiting for my review, each opening its View", async () => {
    scope.reviews = true;
    await renderPanel();

    expect(viewLinks()).toEqual([
      ["Recently edited", "/admin/content/recent"],
      ["Drafts", "/admin/content/drafts"],
      ["Scheduled", "/admin/content/scheduled"],
      ["Waiting for my review", "/admin/content/waiting"],
    ]);
  });

  it("offers Scheduled only to a reader of releases, and only where the server lists it", async () => {
    releases.readable = false;
    await renderPanel();
    expect(viewLinks().map(([name]) => name)).toEqual([
      "Recently edited",
      "Drafts",
    ]);
    cleanup();

    // A reader the server shows no releases to: its numbers leave Scheduled out.
    releases.readable = true;
    client = newClient();
    views.counts = () =>
      Promise.resolve({
        drafts: { count: 0, atLeast: false },
        scheduled: null,
      });
    await renderPanel();
    await waitFor(() =>
      expect(viewLinks().map(([name]) => name)).toEqual([
        "Recently edited",
        "Drafts",
      ])
    );
  });

  it("shows a View's number only above none, as N+ where the server counted only so far", async () => {
    scope.reviews = true;
    scope.waiting = 4;
    views.counts = () =>
      Promise.resolve({
        drafts: { count: 99, atLeast: true },
        scheduled: { count: 0, atLeast: false },
      });
    await renderPanel();

    await waitFor(() =>
      expect(
        within(viewsNav()).getByRole("link", { name: "Drafts, 99+" })
      ).toBeInTheDocument()
    );
    // Its name holds the words it draws, its number apart from its label.
    const drafts = within(viewsNav()).getByRole("link", {
      name: "Drafts, 99+",
    });
    expect(nameHoldsDrawnText("Drafts, 99+", drawnText(drafts))).toBe(true);
    // None scheduled: the row draws no number at all, rather than a 0.
    expect(
      within(viewsNav()).getByRole("link", { name: "Scheduled" })
    ).toHaveTextContent(/^Scheduled$/);
    expect(
      within(viewsNav()).getByRole("link", { name: "Waiting for my review, 4" })
    ).toBeInTheDocument();
    // Recently edited has no number.
    expect(
      within(viewsNav()).getByRole("link", { name: "Recently edited" })
    ).toHaveTextContent(/^Recently edited$/);
  });

  it("draws the whole panel while the Views' numbers are on their way", async () => {
    // A read that never answers: nothing else waits for it.
    views.counts = () => new Promise(() => {});
    await renderPanel();

    expect(heading("Collections")).toBeInTheDocument();
    expect(viewLinks().map(([name]) => name)).toEqual([
      "Recently edited",
      "Drafts",
      "Scheduled",
    ]);
    expect(viewsNav()).toHaveAttribute("aria-busy", "true");
  });

  it("draws the rest of the panel when the Views' numbers fail, asks a bounded number of times, and asks again on Try again", async () => {
    views.counts = () => Promise.reject(new Error("offline"));
    const { rerender, unmount } = await renderPanel();

    // The rows and the headings are drawn; only the numbers are missing.
    expect(heading("Collections")).toBeInTheDocument();
    expect(heading("Singles")).toBeInTheDocument();
    expect(viewLinks().map(([name]) => name)).toEqual([
      "Recently edited",
      "Drafts",
      "Scheduled",
    ]);
    await waitFor(
      () =>
        expect(
          within(viewsNav()).getByText("Numbers didn't load.")
        ).toBeInTheDocument(),
      { timeout: 4000 }
    );
    const failedAfter = countsReads();
    // The read and one more try at most.
    expect(failedAfter).toBeLessThanOrEqual(2);

    // Drawn again, and mounted again (a move between pages): the failed read
    // is not asked again by every row that observes it.
    rerender(<Panel />);
    unmount();
    render(<Panel />);
    await waitFor(() => expect(ghostRows()).toHaveLength(0));
    render(<Panel />);
    await settle();
    expect(countsReads()).toBe(failedAfter);

    // Try again asks once more.
    views.counts = () =>
      Promise.resolve({
        drafts: { count: 2, atLeast: false },
        scheduled: { count: 0, atLeast: false },
      });
    await userEvent.click(
      within(
        screen.getAllByRole("navigation", { name: "Views" })[0]!
      ).getByRole("button", { name: "Try again" })
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("link", { name: "Drafts, 2" }).length
      ).toBeGreaterThan(0)
    );
    expect(countsReads()).toBe(failedAfter + 1);
  });

  it("keeps a View opened from the panel as the person's last list", async () => {
    await renderPanel();

    fireEvent.click(within(viewsNav()).getByRole("link", { name: "Drafts" }));

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(
        MY_PREFERENCES_PATH,
        expect.objectContaining({ contentLastList: "view:drafts" })
      )
    );
  });

  it("folds the Views by their heading, as the headings fold", async () => {
    await renderPanel();
    const fold = within(viewsNav()).getByRole("button", { name: "Views" });
    expect(fold).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(fold);

    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(
      within(viewsNav()).queryByRole("link", { name: "Drafts" })
    ).not.toBeInTheDocument();
  });
});

describe("ContentPanel", () => {
  it("lists Collections, then Singles, each heading with its count, and no segmented control", async () => {
    await renderPanel();

    expect(outline()).toEqual([
      "Collections 2",
      "Authors",
      "Posts",
      "Singles 2",
      "Footer Single",
      "Homepage Single",
    ]);
    expect(heading("Collections")).toHaveAttribute("aria-expanded", "true");
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "true");
    // The links are the panel's navigation; no switch picks a kind.
    expect(
      within(contentNav()).getByRole("link", { name: "Homepage" })
    ).toHaveAttribute("href", "/admin/singles/homepage");
    expect(
      screen.queryByRole("navigation", { name: "Content type" })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("draws the server's headings in its order, each group's collections and Singles together", async () => {
    lists.collections = [
      { id: "1", name: "posts", label: "Posts" },
      { id: "2", name: "pages", label: "Pages" },
      { id: "3", name: "media-kit", label: "Media kit" },
    ];
    lists.singles = [
      { id: "s1", slug: "homepage", label: "Homepage" },
      { id: "s2", slug: "footer", label: "Footer" },
    ];
    lists.groups = [
      {
        kind: "group",
        key: "site",
        name: "Site",
        items: [
          { kind: "collection", slug: "pages" },
          { kind: "single", slug: "homepage" },
        ],
      },
      {
        kind: "group",
        key: "blog",
        name: "Blog",
        items: [{ kind: "collection", slug: "posts" }],
      },
      {
        kind: "collections",
        items: [{ kind: "collection", slug: "media-kit" }],
      },
      { kind: "singles", items: [{ kind: "single", slug: "footer" }] },
    ];
    await renderPanel();

    // A Single says so in words beside its name, among the collections.
    expect(outline()).toEqual([
      "Site 2",
      "Pages",
      "Homepage Single",
      "Blog 1",
      "Posts",
      "Collections 1",
      "Media kit",
      "Singles 1",
      "Footer Single",
    ]);
    // A Single opens its editor directly, named as before and described by
    // its mark, so a screen reader hears it is a Single.
    const homepage = within(contentNav()).getByRole("link", {
      name: "Homepage",
    });
    expect(homepage).toHaveAttribute("href", "/admin/singles/homepage");
    expect(homepage).toHaveAccessibleDescription("Single");
  });

  it("draws a plugin's group folded, named as the rail names the plugin, with its count", async () => {
    lists.branding = {
      plugins: [
        {
          name: "@acme/shop",
          placement: "collections",
          appearance: { label: "Shop" },
        },
      ],
    } as unknown as AdminBranding;
    lists.collections = [
      { id: "1", name: "posts", label: "Posts" },
      { id: "2", name: "products", label: "Products" },
      { id: "3", name: "orders", label: "Orders" },
    ];
    lists.singles = [];
    lists.groups = [
      { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
      {
        kind: "plugin",
        plugin: "@acme/shop",
        items: [
          { kind: "collection", slug: "products" },
          { kind: "collection", slug: "orders" },
        ],
      },
    ];
    const user = userEvent.setup();
    await renderPanel();

    expect(heading("Shop")).toHaveAttribute("aria-expanded", "false");
    expect(outline()).toEqual(["Collections 1", "Posts", "Shop 2"]);
    await user.click(heading("Shop"));
    expect(heading("Shop")).toHaveAttribute("aria-expanded", "true");
    expect(outline()).toEqual([
      "Collections 1",
      "Posts",
      "Shop 2",
      "Products",
      "Orders",
    ]);
    // A plugin's group starts folded, so opening it is what differs from its
    // default, and that is what is sent. Waited for: the change is sent once
    // what sends changes has loaded, which it does with the first change.
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(api.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
      contentFolds: { "plugin:@acme/shop:open": true },
    });
  });

  it("lifts a pinned row to the top of its heading, the rest in the server's order", async () => {
    lists.collections = [
      { id: "1", name: "posts", label: "Posts" },
      { id: "2", name: "pages", label: "Pages" },
      { id: "3", name: "authors", label: "Authors" },
    ];
    lists.singles = [];
    lists.groups = [
      {
        kind: "collections",
        items: [
          { kind: "collection", slug: "posts" },
          { kind: "collection", slug: "pages" },
          { kind: "collection", slug: "authors" },
        ],
      },
    ];
    lists.pinned = ["authors"];
    await renderPanel();

    expect(outline()).toEqual(["Collections 3", "Authors", "Posts", "Pages"]);
  });

  it("draws no heading for a group whose types the reader's lists do not hold", async () => {
    lists.collections = [{ id: "1", name: "posts", label: "Posts" }];
    lists.singles = [];
    lists.groups = [
      {
        kind: "group",
        key: "shop",
        name: "Shop",
        items: [{ kind: "collection", slug: "products" }],
      },
      { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
    ];
    await renderPanel();

    expect(outline()).toEqual(["Collections 1", "Posts"]);
  });

  it("draws, top to bottom, the box, then the Views, then Recent, then Pinned, then the headings", async () => {
    scope.reviews = true;
    pinsRead([{ targetType: "collection-list", targetSlug: "authors" }]);
    recentAnswered([
      {
        targetType: "single",
        targetSlug: "homepage",
        entryId: "",
        title: "Homepage",
        openedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
    await renderPanel();

    const box = screen.getByRole("button", { name: /^Search or jump to…/ });
    const recent = await screen.findByRole("navigation", { name: "Recent" });
    // Each part follows the one above it in the document.
    const follows = (above: Element, below: Element) =>
      Boolean(
        above.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    expect(follows(box, viewsNav())).toBe(true);
    expect(follows(viewsNav(), recent)).toBe(true);
    expect(follows(recent, contentNav())).toBe(true);
    // Pinned opens the Content navigation, above every heading.
    const pinned = within(contentNav()).getByText("Pinned");
    expect(follows(pinned, heading("Collections"))).toBe(true);
    // Waiting for my review is one of the Views, and the Content navigation
    // draws no second way to it.
    expect(
      within(viewsNav()).getByRole("link", { name: /^Waiting for my review/ })
    ).toBeTruthy();
    expect(
      within(contentNav()).queryByRole("link", {
        name: /^Waiting for my review/,
      })
    ).toBeNull();
    // The navigation holds Pinned's row, then the headings, the pinned
    // collection not drawn again in its group.
    expect(outline()).toEqual([
      "Authors",
      "Collections 1",
      "Posts",
      "Singles 2",
      "Footer Single",
      "Homepage Single",
    ]);
  });

  it("never filters the panel: typing into its box leaves every heading and row as it was", async () => {
    const user = userEvent.setup();
    await renderPanel();
    const before = outline();

    screen.getByRole("button", { name: /^Search or jump to…/ }).focus();
    await user.keyboard("ho");

    // What was typed went to the palette, which opened; the panel is unchanged.
    expect(isPaletteOpen()).toBe(true);
    expect(outline()).toEqual(before);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  // Label in Name: the heading draws its label and its count in two spans,
  // and the check joins their text with nothing between, so "Collections"
  // and "2" would read "Collections2", a word the name never says.
  it("names each heading with the words it draws, its count apart from its label", async () => {
    await renderPanel();
    for (const label of ["Collections", "Singles"]) {
      const button = heading(label);
      const name = button.getAttribute("aria-label") ?? "";
      expect(
        nameHoldsDrawnText(name, drawnText(button)),
        `"${name}" against the drawn "${drawnText(button)}"`
      ).toBe(true);
    }
  });

  it("draws no count on a heading whose list is still arriving, and names it without one", async () => {
    lists.singlesComplete = false;
    const arriving = await renderPanel();

    // Named by its label alone, not "Singles, 0" while its pages arrive.
    const singles = within(contentNav()).getByRole("button", {
      name: "Singles",
    });
    expect(singles).not.toHaveAttribute("aria-label");
    expect(singles).toHaveTextContent(/^Singles$/);
    // The other heading's list is complete: its count is drawn.
    expect(heading("Collections")).toHaveAccessibleName("Collections, 2");
    arriving.unmount();

    // The same for collections still arriving.
    lists.singlesComplete = true;
    lists.collectionsComplete = false;
    const collectionsArriving = await renderPanel();
    expect(
      within(contentNav()).getByRole("button", { name: "Collections" })
    ).toHaveTextContent(/^Collections$/);
    collectionsArriving.unmount();

    // POPULATION CONTROL: once every page is in, the counts are drawn.
    lists.collectionsComplete = true;
    await renderPanel();
    expect(heading("Singles")).toHaveAccessibleName("Singles, 2");
    expect(heading("Collections")).toHaveAccessibleName("Collections, 2");
  });

  it("folds a heading by click, Enter or Space, and names what it folds", async () => {
    const user = userEvent.setup();
    // The first press's answer is held back while its fold is read, so the
    // fold drawn is the change itself.
    const answer = serverKeeping(preferences());
    const firstAnswer = deferred<void>();
    api.patch.mockImplementationOnce(async (path, change) => {
      await firstAnswer.promise;
      return answer(path, change);
    });
    await renderPanel();
    const collections = heading("Collections");
    const region = document.getElementById(
      collections.getAttribute("aria-controls") ?? ""
    );
    expect(region).not.toBeNull();
    expect(region).toContainElement(
      screen.getByRole("link", { name: "Posts" })
    );

    await user.click(collections);
    expect(collections).toHaveAttribute("aria-expanded", "false");
    expect(region).not.toBeVisible();
    expect(screen.queryByRole("link", { name: "Posts" })).toBeNull();
    // The other heading is its own fold.
    expect(screen.getByRole("link", { name: "Homepage" })).toBeVisible();
    expect(api.patch).toHaveBeenCalledTimes(1);

    // Answered, so each next press is sent as soon as it is made.
    await act(async () => {
      firstAnswer.resolve();
      await firstAnswer.promise;
    });
    await settle();
    expect(collections).toHaveAttribute("aria-expanded", "false");

    collections.focus();
    await user.keyboard("{Enter}");
    expect(collections).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    await user.keyboard(" ");
    expect(collections).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(3));
    await settle();
    expect(collections).toHaveAttribute("aria-expanded", "false");

    // Each press sends whether the heading now differs from its default,
    // from what the page draws at that moment.
    expect(api.patch).toHaveBeenCalledTimes(3);
    expect(api.patch).toHaveBeenNthCalledWith(1, MY_PREFERENCES_PATH, {
      contentFolds: { collections: true },
    });
    expect(api.patch).toHaveBeenNthCalledWith(2, MY_PREFERENCES_PATH, {
      contentFolds: { collections: false },
    });
    expect(api.patch).toHaveBeenNthCalledWith(3, MY_PREFERENCES_PATH, {
      contentFolds: { collections: true },
    });
  });

  // Fails against folds kept on the device alone (the reload's read answers
  // them and the device keeps nothing, so they would be drawn open), against
  // still reading the device's folds of before (Collections would be drawn
  // folded), and against a device copy of the folds that outlives the person.
  it("draws the person's folds from the server after a reload, never the device's folds of before, and forgets its copy when they sign out", async () => {
    lists.collections.push({
      id: "c3",
      name: "products",
      label: "Products",
      admin: { group: "Shop" },
    });
    const user = userEvent.setup();
    serverKeeping(preferences());
    const first = await renderPanel();
    await user.click(heading("Singles"));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    await user.click(heading("Shop"));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    // The second answer lands on this page, not on the reload below.
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenNthCalledWith(1, MY_PREFERENCES_PATH, {
      contentFolds: { singles: true },
    });
    expect(api.patch).toHaveBeenNthCalledWith(2, MY_PREFERENCES_PATH, {
      contentFolds: { "group:shop": true },
    });
    first.unmount();

    // A reload on a device that keeps nothing of these folds: a new page
    // client, whose read answers what the server kept. The device holds only
    // the folds it alone kept before the server kept them, which are not
    // the person's any more.
    newPage();
    localStorage.removeItem(`nextly:admin:preferences-answered:${PERSON}`);
    localStorage.setItem(
      "nextly:admin:content-panel-folds",
      JSON.stringify(["collections"])
    );
    client = newClient();
    const read = deferred<MyPreferences>();
    preferencesRead(() => read.promise);
    const second = render(<Panel />);
    // No heading is drawn before the read answers, so none is drawn open
    // and then folded.
    expect(
      within(contentNav()).queryByRole("button", { name: /^Singles/ })
    ).toBeNull();

    await act(async () =>
      read.resolve(preferences({ contentFolds: ["singles", "group:shop"] }))
    );
    await waitFor(() => expect(ghostRows()).toHaveLength(0));
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "false");
    expect(heading("Shop")).toHaveAttribute("aria-expanded", "false");
    expect(heading("Collections")).toHaveAttribute("aria-expanded", "true");
    // The group is a heading of its own, before the ungrouped collections.
    expect(outline()).toEqual([
      "Shop 1",
      "Collections 2",
      "Authors",
      "Posts",
      "Singles 2",
    ]);
    second.unmount();

    // The device keeps the folds the server answered, drawn where the read
    // fails: the control that the copy is there before signing out.
    newPage();
    client = newClient();
    preferencesRead(() => Promise.reject(new Error("offline")));
    const third = await renderPanel();
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "false");
    third.unmount();

    // Signing out forgets that copy with the person: the next one starts open.
    forgetPerson();
    newPage();
    client = newClient();
    await renderPanel();
    expect(heading("Singles")).toHaveAttribute("aria-expanded", "true");
  });

  it("draws the kind's default icon where none is set, and a set icon where one is", async () => {
    lists.collections = [
      { id: "c1", name: "posts", label: "Posts" },
      {
        id: "c2",
        name: "archive",
        label: "Archive",
        admin: { icon: "Archive" },
      },
    ];
    lists.singles = [
      { id: "s1", slug: "homepage", label: "Homepage" },
      { id: "s2", slug: "alerts", label: "Alerts", admin: { icon: "Bell" } },
    ];
    await renderPanel();

    const iconOf = (name: string) =>
      screen.getByRole("link", { name }).querySelector("svg");
    // A list for a collection, a framed page for a Single, both muted, at
    // the 16px the list draws.
    expect(iconOf("Posts")).toHaveClass(
      "lucide-list",
      "h-4",
      "w-4",
      "text-muted-foreground"
    );
    expect(iconOf("Homepage")).toHaveClass(
      "lucide-panels-top-left",
      "h-4",
      "w-4",
      "text-muted-foreground"
    );
    expect(iconOf("Posts")).toHaveAttribute("aria-hidden", "true");
    // A set icon is kept.
    expect(iconOf("Archive")).toHaveClass("lucide-archive");
    expect(iconOf("Archive")).not.toHaveClass("lucide-list");
    expect(iconOf("Alerts")).toHaveClass("lucide-bell");
    expect(iconOf("Alerts")).not.toHaveClass("lucide-panels-top-left");
  });

  it("shows a reader of Singles alone no Collections heading", async () => {
    await renderPanel({ hasCollections: false });

    expect(outline()).toEqual([
      "Singles 2",
      "Footer Single",
      "Homepage Single",
    ]);
  });

  it("shows a reader of collections alone no Singles heading", async () => {
    await renderPanel({ hasSingles: false });

    expect(outline()).toEqual(["Collections 2", "Authors", "Posts"]);
  });

  it("drops a heading whose kind turned out to list nothing", async () => {
    lists.singles = [];
    await renderPanel();

    expect(outline()).toEqual(["Collections 2", "Authors", "Posts"]);
  });
});

/**
 * A collection removed from code is listed under Removed, last and folded.
 * A reader on one of its pages would then find no link saying where they
 * are, so arriving there opens Removed, as a press would, and a press folds
 * it again there as on any heading.
 */
describe("ContentPanel — Removed, on one of its pages", () => {
  const RETIRED_LIST = "/admin/collections/retired";

  beforeEach(() => {
    lists.collections = [
      { id: "c1", name: "posts", label: "Posts" },
      { id: "c9", name: "retired", label: "Retired", removedFromCode: true },
    ];
  });

  const retiredLink = () =>
    within(contentNav()).queryByRole("link", { name: /^Retired/ });

  it("stays folded on any other page", async () => {
    await renderPanel();
    expect(heading("Removed")).toHaveAttribute("aria-expanded", "false");
    expect(retiredLink()).toBeNull();
  });

  it("opens on arriving at one of its collections, showing where the reader is", async () => {
    await renderPanel({ isActive: href => href === RETIRED_LIST });
    await waitFor(() =>
      expect(heading("Removed")).toHaveAttribute("aria-expanded", "true")
    );
    expect(retiredLink()).not.toBeNull();
  });

  it("is folded again by a press there, and stays folded", async () => {
    // Answered, so the press is sent after arriving's change, and the
    // answers drawn cannot open it again either.
    serverKeeping(preferences());
    await renderPanel({ isActive: href => href === RETIRED_LIST });
    await waitFor(() =>
      expect(heading("Removed")).toHaveAttribute("aria-expanded", "true")
    );
    fireEvent.click(heading("Removed"));
    // The fold is drawn from the person's preferences, which the query hands
    // to the panel on the next tick, not within the click.
    await waitFor(() =>
      expect(heading("Removed")).toHaveAttribute("aria-expanded", "false")
    );
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    await settle();
    expect(heading("Removed")).toHaveAttribute("aria-expanded", "false");
    // Arriving sent it opened; the press sent it folded again, and nothing
    // after it opened it once more.
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenNthCalledWith(1, MY_PREFERENCES_PATH, {
      contentFolds: { "removed:open": true },
    });
    expect(api.patch).toHaveBeenNthCalledWith(2, MY_PREFERENCES_PATH, {
      contentFolds: { "removed:open": false },
    });
  });
});

/**
 * The person's pins read answers with `pins`, newest first as the server
 * lists them; the other reads are answered as before.
 */
function pinsRead(
  pins: readonly {
    targetType: "collection-list" | "single" | "collection";
    targetSlug: string;
    entryId?: string;
  }[]
): void {
  const others = api.get.getMockImplementation();
  api.get.mockImplementation(path =>
    path === "/dashboard/pins"
      ? Promise.resolve({
          items: pins.map((pin, at) => ({
            entryId: "",
            title: pin.targetSlug,
            pinnedAt: new Date(
              Date.UTC(2026, 0, 1, 0, 0, 60 - at)
            ).toISOString(),
            ...pin,
          })),
          unreadableCount: 0,
        })
      : (others?.(path) ?? Promise.reject(new Error(`unexpected ${path}`)))
  );
}

/** Settle the person's pins read, with none, before the panel draws. */
async function pinsKnown(): Promise<void> {
  pinsRead([]);
  const { result, unmount } = renderHook(() => useDashboardPins(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  unmount();
}

describe("ContentPanel — Pinned", () => {
  it("holds its headings back while the pins are on their way, then draws Pinned above them in one go", async () => {
    // The headings first and Pinned a moment later moved every heading down,
    // and took the pinned rows out of the groups the reader was looking at.
    await preferencesKnown();
    await recentKnown();
    pinsRead([{ targetType: "collection-list", targetSlug: "posts" }]);
    const answered = api.get.getMockImplementation();
    let letThePinsCome = () => {};
    const held = new Promise<void>(resolve => {
      letThePinsCome = resolve;
    });
    api.get.mockImplementation(async path => {
      if (path === "/dashboard/pins") await held;
      return answered?.(path);
    });
    const drawn: string[][] = [];
    render(<Panel />);
    const watcher = new MutationObserver(() => drawn.push(outline()));
    watcher.observe(document.body, { childList: true, subtree: true });

    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith("/dashboard/pins")
    );
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(outline()).toEqual([]);
    expect(ghostRows().length).toBeGreaterThan(0);

    await act(async () => letThePinsCome());
    const settled = [
      "Posts",
      "Collections 1",
      "Authors",
      "Singles 2",
      "Footer Single",
      "Homepage Single",
    ];
    await waitFor(() => expect(outline()).toEqual(settled));
    watcher.disconnect();
    // Nothing was drawn on the way but the neutral rows and the whole panel.
    expect(drawn.filter(rows => rows.length > 0)).toEqual(
      drawn.filter(rows => rows.length > 0).map(() => settled)
    );
  });

  it("draws Pinned in the order the person pinned, and each pinned item not again in its group", async () => {
    // Newest first, as the server answers: Homepage was pinned after Posts.
    pinsRead([
      { targetType: "single", targetSlug: "homepage" },
      { targetType: "collection-list", targetSlug: "posts" },
    ]);
    await renderPanel();

    expect(within(contentNav()).getByText("Pinned")).toBeTruthy();
    expect(outline()).toEqual([
      "Posts",
      "Homepage Single",
      "Collections 1",
      "Authors",
      "Singles 1",
      "Footer Single",
    ]);
  });

  it("hides Pinned when the person has no pins", async () => {
    pinsRead([]);
    await renderPanel();

    expect(within(contentNav()).queryByText("Pinned")).toBeNull();
    expect(outline()).toEqual([
      "Collections 2",
      "Authors",
      "Posts",
      "Singles 2",
      "Footer Single",
      "Homepage Single",
    ]);
  });

  it("leaves the dashboard's entry pins out of Pinned: only collections and Singles", async () => {
    pinsRead([
      { targetType: "collection", targetSlug: "posts", entryId: "e1" },
      { targetType: "collection-list", targetSlug: "authors" },
    ]);
    await renderPanel();

    expect(outline().slice(0, 2)).toEqual(["Authors", "Collections 1"]);
  });

  it("hides Pinned when its only pin is a collection removed from code, which stays under Removed", async () => {
    lists.collections = [
      { id: "c1", name: "posts", label: "Posts" },
      { id: "c9", name: "retired", label: "Retired", removedFromCode: true },
    ];
    pinsRead([{ targetType: "collection-list", targetSlug: "retired" }]);
    await renderPanel();

    expect(within(contentNav()).queryByText("Pinned")).toBeNull();
    expect(heading("Removed")).toBeTruthy();
  });

  it("draws Pinned before the headings, with Waiting for my review among the Views and not after Pinned", async () => {
    scope.reviews = true;
    pinsRead([{ targetType: "collection-list", targetSlug: "authors" }]);
    await renderPanel();

    expect(outline().slice(0, 2)).toEqual(["Authors", "Collections 1"]);
    expect(
      within(viewsNav()).getByRole("link", { name: /^Waiting for my review/ })
    ).toBeTruthy();
    expect(
      within(contentNav()).queryByRole("link", {
        name: /^Waiting for my review/,
      })
    ).toBeNull();
  });
});
