/**
 * The rail draws its settled entries, and only those, while the answers that decide it arrive.
 *
 * The rule itself is covered in `settled-rail.test.ts`; this covers the seam that file cannot
 * reach: whether the sidebar DRAWS by that rule. A sidebar that computed the settled entries and
 * went on drawing every entry it shows while loading would leave every rule test green.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

/** The site's plugins, none unless a case says otherwise. */
let sitePlugins: object[] = [];

const EVERYTHING: Partial<AdminCapabilities> = {
  isSuperAdmin: true,
  canViewCollections: true,
  canViewMedia: true,
  canViewSettings: true,
  canManageSettings: true,
  collections: {},
};

/** What the content answer says once in: the reader may read and update Posts. */
// The reader may read and update `posts`, and read a plugin's internal
// `form-uploads`, as an editor may.
const CONTENT_ANSWER = {
  posts: { canRead: true, canUpdate: true },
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
// What the panel is handed, kept for the cases that read it.
const panel = vi.hoisted(() => ({ contentTitleHref: undefined as unknown }));
vi.mock("../SubSidebarPanel", () => ({
  // Marks where it is drawn and which section it opens on, and offers its
  // way back where it is handed one (the phone's drawer).
  SubSidebarPanel: (props: {
    contentTitleHref?: string;
    selectedMain: string;
    contentAnswered?: boolean;
    onBack?: () => void;
  }) => {
    panel.contentTitleHref = props.contentTitleHref;
    return (
      <div
        data-testid="panel"
        data-section={props.selectedMain}
        data-content-answered={props.contentAnswered}
      >
        {props.onBack ? (
          <button type="button" onClick={props.onBack}>
            Back to the menu
          </button>
        ) : null}
      </div>
    );
  },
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
/** What the permissions request failed with, where a case has it fail. */
let permissionsError: Error | null = null;
/** Whether a permissions request that ended brought the reader's grants. */
let grantsRead = true;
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
      : {
          plugins: sitePlugins,
          showBuilder: false,
          locales: siteLocales,
          // Posts has translated fields, and the reader may update it below,
          // so Translations is theirs wherever the site has two languages.
          translatableEntities: ["posts"],
        },
  useBrandingStatus: () => ({
    isPending: answers.workspacePending,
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
      collections: answers.contentLoading ? {} : CONTENT_ANSWER,
    },
    permissions:
      answers.permissionsLoading || !grantsRead ? [] : ["read-media"],
    hasPermission: () => !answers.permissionsLoading && grantsRead,
    isLoading: answers.permissionsLoading,
    error: permissionsError,
    content: {
      isLoading: answers.contentLoading,
      hasAnswer: !answers.contentLoading,
    },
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
/** Whether the general list is on its way, where not together with the reader's access. */
let listPending: boolean | undefined;
vi.mock("@admin/hooks/queries/useCollections", () => ({
  NAV_COLLECTIONS_PARAMS: {},
  useCollections: () => {
    const pending = listPending ?? answers.contentLoading;
    return {
      data: pending ? undefined : { items: lists.general },
      isLoading: pending,
      isError: false,
    };
  },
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

import { DualSidebar } from "../DualSidebar";
import { isContentSection } from "../lib/content-rail";
import { RailColumn } from "../RailColumn";
import {
  isPaletteOpen,
  setPaletteOpen,
} from "@admin/components/shared/command-palette/palette-store";

const railLabels = () =>
  Array.from(
    document.querySelectorAll("aside nav [aria-label]"),
    node => node.getAttribute("aria-label") ?? ""
  );

afterEach(() => {
  vi.clearAllMocks();
  landing.asked.mockClear();
  lists.general = [{ name: "posts", admin: {} }];
  lists.contentMenu = [{ name: "posts", admin: {} }];
  lists.generalSingles = [];
  lists.contentMenuSingles = [];
  siteLocales = localesOf("en", "fr");
  sitePlugins = [];
  listPending = undefined;
  routedPath = "/admin";
});

describe("DualSidebar's rail while its answers arrive", () => {
  it("draws every entry the reader has once every answer is in", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    render(<DualSidebar />);
    // The positive control: the entries the waiting cases below must hold back are drawn here.
    expect(railLabels()).toEqual(
      expect.arrayContaining([
        "Dashboard",
        "Content",
        "Media Library",
        "Translations",
        "Settings",
      ])
    );
  });

  it("draws only Dashboard while the content answer is pending", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: true,
    };
    render(<DualSidebar />);
    expect(railLabels()).toEqual(["Dashboard"]);
  });

  it("draws up to the first entry the permissions decide while they load", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: true,
      contentLoading: false,
    };
    render(<DualSidebar />);
    // Media and Settings show while the grants load, by the rail's visibility rule; they are
    // still not drawn, since an answer that refuses them would take them back.
    expect(railLabels()).toEqual(["Dashboard", "Content"]);
    expect(screen.queryByLabelText("Media Library")).not.toBeInTheDocument();
  });

  it("holds the places of entries not decided yet with neutral shapes, and draws none once settled", () => {
    const ghosts = () => screen.queryAllByTestId("rail-ghost-item");
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: true,
    };
    const { unmount } = render(<DualSidebar />);
    // Dashboard is drawn; every place after it, still undecided, is a shape
    // naming nothing, so the rail never reads as empty while it waits.
    expect(railLabels()).toEqual(["Dashboard"]);
    expect(ghosts().length).toBeGreaterThan(0);
    for (const ghost of ghosts()) {
      expect(ghost).toHaveAttribute("aria-hidden", "true");
      expect(ghost).not.toHaveAttribute("aria-label");
    }
    unmount();

    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    render(<DualSidebar />);
    expect(ghosts()).toHaveLength(0);
  });

  it("marks the rail settled only once every answer it waits on is in", () => {
    const marker = () =>
      document.querySelector("aside")?.getAttribute("data-shell-answers");
    for (const waiting of [
      {
        workspacePending: true,
        permissionsLoading: false,
        contentLoading: false,
      },
      {
        workspacePending: false,
        permissionsLoading: true,
        contentLoading: false,
      },
      {
        workspacePending: false,
        permissionsLoading: false,
        contentLoading: true,
      },
    ]) {
      answers = waiting;
      const { unmount } = render(<DualSidebar />);
      expect(marker()).toBe("pending");
      unmount();
    }
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    render(<DualSidebar />);
    expect(marker()).toBe("settled");
  });
});

describe("the rail's Content entry and internal collections", () => {
  it("offers no Content entry to a reader whose only readable collection is internal", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    // The general list still answers the plugin's internal collection; the Content menu's read
    // leaves it out, so the panel would open empty.
    lists.general = [{ name: "form-uploads", admin: {} }];
    lists.contentMenu = [];
    render(<DualSidebar />);
    expect(railLabels()).toContain("Media Library");
    expect(railLabels()).not.toContain("Content");
  });

  it("offers no Content entry to a reader whose only readable Single is internal", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    lists.general = [];
    lists.contentMenu = [];
    // The general Singles list still answers the plugin's internal Single; the Content menu's
    // read leaves it out.
    lists.generalSingles = [{ slug: "plugin-state", admin: {} }];
    lists.contentMenuSingles = [];
    render(<DualSidebar />);
    expect(railLabels()).toContain("Media Library");
    expect(railLabels()).not.toContain("Content");
  });

  it("offers the Content entry to a reader with a Single the Content menu lists", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    lists.general = [];
    lists.contentMenu = [];
    lists.generalSingles = [{ slug: "plugin-state", admin: {} }];
    lists.contentMenuSingles = [{ slug: "plugin-state", admin: {} }];
    render(<DualSidebar />);
    expect(railLabels()).toContain("Content");
  });
});

describe("the panel beside a plugin's own collection while its answers arrive", () => {
  const FORMS = "standalone-acme-forms";
  const section = () => screen.getByTestId("panel").dataset.section;
  const readsForms = { forms: { canRead: true } };

  beforeEach(() => {
    routedPath = "/admin/collections/forms/f1/versions";
    lists.general = [{ name: "forms", admin: { isPlugin: true } }];
    lists.contentMenu = [];
    sitePlugins = [
      { name: "@acme/forms", placement: "standalone", collections: ["forms"] },
    ];
    Object.assign(CONTENT_ANSWER, readsForms);
  });
  afterEach(() => {
    delete (CONTENT_ANSWER as Partial<typeof readsForms>).forms;
  });

  const ANSWERS = ["site", "permissions", "content", "list"] as const;
  type Answer = (typeof ANSWERS)[number];
  /** Every order `answers` can arrive in. */
  const ordersOf = (answers: readonly Answer[]): Answer[][] =>
    answers.length < 2
      ? [[...answers]]
      : answers.flatMap(first =>
          ordersOf(answers.filter(each => each !== first)).map(rest => [
            first,
            ...rest,
          ])
        );
  /** The plugin's own panel, or Content's, held open while its answer is out. */
  const drawnPanel = () => {
    const { section: name = "", contentAnswered } =
      screen.getByTestId("panel").dataset;
    return isContentSection(name) && contentAnswered === "false"
      ? "content, held"
      : name;
  };
  /** The panel with nothing answered, and after each of `order`. */
  const panelsIn = (order: readonly Answer[]) => {
    const waitFor = (pending: readonly Answer[]) => {
      answers = {
        workspacePending: pending.includes("site"),
        permissionsLoading: pending.includes("permissions"),
        contentLoading: pending.includes("content"),
      };
      listPending = pending.includes("list");
    };
    waitFor(order);
    const { rerender, unmount } = render(<DualSidebar />);
    const panels = [drawnPanel()];
    order.forEach((_, answered) => {
      waitFor(order.slice(answered + 1));
      rerender(<DualSidebar />);
      panels.push(drawnPanel());
    });
    unmount();
    return panels;
  };

  // Content's panel until the site's plugins and the list say whose the
  // collection is, then the plugin's: a page in no section has no panel, and
  // closing it moves the page.
  it.each(ordersOf(ANSWERS).map(order => [order.join(", "), order] as const))(
    "is never closed as they arrive: %s",
    (_, order) => {
      const known = Math.max(order.indexOf("site"), order.indexOf("list")) + 1;
      expect(panelsIn(order)).toEqual([
        ...Array<string>(known).fill("content, held"),
        ...Array<string>(order.length + 1 - known).fill(FORMS),
      ]);
    }
  );

  it("is no section's once the answer shows the reader no entry of the plugin's", () => {
    delete (CONTENT_ANSWER as Partial<typeof readsForms>).forms;
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    render(<DualSidebar />);
    expect(section()).not.toBe(FORMS);
  });

  it("is no section's where the permissions request failed and the plugin is hidden", () => {
    delete (CONTENT_ANSWER as Partial<typeof readsForms>).forms;
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    permissionsError = new Error("the permissions could not be read");
    grantsRead = false;
    try {
      render(<DualSidebar />);
      expect(section()).not.toBe(FORMS);
    } finally {
      permissionsError = null;
      grantsRead = true;
    }
  });
});

describe("the entries DualSidebar's rail offers", () => {
  const ALL_IN: Answers = {
    workspacePending: false,
    permissionsLoading: false,
    contentLoading: false,
  };

  it("lights no entry on the person's own account page, which belongs to none", () => {
    answers = ALL_IN;
    const lit = () =>
      Array.from(
        document.querySelectorAll('aside nav [data-active="true"]'),
        node => node.getAttribute("aria-label")
      );
    // The positive control: on the dashboard its entry is the one lit, so the
    // case below can't pass by the rail marking nothing anywhere.
    const { unmount } = render(<DualSidebar />);
    expect(lit()).toEqual(["Dashboard"]);
    unmount();

    routedPath = "/admin/account";
    render(<DualSidebar />);
    expect(railLabels()).toEqual(
      expect.arrayContaining(["Dashboard", "Settings"])
    );
    expect(lit()).toEqual([]);
  });

  it("puts Search under the logo, above the entries, and it opens the palette", () => {
    answers = ALL_IN;
    render(<DualSidebar />);
    const rail = document.querySelector("aside");
    const logo = rail?.querySelector(":scope > a");
    const search = rail?.querySelector('button[aria-label="Search (⌘K)"]');
    const nav = rail?.querySelector("nav");
    expect(logo && search && nav).toBeTruthy();
    // Logo, then Search, then the entries, in reading and Tab order.
    expect(
      logo!.compareDocumentPosition(search!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      search!.compareDocumentPosition(nav!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // Not one of the entries: it opens the palette and selects nothing.
    expect(nav!.contains(search!)).toBe(false);
    expect(isPaletteOpen()).toBe(false);
    fireEvent.click(search!);
    expect(isPaletteOpen()).toBe(true);
    setPaletteOpen(false);
  });

  it("keeps Search's place while the rail is an outline, so nothing moves when it settles", () => {
    // The loading outline passes no Search; the settled rail does. Both hold
    // the same box under the logo, so the entries below never jump down.
    const outline = render(
      <RailColumn settled={false} foot={null}>
        {null}
      </RailColumn>
    );
    const outlineSlot = document.querySelector("[data-rail-search-slot]");
    expect(outlineSlot).not.toBeNull();
    const outlineClass = outlineSlot!.className;
    expect(outlineClass).toContain("h-11");
    outline.unmount();
    render(
      <RailColumn settled foot={null} search={<button type="button" />}>
        {null}
      </RailColumn>
    );
    expect(document.querySelector("[data-rail-search-slot]")?.className).toBe(
      outlineClass
    );
  });

  it("offers Releases in the main menu, beside Media", () => {
    answers = ALL_IN;
    render(<DualSidebar />);
    const labels = railLabels();
    expect(labels).toContain("Releases");
    expect(labels.indexOf("Releases")).toBe(
      labels.indexOf("Media Library") + 1
    );
  });

  it("has no Email entry, which lives in the Settings panel", () => {
    answers = ALL_IN;
    render(<DualSidebar />);
    // The control: the rail is drawn, Settings among it.
    expect(railLabels()).toContain("Settings");
    expect(railLabels()).not.toContain("Email");
  });

  it.each([
    ["no localization", undefined],
    ["a single locale", localesOf("en")],
  ])("hides Translations on a site with %s", (_, locales) => {
    answers = ALL_IN;
    siteLocales = locales;
    render(<DualSidebar />);
    expect(railLabels()).not.toContain("Translations");
    // The control: the entries around it are still drawn.
    expect(railLabels()).toEqual(
      expect.arrayContaining(["Media Library", "Settings"])
    );
  });

  it("shows Translations on a site with two locales", () => {
    answers = ALL_IN;
    siteLocales = localesOf("en", "fr");
    render(<DualSidebar />);
    expect(railLabels()).toContain("Translations");
  });
});

describe("DualSidebar's rail under the keyboard", () => {
  // The rail's controls draw no browser outline, so a keyboard reader sees where focus is only
  // by the ring each control draws on :focus-visible. A control without it is invisible to Tab.
  const FOCUS_RING = [
    // Hides the outline only where the ring shows. Under forced colors, as in
    // Windows High Contrast, the ring's box shadow is not drawn, and this
    // utility draws a 2px outline there instead, in the system's colour.
    "focus-visible:outline-hidden",
    "focus-visible:ring-2",
    "focus-visible:ring-sidebar-ring",
    "focus-visible:ring-offset-2",
    "focus-visible:ring-offset-sidebar",
  ];

  it("draws a focus ring on the logo and on every rail entry", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    // On a phone an entry with a panel is a button that opens it, and one
    // without (the Dashboard) a link, so both kinds are drawn, each named by
    // its own words.
    render(<DualSidebar isMobile />);
    const entries = Array.from(
      document.querySelectorAll<HTMLElement>("aside nav a, aside nav button")
    );
    const logo = document.querySelector<HTMLElement>("aside > a");
    // Both kinds of entry are present, so a ring added to the link branch alone fails here.
    expect(entries.some(node => node.tagName === "A")).toBe(true);
    expect(entries.some(node => node.tagName === "BUTTON")).toBe(true);
    expect(logo).not.toBeNull();
    for (const control of [logo!, ...entries]) {
      for (const name of FOCUS_RING) {
        expect(
          control.classList.contains(name),
          `${name} on ${control.getAttribute("aria-label") ?? (control.textContent || "the logo")}`
        ).toBe(true);
      }
      // `outline-none` removes the outline in every mode, forced colors
      // among them, where it would leave focus with nothing drawn at all.
      expect(control.classList.contains("outline-none")).toBe(false);
    }
  });
});

describe("the rail's Content entry and where Content lands", () => {
  it("links to Content's own address and asks none of the landing's reads, on the dashboard as on every page", () => {
    // The rail is on every page: asking where Content lands would start the
    // lists, every Single's address, the preferences and the review scope on
    // each of them, for one link. Content's own page decides, and forwards.
    // Fails against the rail asking `useContentLanding`.
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    render(<DualSidebar />);
    expect(landing.asked).not.toHaveBeenCalled();
    const entry = document.querySelector('aside nav a[aria-label="Content"]');
    expect(entry?.getAttribute("href")).toBe("/admin/content");
    // The menu kept for the next fresh tab names the same address.
    const content = kept.items.find(item => item.id === "content");
    expect(content).toBeDefined();
    expect(kept.hrefOf?.(content as { id: string })).toBe("/admin/content");
  });

  it("titles the panel with Content naming the Single the page is open on as the one being left", () => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
    // In one of the Single's own views, as the panel's link opens a Homepage.
    routedPath = "/admin/singles/homepage/builder";
    const { unmount } = render(<DualSidebar />);
    // Fails against the bare address: Content opens the person's last list,
    // which may be this same Single, and the title would go nowhere.
    expect(panel.contentTitleHref).toBe("/admin/content?leaving=homepage");
    unmount();

    // The control: on a list, Content's own address.
    routedPath = "/admin/collections/posts";
    render(<DualSidebar />);
    expect(panel.contentTitleHref).toBe("/admin/content");
  });
});

describe("DualSidebar in the phone's drawer", () => {
  beforeEach(() => {
    answers = {
      workspacePending: false,
      permissionsLoading: false,
      contentLoading: false,
    };
  });

  it("lists every entry by name in one column, with no panel beside it, on a page whose section has none", () => {
    render(<DualSidebar isMobile />);

    const list = screen.getByRole("navigation");
    for (const name of ["Dashboard", "Content", "Media Library"]) {
      // Its name in words, not an icon named for assistive technology alone.
      expect(within(list).getByText(name)).toBeVisible();
    }
    expect(list.querySelectorAll("[aria-label]")).toHaveLength(0);
    expect(screen.queryByTestId("panel")).toBeNull();
  });

  it("shows a chosen entry's panel in the list's place, with a way back to the list", () => {
    render(<DualSidebar isMobile />);

    fireEvent.click(screen.getByRole("button", { name: "Content" }));
    expect(screen.getByTestId("panel")).toBeVisible();
    // One column: the list steps aside for the panel.
    expect(screen.queryByRole("navigation")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to the menu" }));
    expect(screen.queryByTestId("panel")).toBeNull();
    expect(screen.getByRole("button", { name: "Content" })).toBeVisible();
  });

  it("opens on the panel of the page's own section", () => {
    routedPath = "/admin/collections/posts";
    render(<DualSidebar isMobile />);

    expect(screen.getByTestId("panel")).toBeVisible();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("opens on the Content panel where a trail's Content opened it, on a page of another section", () => {
    render(<DualSidebar isMobile opensOn="content" />);

    const shown = screen.getByTestId("panel");
    // Content's own part, the one its rail entry opens.
    expect(["collections", "singles"]).toContain(shown.dataset.section);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("keeps the wide layout's rail and panel side by side, with no way back", () => {
    routedPath = "/admin/collections/posts";
    render(<DualSidebar />);

    expect(screen.getByRole("navigation")).toBeVisible();
    expect(screen.getByTestId("panel")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Back to the menu" })
    ).toBeNull();
  });
});
