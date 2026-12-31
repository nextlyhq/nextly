/**
 * The desktop rail offers the schema builder and Translations exactly as the server answers, with
 * every other answer in.
 *
 * The server answers `false` in production, whatever the app's configuration says, and the admin
 * cannot tell production for itself (its copy of `NODE_ENV` was folded at package build), so this
 * covers what a production admin is drawn: no Builders entry, and the Content entry that leads to
 * the entries still there. Entry editing is unaffected.
 *
 * With the builder on, Builders is drawn only for a reader the server lets change the schema
 * (`mayChangeSchema`). Translations is drawn on a site with two or more languages, for a reader
 * who may update at least one collection or Single with translated fields.
 */
import { render } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminCapabilities } from "@admin/types/permissions";

/** The server's answers for this render. */
let showBuilder: boolean;
let mayChangeSchema: boolean | undefined;
let locales: { locales: { code: string }[] } | undefined;
let translatableEntities: string[] | undefined;
/** What the content answer says the reader may do with each collection and Single. */
let contentAnswer: Record<string, { canRead?: boolean; canUpdate?: boolean }>;
/** The permissions the reader holds, or every one. */
let held: ReadonlySet<string> | "every";

/** Every answer in, as the settled-rail test's last state has them. */
const answers = {
  workspacePending: false,
  permissionsLoading: false,
  contentLoading: false,
};

const EVERYTHING: Partial<AdminCapabilities> = {
  isSuperAdmin: true,
  canViewCollections: true,
  canViewMedia: true,
  canViewSettings: true,
  canManageSettings: true,
  collections: {},
};

/** What the content answer says once in: the reader may read Posts. */
const CONTENT_ANSWER = { posts: { canRead: true } };

const TWO_LANGUAGES = { locales: [{ code: "en" }, { code: "fr" }] };

vi.mock("@nextlyhq/ui", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: () => null,
  // The rail's neutral shapes for entries not decided yet.
  Skeleton: () => <span data-testid="skeleton" />,
  // Read by the rail's Search entry to name its shortcut (⌘K or Ctrl K).
  detectApplePlatform: () => false,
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
vi.mock("../SubSidebarPanel", () => ({ SubSidebarPanel: () => null }));
// The rail's foot (Inbox and account menu) has its own tests; these read the
// rail's entries.
vi.mock("../RailAccount", () => ({ RailAccount: () => null }));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ pathname: "/admin", route: null, isHydrated: true }),
}));
vi.mock("@admin/hooks/useSidebarNavigation", () => ({
  useSidebarNavigation: () => ({ isActive: () => false }),
}));
vi.mock("@admin/context/providers/MediaProvider", () => ({
  useMediaContext: () => ({ isFolderTreeVisible: false }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({
    plugins: [],
    showBuilder,
    mayChangeSchema,
    locales,
    translatableEntities,
  }),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));
// The real module, for the capability checks the rail derives its answers
// from (`capabilitiesAllow`); only the reader's answers are stubbed.
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >()),
  useCurrentUserPermissions: () => ({
    capabilities: {
      ...(answers.permissionsLoading ? {} : EVERYTHING),
      canViewCollections: !answers.contentLoading,
      collections: answers.contentLoading ? {} : contentAnswer,
    },
    permissions: answers.permissionsLoading ? [] : ["read-media"],
    hasPermission: (slug: string) =>
      !answers.permissionsLoading && (held === "every" || held.has(slug)),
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
vi.mock("@admin/hooks/queries/useCollections", () => ({
  NAV_COLLECTIONS_PARAMS: {},
  useCollections: () => ({
    data: answers.contentLoading
      ? undefined
      : { items: [{ name: "posts", admin: {} }] },
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));
// The Content menu's read, which decides the rail's Content entry: the same one collection.
vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuCollections: () => ({
    data: answers.contentLoading ? undefined : [{ name: "posts", admin: {} }],
    isLoading: answers.contentLoading,
    isError: false,
  }),
  useContentMenuSingles: () => ({
    data: answers.contentLoading ? undefined : [],
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  NAV_SINGLES_PARAMS: {},
  useSingles: () => ({
    data: answers.contentLoading ? undefined : { items: [] },
    isLoading: answers.contentLoading,
    isError: false,
  }),
}));

import { DualSidebar } from "../DualSidebar";

/** Where the rail's Builders entry leads, as its link says. */
const builderHref = () =>
  document
    .querySelector('aside nav [aria-label="Builders"]')
    ?.closest("a")
    ?.getAttribute("href") ?? null;

const railLabels = () =>
  Array.from(
    document.querySelectorAll("aside nav [aria-label]"),
    node => node.getAttribute("aria-label") ?? ""
  );

afterEach(() => {
  vi.clearAllMocks();
});

beforeEach(() => {
  showBuilder = true;
  mayChangeSchema = true;
  locales = undefined;
  translatableEntities = [];
  contentAnswer = CONTENT_ANSWER;
  held = "every";
});

describe("DualSidebar's rail and the server's builder answer", () => {
  // The positive control: the rail does draw Builders, so its absence below is the rail's
  // decision and not a selector that finds nothing.
  it("draws Builders where the server says the builder is on", () => {
    showBuilder = true;
    render(<DualSidebar />);
    expect(railLabels()).toEqual(
      expect.arrayContaining(["Content", "Builders"])
    );
  });

  it("draws no Builders entry where the server says it is off, as in production, and keeps Content", () => {
    showBuilder = false;
    render(<DualSidebar />);
    const labels = railLabels();
    expect(labels).toContain("Content");
    expect(labels).not.toContain("Builders");
  });
});

describe("DualSidebar's rail and who may use the Builders", () => {
  it("draws no Builders entry for an author the server does not let change the schema", () => {
    mayChangeSchema = false;
    held = new Set(["read-posts", "update-posts"]);
    render(<DualSidebar />);
    const labels = railLabels();
    expect(labels).toContain("Content");
    expect(labels).not.toContain("Builders");
  });

  it("draws no Builders entry while the server has not said the reader may change the schema", () => {
    mayChangeSchema = undefined;
    held = new Set(["read-posts", "update-posts"]);
    render(<DualSidebar />);
    expect(railLabels()).not.toContain("Builders");
  });
});

describe("DualSidebar's rail and the user-field screens", () => {
  // Someone who manages the user fields but may not change the schema: the
  // user-field screens ask settings permissions of their own.
  it("draws Builders for a reader who may open the user-field screens, though not change the schema", () => {
    mayChangeSchema = false;
    held = new Set(["read-settings", "update-settings", "read-users"]);
    render(<DualSidebar />);
    expect(railLabels()).toContain("Builders");
  });

  // Every way into Builders leads where the reader may go: a click on the
  // rail's entry must not land on the schema screens closed to them.
  it("leads that reader's Builders entry to the user fields, and a schema changer's to the collections", () => {
    mayChangeSchema = false;
    held = new Set(["read-settings", "update-settings", "read-users"]);
    const { unmount } = render(<DualSidebar />);
    expect(builderHref()).toBe("/admin/builder/user-fields");
    unmount();

    mayChangeSchema = true;
    held = "every";
    render(<DualSidebar />);
    expect(builderHref()).toBe("/admin/builder/collections");
  });

  it("draws no Builders entry for that reader where the builder is off", () => {
    showBuilder = false;
    mayChangeSchema = false;
    held = new Set(["read-settings", "update-settings", "read-users"]);
    render(<DualSidebar />);
    expect(railLabels()).not.toContain("Builders");
  });
});

describe("DualSidebar's rail and who Translations is for", () => {
  it("draws Translations for a translator who may update a translated collection", () => {
    locales = TWO_LANGUAGES;
    translatableEntities = ["posts"];
    contentAnswer = { posts: { canRead: true, canUpdate: true } };
    render(<DualSidebar />);
    expect(railLabels()).toContain("Translations");
  });

  // The dashboard's capabilities are judged in the default language, which
  // this translator's rule refuses; the server, asking in French, names it.
  it("draws Translations for a translator whose rule allows French alone, refused in the page's language", () => {
    locales = TWO_LANGUAGES;
    translatableEntities = ["articles"];
    contentAnswer = {
      posts: { canRead: true },
      articles: { canRead: true, canUpdate: false },
    };
    render(<DualSidebar />);
    expect(railLabels()).toContain("Translations");
  });

  it("draws Translations for a translator who may update only a translated Single", () => {
    locales = TWO_LANGUAGES;
    translatableEntities = ["notice"];
    contentAnswer = {
      posts: { canRead: true },
      notice: { canRead: true, canUpdate: true },
    };
    render(<DualSidebar />);
    expect(railLabels()).toContain("Translations");
  });

  // What the reader may translate is the server's answer, asked in each
  // target language: for a reader of three collections who may update none,
  // it names nothing.
  it("draws no Translations for a reader of three collections who may update none of them", () => {
    locales = TWO_LANGUAGES;
    translatableEntities = [];
    contentAnswer = {
      posts: { canRead: true },
      pages: { canRead: true },
      events: { canRead: true },
    };
    render(<DualSidebar />);
    const labels = railLabels();
    expect(labels).toContain("Content");
    expect(labels).not.toContain("Translations");
  });

  it("draws no Translations for a reader with no grants", () => {
    locales = TWO_LANGUAGES;
    translatableEntities = [];
    contentAnswer = {};
    render(<DualSidebar />);
    expect(railLabels()).not.toContain("Translations");
  });

  it("draws no Translations on a one-language site, even for a translator", () => {
    locales = { locales: [{ code: "en" }] };
    translatableEntities = ["posts"];
    contentAnswer = { posts: { canRead: true, canUpdate: true } };
    render(<DualSidebar />);
    expect(railLabels()).not.toContain("Translations");
  });
});
