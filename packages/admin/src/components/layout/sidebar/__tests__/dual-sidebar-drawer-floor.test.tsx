/**
 * The phone's navigation drawer always draws something: the named list of
 * entries, or a panel with its way back to that list; never nothing.
 *
 * The drawer decides between them by the panel's own rule
 * (`isSubSidebarOpen`, asked for the drawer), and the real panel is drawn
 * here, so a decision and a panel that disagree would leave the drawer empty
 * and fail. Every input of that rule is varied: a folded editor's suppression,
 * the sections the reader may see, a section still loading, and pages with
 * and without a panel, opened by the menu button and, where the narrow bar's
 * way back is "< Content" (a list, a Single), by that button; an
 * entry's way back is the link to its list.
 * In the drawer a page's fold does not apply, so a folded editor's drawer
 * opens on its panel as any other's does.
 */
import { render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LocalizationConfig } from "@admin/lib/localization";
import type { AdminCapabilities } from "@admin/types/permissions";

interface Answers {
  workspacePending: boolean;
  permissionsLoading: boolean;
  contentLoading: boolean;
}

let answers: Answers;

/** A localization config naming these locale codes, as admin-meta delivers it. */
const localesOf = (...codes: string[]): LocalizationConfig => ({
  defaultLocale: codes[0] ?? "en",
  fallback: true,
  locales: codes.map(code => ({
    code,
    label: code,
    rtl: false,
    fallbackLocale: [],
  })),
});

/** The site's locales once the workspace answer is in; two unless a case says otherwise. */
let siteLocales: LocalizationConfig = localesOf("en", "fr");

const EVERYTHING: Partial<AdminCapabilities> = {
  isSuperAdmin: true,
  canViewCollections: true,
  canViewMedia: true,
  canViewSettings: true,
  canManageSettings: true,
  collections: {},
};

/** What the content answer says once in: the reader may read Posts. */
// The reader may read `posts` and a plugin's internal `form-uploads`, as an editor may.
const CONTENT_ANSWER = {
  posts: { canRead: true },
  "form-uploads": { canRead: true },
  "plugin-state": { canRead: true },
};

vi.mock("@nextlyhq/ui", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: () => null,
  // The rail's neutral shapes for entries not decided yet.
  Skeleton: () => <span data-testid="skeleton" />,
  // An Apple machine, so the rail's Search reads "Search (⌘K)".
  detectApplePlatform: () => true,
}));
vi.mock("@admin/components/shared/ThemeAwareLogo", () => ({
  ThemeAwareLogo: () => null,
}));
vi.mock("@admin/components/ui/link", () => ({
  Link: ({
    children,
    href,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// Where a click on Content lands is its own question (`useContentLanding.test`),
// answered by Content's own page. The rail must never ask it: watched here.
const landing = vi.hoisted(() => ({
  asked: vi.fn(() => ({ status: "pending" as const })),
}));
vi.mock("@admin/hooks/useContentLanding", () => ({
  useContentLanding: landing.asked,
}));
/** What the sidebar hands the menu it keeps on the device for the next fresh tab. */
const kept = vi.hoisted(() => ({
  hrefOf: undefined as undefined | ((item: { id: string }) => string),
  items: [] as Array<{ id: string }>,
}));
vi.mock("../lib/remembered-menu", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/remembered-menu")>()),
  KeepSidebarMenu: (props: {
    hrefOf: (item: { id: string }) => string;
    items: Array<{ id: string }>;
  }) => {
    kept.hrefOf = props.hrefOf;
    kept.items = props.items;
    return null;
  },
}));
// The rail's foot (Inbox and account menu) has its own tests; these read the
// rail's entries.
vi.mock("../RailAccount", () => ({ RailAccount: () => null }));
/** The page the sidebar is drawn beside; the dashboard unless a case says otherwise. */
let routedPath = "/admin";
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ pathname: routedPath, route: null, isHydrated: true }),
}));
vi.mock("@admin/hooks/useSidebarNavigation", () => ({
  useSidebarNavigation: () => ({ isActive: () => false }),
}));
vi.mock("@admin/context/providers/MediaProvider", () => ({
  useMediaContext: () => ({ isFolderTreeVisible: false }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () =>
    answers.workspacePending
      ? {}
      : { plugins: [], showBuilder: false, locales: siteLocales },
  useBrandingStatus: () => ({
    isPending: answers.workspacePending,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    capabilities: {
      ...(answers.permissionsLoading ? {} : EVERYTHING),
      canViewCollections: !answers.contentLoading,
      collections: answers.contentLoading ? {} : CONTENT_ANSWER,
    },
    permissions: answers.permissionsLoading ? [] : ["read-media"],
    hasPermission: () => !answers.permissionsLoading,
    isLoading: answers.permissionsLoading,
    error: null,
    content: { isLoading: answers.contentLoading },
  }),
}));
// The Content panel's lists, which the rail reads only to keep the menu on
// the device: nothing in these tests asks for them.
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useSidebarCollectionList: () => ({ items: [], data: undefined }),
  useSidebarSingleList: () => ({ items: [], hasArrived: false }),
}));
// What each read answers: the general collections list, and the Content menu's read, which
// leaves out the types declared internal. The rail's Content entry follows the second.
const lists = vi.hoisted(() => ({
  general: [{ name: "posts", admin: {} }] as { name: string; admin: object }[],
  contentMenu: [{ name: "posts", admin: {} }] as {
    name: string;
    admin: object;
  }[],
  generalSingles: [] as { slug: string; admin: object }[],
  contentMenuSingles: [] as { slug: string; admin: object }[],
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  NAV_COLLECTIONS_PARAMS: {},
  useCollections: () => ({
    data: answers.contentLoading ? undefined : { items: lists.general },
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuCollections: () => ({
    data: answers.contentLoading ? undefined : lists.contentMenu,
    isLoading: answers.contentLoading,
    isError: false,
  }),
  useContentMenuSingles: () => ({
    data: answers.contentLoading ? undefined : lists.contentMenuSingles,
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  NAV_SINGLES_PARAMS: {},
  useSingles: () => ({
    data: answers.contentLoading ? undefined : { items: lists.generalSingles },
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));

// The panel's own links have their own tests: here, whether the real panel
// draws its body, and its way back, is what is read.
vi.mock("../SubSidebarContent", () => ({
  SubSidebarContent: (props: { selectedMain: string }) => (
    <div data-testid="panel-body">{props.selectedMain}</div>
  ),
}));
// What the page asks of the chrome: a folded editor asks for the panel's
// width back (`subSidebar`), set per case.
const chrome = vi.hoisted(() => ({ suppressed: new Set<string>() }));
vi.mock("../../ChromeSuppression", async importOriginal => ({
  ...(await importOriginal<object>()),
  useSuppressedChrome: () => chrome.suppressed,
}));

import { DualSidebar } from "../DualSidebar";

/** What the drawer draws: the named list, the panel (with its way back), or neither. */
function drawn(): { list: boolean; panel: boolean; back: boolean } {
  return {
    list: document.querySelector("[data-shell-answers]") !== null,
    panel: screen.queryByTestId("panel-body") !== null,
    back: screen.queryByRole("button", { name: "Back to the menu" }) !== null,
  };
}

afterEach(() => {
  routedPath = "/admin";
  chrome.suppressed = new Set();
  lists.contentMenuSingles = [];
  lists.generalSingles = [];
});

const SETTLED: Answers = {
  workspacePending: false,
  permissionsLoading: false,
  contentLoading: false,
};

interface Row {
  name: string;
  path: string;
  folded: boolean;
  opensOn?: "content";
  answers?: Answers;
  /** A Single the Content menu lists, so the reader may see the Singles part. */
  withSingle?: boolean;
  /** The panel is expected, not only something. */
  panel?: boolean;
}

const ROWS: Row[] = [
  {
    name: "an entry's editor",
    path: "/admin/collections/posts/p1",
    folded: false,
    panel: true,
  },
  {
    name: "an entry's editor, folded",
    path: "/admin/collections/posts/p1",
    folded: true,
    panel: true,
  },
  {
    name: "a Single's editor, from Content",
    path: "/admin/singles/homepage",
    folded: false,
    withSingle: true,
    opensOn: "content",
    panel: true,
  },
  {
    name: "a Single's editor",
    path: "/admin/singles/homepage",
    folded: false,
    withSingle: true,
    panel: true,
  },
  {
    name: "a Single's editor, folded",
    path: "/admin/singles/homepage",
    folded: true,
    withSingle: true,
    panel: true,
  },
  {
    name: "a Single's editor, folded, from Content",
    path: "/admin/singles/homepage",
    folded: true,
    withSingle: true,
    opensOn: "content",
    panel: true,
  },
  {
    name: "a Single the reader's menu does not list",
    path: "/admin/singles/homepage",
    folded: true,
  },
  { name: "the dashboard, which has no panel", path: "/admin", folded: false },
  {
    name: "a collection's list, from Content",
    path: "/admin/collections/posts",
    folded: false,
    opensOn: "content",
    panel: true,
  },
  { name: "a plugin's page", path: "/admin/plugins/acme", folded: true },
  {
    name: "while the content answer is still out",
    path: "/admin/collections/posts/p1",
    folded: true,
    answers: { ...SETTLED, contentLoading: true },
  },
  {
    name: "while the permissions are still out",
    path: "/admin/collections/posts/p1",
    folded: true,
    answers: { ...SETTLED, permissionsLoading: true },
  },
];

describe("the phone's drawer is never empty", () => {
  it.each(ROWS)("$name", row => {
    answers = row.answers ?? SETTLED;
    routedPath = row.path;
    chrome.suppressed = new Set(row.folded ? ["subSidebar"] : []);
    if (row.withSingle) {
      lists.contentMenuSingles = [{ slug: "homepage", admin: {} }];
      lists.generalSingles = [{ slug: "homepage", admin: {} }];
    }

    render(
      <DualSidebar
        isMobile
        {...(row.opensOn ? { opensOn: row.opensOn } : {})}
      />
    );

    const what = drawn();
    // The floor: the named list, or the panel with its way back.
    expect(what.list || (what.panel && what.back), JSON.stringify(what)).toBe(
      true
    );
    // One column: never both.
    expect(what.list && what.panel).toBe(false);
    if (row.panel) {
      expect(what.panel, "the panel the drawer promises").toBe(true);
      expect(what.back).toBe(true);
    }
  });
});
