/**
 * `useContentLanding`: the answers it gathers for `contentLanding`, and the
 * one it refuses to trust, a last list the server has not answered for this
 * session (the device's copy of the person last confirmed in this browser).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { PluginMetadata } from "@admin/types/branding";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

const state = vi.hoisted(() => ({
  answered: true,
  changeAwaitingAnswer: false,
  preferences: {
    isPending: false,
    isError: false,
    isSuccess: true,
    data: {
      contentFolds: [] as string[],
      contentLastList: null as string | null,
      editorPanel: "open",
    },
  },
  access: { hasAnswer: true, isLoading: false, error: null as Error | null },
  collectionsError: null as Error | null,
  // Whether the read of every collection has an answer in hand, and which of
  // them the reader may read.
  collectionsArrived: true,
  readableCollections: [
    { id: "1", name: "pages", label: "Pages" },
    { id: "2", name: "posts", label: "Posts" },
  ] as unknown as ApiCollection[],
  metadataPending: false,
  readableSingles: [
    { id: "3", slug: "homepage", label: "Homepage" },
  ] as unknown as ApiSingle[],
  /** The plugin menu items placed under Collections, as the admin resolves them. */
  pluginCollectionItems: [] as Array<{
    label: string;
    to: string;
    children?: Array<{ label: string; to: string }>;
  }>,
  /** Permissions the reader does not hold. */
  refused: [] as string[],
  /** Whether the reader may read releases, by the admin's one releases capability. */
  readsReleases: false,
  /** The site's plugins, and the sidebar's own read of every collection. */
  plugins: [] as PluginMetadata[],
  sidebarCollections: undefined as ApiCollection[] | undefined,
  sidebarCollectionsLoading: false,
  /** The permission list, a read of its own beside the content answer. */
  /** Whether each kind's stored pins have been read, and which rows are pinned. */
  pinsLoaded: true,
  /** The collections and Singles pinned, each oldest first. */
  pinned: [] as string[],
  pinnedSingles: [] as string[],
  permissionList: {
    hasAnswer: true,
    retrying: false,
    error: null as Error | null,
  },
}));

const GROUPS: ContentMenuGroup[] = [
  {
    kind: "group",
    key: "blog",
    name: "Blog",
    items: [
      { kind: "collection", slug: "pages" },
      { kind: "collection", slug: "posts" },
    ],
  },
  {
    kind: "group",
    key: "site",
    name: "Site",
    items: [{ kind: "single", slug: "homepage" }],
  },
];

vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuGroups: () => ({
    data: GROUPS,
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data:
      state.sidebarCollections === undefined
        ? undefined
        : { items: state.sidebarCollections },
    isLoading: state.sidebarCollectionsLoading,
  }),
}));
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useEveryListedCollection: () => ({
    items: state.readableCollections,
    isLoading: false,
    hasArrived: state.collectionsArrived,
    error: state.collectionsError,
    retry: () => {},
  }),
  useSidebarCollectionPins: () => ({
    isPinned: (slug: string) => state.pinned.includes(slug),
    isLoaded: state.pinsLoaded,
  }),
  useSidebarSingleList: () => ({
    isPinned: (slug: string) => state.pinnedSingles.includes(slug),
    pinsLoaded: state.pinsLoaded,
    items: state.readableSingles,
    isComplete: true,
    error: null,
    retry: () => {},
  }),
}));
// The reader's pins as the server answers them, newest first: the panel's
// Pinned is drawn from these (`usePinnedItems`).
vi.mock("@admin/hooks/queries/useDashboardPins", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useDashboardPins")
  >()),
  useDashboardPins: () => ({
    isError: false,
    data: {
      unreadableCount: 0,
      shown: [
        ...state.pinned.map(slug => ({
          targetType: "collection-list",
          targetSlug: slug,
        })),
        ...state.pinnedSingles.map(slug => ({
          targetType: "single",
          targetSlug: slug,
        })),
      ]
        .map(pin => ({
          ...pin,
          entryId: "",
          title: pin.targetSlug,
          pinnedAt: "",
        }))
        .reverse(),
    },
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    content: state.access,
    retry: () => {},
    hasPermission: (slug: string) =>
      state.permissionList.hasAnswer && !state.refused.includes(slug),
    capabilities: {
      collections: { pages: { canRead: true } },
      canViewReleases: state.readsReleases,
    },
    hasAnswer: state.permissionList.hasAnswer,
    retrying: state.permissionList.retrying,
    error: state.permissionList.error,
  }),
}));
vi.mock("@admin/hooks/queries/useMyPreferences", () => ({
  useMyPreferences: () => state.preferences,
  useHasDrawnAnAnswer: () => state.answered,
  useChangeAwaitingAnswer: () => state.changeAwaitingAnswer,
}));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  // The panel's rule, as it reads for these Singles: a Homepage opens in the
  // Page Builder.
  useDocumentAddress:
    () =>
    ({ slug }: { slug: string }) =>
      slug === "homepage"
        ? "/admin/singles/homepage/builder?field=layout"
        : `/admin/singles/${slug}`,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ plugins: state.plugins }),
  useBrandingStatus: () => ({ isPending: state.metadataPending }),
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  useWaitingScope: () => ({
    isPending: false,
    isError: false,
    data: { reviews: false, stages: 0 },
  }),
}));

// The plugin menu items a reader may see, by panel: those under Collections
// as the case gives them, none under Singles.
vi.mock("@admin/lib/plugins/menu", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/plugins/menu")>()),
  resolveVisibleMenuItems: (
    _plugins: unknown,
    _can: unknown,
    panel?: string
  ) => (panel === "collections" ? state.pluginCollectionItems : []),
}));

import {
  clearPluginPages,
  registerPluginPage,
} from "@admin/lib/plugins/plugin-route-registry";

import { useContentLanding } from "../useContentLanding";

function landing(options?: Parameters<typeof useContentLanding>[0]) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useContentLanding(options), { wrapper }).result
    .current;
}

beforeEach(() => {
  state.answered = true;
  state.changeAwaitingAnswer = false;
  state.preferences = {
    isPending: false,
    isError: false,
    isSuccess: true,
    data: { contentFolds: [], contentLastList: null, editorPanel: "open" },
  };
  state.access = { hasAnswer: true, isLoading: false, error: null };
  state.collectionsError = null;
  state.collectionsArrived = true;
  state.readableCollections = [
    { id: "1", name: "pages", label: "Pages" },
    { id: "2", name: "posts", label: "Posts" },
  ] as unknown as ApiCollection[];
  state.metadataPending = false;
  state.readableSingles = [
    { id: "3", slug: "homepage", label: "Homepage" },
  ] as unknown as ApiSingle[];
  state.pluginCollectionItems = [];
  state.plugins = [];
  state.refused = [];
  state.readsReleases = false;
  state.sidebarCollections = state.readableCollections;
  state.sidebarCollectionsLoading = false;
  state.permissionList = { hasAnswer: true, retrying: false, error: null };
  state.pinsLoaded = true;
  state.pinned = [];
  state.pinnedSingles = [];
});

describe("where a click on Content lands, as the page has it", () => {
  it("opens the kept list the server answered for this session", () => {
    state.preferences.data.contentLastList = "collection:posts";
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/posts" },
    });
  });

  it("opens a kept Scheduled View for a reader of releases, and the first item for anyone else", () => {
    state.preferences.data.contentLastList = "view:scheduled";
    state.readsReleases = true;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/content/scheduled" },
    });
    state.readsReleases = false;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("waits for the permission list before turning away a kept Scheduled View, and falls back only once it answers no or its read fails", () => {
    state.preferences.data.contentLastList = "view:scheduled";
    // Releases not readable yet only because the list is still on its way:
    // settling now would open the first item instead of Scheduled.
    state.readsReleases = false;
    state.permissionList = { hasAnswer: false, retrying: false, error: null };
    expect(landing()).toEqual({ status: "pending" });
    state.readsReleases = true;
    state.permissionList = { hasAnswer: true, retrying: false, error: null };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/content/scheduled" },
    });
    // A read that failed, and is not asked again, is the end of the wait.
    state.readsReleases = false;
    state.permissionList = {
      hasAnswer: false,
      retrying: false,
      error: new Error("offline"),
    };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("does not open a kept list the server has not answered for this session", () => {
    // The device's copy of the person last confirmed here, drawn before the
    // server answered: after another person signed in, it is theirs.
    state.preferences.data.contentLastList = "collection:posts";
    state.answered = false;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("finds the first item whatever the person folded, every group included", () => {
    state.preferences.data.contentFolds = ["group:blog", "group:site"];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("waits for the admin's metadata, where a Single opens and plugins' items come from", () => {
    // Settled without it, a Homepage that opens in the Page Builder would land
    // on its form, and the address replaced would keep it there.
    state.preferences.data.contentLastList = "single:homepage";
    state.metadataPending = true;
    expect(landing()).toEqual({ status: "pending" });
    state.metadataPending = false;
    expect(landing()).toEqual({
      status: "settled",
      landing: {
        kind: "open",
        href: "/admin/singles/homepage/builder?field=layout",
      },
    });
  });

  it("waits for the person's preferences, and does not wait on one that failed", () => {
    state.preferences = {
      ...state.preferences,
      isPending: true,
      isSuccess: false,
    };
    expect(landing()).toEqual({ status: "pending" });
    state.preferences = {
      ...state.preferences,
      isPending: false,
      isError: true,
    };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("waits while a change made before the server's first answer is on its way", () => {
    // A change made before the first read answered lets that read go, so the
    // read reports a failure while the change, drawn on the device's copy, is
    // sent. Its answer brings the person's preferences: settled now, Content
    // would open the first item rather than their kept list.
    state.answered = false;
    state.changeAwaitingAnswer = true;
    state.preferences = {
      isPending: false,
      isError: true,
      isSuccess: false,
      data: {
        contentFolds: ["blog"],
        contentLastList: "collection:posts",
        editorPanel: "open",
      },
    };
    expect(landing()).toEqual({ status: "pending" });
    // The control: once nothing is on its way and no answer came (the change
    // and the read after it both failed), it opens the first item.
    state.changeAwaitingAnswer = false;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("says it cannot tell when the answer about access failed, rather than that there is nothing", () => {
    state.access = {
      hasAnswer: false,
      isLoading: false,
      error: new Error("down"),
    };
    expect(landing()).toMatchObject({
      status: "failed",
      failure: { title: "Couldn't check your access" },
    });
  });

  it("never lands on the Single being left, kept or not", () => {
    state.preferences.data.contentLastList = "single:homepage";
    expect(landing({ leaving: "homepage" })).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
    // The control: from the rail, with no Single being left, the kept one
    // opens, where the panel's own link opens it.
    expect(landing()).toEqual({
      status: "settled",
      landing: {
        kind: "open",
        href: "/admin/singles/homepage/builder?field=layout",
      },
    });
  });

  it("waits while the answer about access is one kept for another language", () => {
    state.access = { hasAnswer: false, isLoading: false, error: null };
    expect(landing()).toEqual({ status: "pending" });
  });

  it("still lands when a refresh of the lists failed over lists already in hand", () => {
    state.collectionsError = new Error("network blip");
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("never lands outside the admin: an external plugin item is passed over for the next one", () => {
    // Nothing of the reader's own to open: a plugin's item under Collections is.
    state.readableCollections = [];
    state.readableSingles = [];
    state.pluginCollectionItems = [
      { label: "Docs", to: "https://example.com/docs" },
      { label: "Status", to: "//status.example.com" },
      { label: "Orders", to: "/admin/plugins/shop/orders" },
    ];
    // Fails against landing on the first item: an address outside the
    // admin, which Content's own forward would turn into an admin path.
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/plugins/shop/orders" },
    });
    // A branch whose first child links out, and whose next opens in the
    // admin: the next. Fails against reading a branch by its first child.
    state.pluginCollectionItems = [
      {
        label: "Shop",
        to: "/admin/plugins/shop",
        children: [
          { label: "Docs", to: "https://docs.example.com" },
          { label: "Orders", to: "/admin/plugins/shop/orders" },
        ],
      },
    ];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/plugins/shop/orders" },
    });
    // A branch is a button that opens its children, not a link to its own
    // address: with only an external child, nothing of it opens here. Fails
    // against offering the branch's own address after its children.
    state.pluginCollectionItems = [
      {
        label: "Shop",
        to: "/admin/plugins/shop",
        children: [{ label: "Docs", to: "https://docs.example.com" }],
      },
    ];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "nothing-to-open" },
    });
    // Only external items: there is nothing in the admin to open.
    state.pluginCollectionItems = [
      { label: "Docs", to: "https://example.com/docs" },
    ];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "nothing-to-open" },
    });
  });

  it("waits for the permission list where it would open a plugin's item, and says it cannot tell where that read failed", () => {
    state.readableCollections = [];
    state.readableSingles = [];
    state.pluginCollectionItems = [
      { label: "Orders", to: "/admin/plugins/shop/orders" },
    ];
    // Fails against judging the plugin items on a list not yet read: none
    // would be granted, and the page would say there is nothing to open.
    state.permissionList = { hasAnswer: false, retrying: false, error: null };
    expect(landing()).toEqual({ status: "pending" });
    const offline = new Error("offline");
    state.permissionList = {
      hasAnswer: false,
      retrying: false,
      error: offline,
    };
    expect(landing()).toMatchObject({
      status: "failed",
      failure: { title: "Couldn't check your access" },
    });
    // Asked again: the failure kept meanwhile is not yet the answer.
    state.permissionList = {
      hasAnswer: false,
      retrying: true,
      error: offline,
    };
    expect(landing()).toEqual({ status: "pending" });
    state.permissionList = { hasAnswer: true, retrying: false, error: null };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/plugins/shop/orders" },
    });
  });

  it("waits for the stored pins before the first item, and then opens the pinned row", () => {
    state.pinned = ["posts"];
    // Fails against settling before the pins are read: Pages, the first row
    // without them, where the panel draws the pinned Posts first.
    state.pinsLoaded = false;
    expect(landing()).toEqual({ status: "pending" });
    state.pinsLoaded = true;
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/posts" },
    });
  });

  it("opens a pinned Single before every collection, as the panel draws Pinned above its headings", () => {
    // Fails against lifting a pin only within its own heading: Pages, the
    // first collection under Blog, would open.
    state.pinnedSingles = ["homepage"];
    expect(landing()).toEqual({
      status: "settled",
      landing: {
        kind: "open",
        href: "/admin/singles/homepage/builder?field=layout",
      },
    });
  });

  it("passes over a pinned collection removed from code, which Pinned does not draw", () => {
    // Pinned leaves it out, and so do the headings Content lands on. Fails
    // where neither does: the removed collection, pinned first, would open
    // instead of Pages.
    state.readableCollections = [
      { id: "9", name: "retired", label: "Retired", removedFromCode: true },
      ...state.readableCollections,
    ] as unknown as ApiCollection[];
    state.sidebarCollections = state.readableCollections;
    state.pinned = ["retired"];
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("opens a valid kept list without waiting for the pins", () => {
    state.pinsLoaded = false;
    state.preferences.data.contentLastList = "collection:pages";
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("never waits on the permission list for a reader with a collection or Single to open", () => {
    state.permissionList = { hasAnswer: false, retrying: false, error: null };
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/pages" },
    });
  });

  it("still lands for a reader of Singles alone when a refresh failed over the lists in hand", () => {
    // They may read no collection, so the list in hand is empty however it
    // was read. Fails against taking an empty list for one never read.
    state.readableCollections = [];
    state.collectionsError = new Error("network blip");
    expect(landing()).toEqual({
      status: "settled",
      // Homepage, the one Single, opens in the Page Builder (see the mock).
      landing: {
        kind: "open",
        href: "/admin/singles/homepage/builder?field=layout",
      },
    });
    // The control: with no answer in hand at all, the failure is said.
    state.collectionsArrived = false;
    expect(landing()).toMatchObject({ status: "failed" });
  });
});

describe("where Content lands on a site whose plugin has an entry of its own", () => {
  const PAGES = { label: "Pages", to: "/admin/collections/pages" };
  /** A plugin declaring Pages, its entry opening its overview; `menu` as given. */
  const sitePlugin = (menu: PluginMetadata["menu"] = []): PluginMetadata => ({
    name: "@acme/site",
    placement: "standalone",
    landing: "/admin/plugins/acme-site/overview",
    collections: ["pages"],
    menu,
  });
  const opens = (href: string) => ({
    status: "settled",
    landing: { kind: "open", href },
  });

  beforeEach(() => {
    state.readableSingles = [];
    registerPluginPage({
      slug: "acme-site",
      path: "overview",
      component: "@acme/site/admin#Overview",
      section: "standalone-acme-site",
    });
  });
  afterEach(() => clearPluginPages());

  it("opens the plugin's Pages, first in the panel, where only Content lists it", () => {
    state.plugins = [sitePlugin()];
    expect(landing()).toEqual(opens("/admin/collections/pages"));
    // For a reader of Pages alone too: it is theirs to open, in Content.
    state.readableCollections = state.readableCollections.slice(0, 1);
    expect(landing()).toEqual(opens("/admin/collections/pages"));
  });

  it("passes over Pages, first or kept, where the plugin's own menu holds it", () => {
    // Fails against opening the first or the kept list whatever its menu: the
    // sidebar switches to the plugin's, and Posts looks missing.
    state.plugins = [sitePlugin([PAGES])];
    expect(landing()).toEqual(opens("/admin/collections/posts"));
    state.preferences.data.contentLastList = "collection:pages";
    expect(landing()).toEqual(opens("/admin/collections/posts"));
  });

  it("keeps Pages in Content for a reader the plugin's entry is not shown to", () => {
    // Its menu item asks a permission of theirs, and its overview another.
    state.plugins = [
      {
        ...sitePlugin([{ ...PAGES, requiredPermission: "manage-site" }]),
        pages: [
          {
            path: "/overview",
            component: "@acme/site/admin#Overview",
            requiredPermission: "manage-site",
          },
        ],
      },
    ];
    state.refused = ["manage-site"];
    expect(landing()).toEqual(opens("/admin/collections/pages"));
  });

  it("switches no menu for a reader who may open only what the plugin's menu holds", () => {
    state.plugins = [sitePlugin([PAGES])];
    state.readableCollections = state.readableCollections.slice(0, 1);
    expect(landing()).toEqual({
      status: "settled",
      landing: { kind: "choose" },
    });
  });

  it("waits for the sidebar's collections and the permission list, which say whose menu a screen is in", () => {
    state.plugins = [sitePlugin([PAGES])];
    state.sidebarCollectionsLoading = true;
    expect(landing()).toEqual({ status: "pending" });
    state.sidebarCollectionsLoading = false;
    state.permissionList = { hasAnswer: false, retrying: false, error: null };
    expect(landing()).toEqual({ status: "pending" });
    // Failed: not waited on, as the sidebar goes on without it.
    state.permissionList.error = new Error("offline");
    expect(landing()).toEqual(opens("/admin/collections/posts"));
  });
});
