/**
 * The top bar's left slot shows where the open document sits: Content, then
 * the group the Content menu lists it under, if any, then its list, then the
 * document itself. Only a step with a page of its own is a link: the list is,
 * Content and a group are not. On a bar narrower than 600px it shows only the
 * way back: the list where there is one, else Content, a button that opens the
 * menu on its Content panel.
 *
 * The trail is registered by the editor that is open and drawn by the top bar,
 * so each case renders both, as the dashboard does. jsdom evaluates no CSS, so
 * what a narrow bar hides is read from the container-query classes that hide
 * it.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DocumentTrail,
  type DocumentTrailProps,
} from "@admin/components/features/entries/EntryForm/DocumentTrail";

// The plugins the admin lists, set per case.
const branding = vi.hoisted(() => ({ plugins: [] as unknown[] }));
// The Content menu's headings, as the server arranges them, set per case.
const menu = vi.hoisted(() => ({ groups: [] as unknown[] }));
vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useContentMenu")
  >()),
  useContentMenuGroups: () => ({ data: menu.groups, isPending: false }),
}));

// The collections the sidebar lists, as its read answers them.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: {
      items: [
        { name: "forms", label: "Forms", admin: { isPlugin: true } },
        {
          name: "form-submissions",
          label: "Submissions",
          admin: { isPlugin: true },
        },
      ],
    },
  }),
}));

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ plugins: branding.plugins }),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));
// Answered, so the controls beside the menu are settled and shown.
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >()),
  useCurrentUserPermissions: () => ({
    isLoading: false,
    capabilities: { collections: { forms: { canRead: true } } },
    hasPermission: () => true,
  }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: null }),
}));
vi.mock("@admin/hooks/useLogout", () => ({
  useLogout: () => () => {},
}));
vi.mock("@admin/components/features/notifications", () => ({
  InboxButton: () => null,
}));
vi.mock("../sidebar/UserProfileDropdown", () => ({
  UserProfileDropdown: () => null,
}));

import { DashboardHeader } from "./DashboardHeader";
import { HeaderTrailProvider } from "./HeaderTrail";

// The bar's environment label reads the held route's answer through a query
// client these tests don't give; what it draws is the mark's own tests'.
vi.mock("@admin/components/features/environments/EnvironmentMark", () => ({
  EnvironmentMark: () => null,
  EnvironmentBarMark: () => null,
}));

/** The trail's own facts, per kind of document: what an editor passes. */
type TrailFor = DocumentTrailProps extends infer Props
  ? Props extends unknown
    ? Omit<Props, "control" | "titleName">
    : never
  : never;

/** An editor's form holding `title`, registering the trail for it. */
function Editor({
  trail,
  title,
  compact,
}: {
  trail: TrailFor;
  title: string;
  /** Whether the editor is laid out for a phone by its own width. */
  compact?: boolean;
}) {
  const form = useForm<Record<string, unknown>>({ defaultValues: { title } });
  return (
    <>
      <input aria-label="Title" {...form.register("title")} />
      <DocumentTrail
        {...trail}
        control={form.control}
        titleName="title"
        {...(compact === undefined ? {} : { compact })}
      />
    </>
  );
}

function renderHeader(editor: ReactElement | null, onOpenMenu?: () => void) {
  return render(
    <HeaderTrailProvider>
      <DashboardHeader {...(onOpenMenu ? { onOpenMenu } : {})} />
      {editor}
    </HeaderTrailProvider>
  );
}

/** The trail's steps as read, separators left out. */
const stepsOf = () =>
  within(trail())
    .getAllByRole("listitem")
    .map(item => item.textContent?.replace("/", "").trim());

/** Posts, listed under the Content menu's "Blog" group. */
const POSTS_IN_BLOG = [
  {
    kind: "group",
    key: "blog",
    name: "Blog",
    items: [{ kind: "collection", slug: "posts" }],
  },
];

const ENTRY: TrailFor = {
  kind: "entry",
  collectionSlug: "posts",
  pluralLabel: "Blog posts",
  singularLabel: "Blog post",
  mode: "edit",
};

const trail = () => screen.getByRole("navigation", { name: "Breadcrumb" });

describe("the top bar's trail", () => {
  beforeEach(() => {
    menu.groups = [];
  });

  it("names an entry's place: Content, its collection, then the entry, only the list a link", () => {
    menu.groups = [];
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);

    expect(stepsOf()).toEqual(["Content", "Blog posts", "Spring is here"]);
    // Content forwards and has no page of its own: not a link.
    const links = within(trail()).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Blog posts"]);
    expect(links[0]).toHaveAttribute("href", "/admin/collections/posts");
    // The last step is the page itself, named and not a link.
    const here = within(trail()).getByText("Spring is here");
    expect(here).toHaveAttribute("aria-current", "page");
    expect(here.closest("a")).toBeNull();
  });

  it("names an entry's place with its group, which is no link either", () => {
    menu.groups = POSTS_IN_BLOG;
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);

    expect(stepsOf()).toEqual([
      "Content",
      "Blog",
      "Blog posts",
      "Spring is here",
    ]);
    expect(
      within(trail())
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Blog posts"]);
  });

  it("keeps a short group name whole with no floor, so no blank space follows its slash", () => {
    menu.groups = [{ ...POSTS_IN_BLOG[0], name: "AI" }];
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);

    const step = within(trail()).getByText("AI").closest("li")!;
    // A name shorter than the floor never needs cutting short, and a floor
    // wider than it would pad the step after its "/" (jsdom lays nothing out,
    // so the browser test measures that gap).
    expect(step.className).toMatch(/(^|\s)shrink-0(\s|$)/);
    expect(step.className).not.toMatch(/(^|\s)min-w-12(\s|$)/);
  });

  it("holds a long group name to 10rem, cut short with its whole name as a tooltip, so the title keeps the bar", () => {
    const long = "Quarterly investor relations announcements and filings";
    menu.groups = [{ ...POSTS_IN_BLOG[0], name: long }];
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);

    const group = within(trail()).getByText(long);
    // jsdom lays nothing out, so the widths' rules are read instead.
    expect(group.className).toMatch(/(^|\s)truncate(\s|$)/);
    const step = group.closest("li")!;
    expect(step.className).toMatch(/(^|\s)max-w-40(\s|$)/);
    expect(group.closest("[title]")).toHaveAttribute("title", long);
    // The group gives way first, down to a floor of a few letters; Content
    // last, at a thousandth of its weight.
    expect(step.className).toMatch(/(^|\s)shrink(\s|$)/);
    expect(step.className).toMatch(/(^|\s)min-w-12(\s|$)/);
    const content = within(trail()).getByText("Content", { selector: "span" });
    expect(content.closest("li")?.className).toMatch(
      /(^|\s)shrink-\[0\.001\](\s|$)/
    );
    // The title, what the trail is for, keeps a floor.
    const here = within(trail()).getByText("Spring is here");
    expect(here.closest("li")?.className).toMatch(/(^|\s)min-w-16(\s|$)/);
  });

  it("names a Single's place: Content, its group, then the Single by its name, with no link", () => {
    menu.groups = [
      {
        kind: "group",
        key: "site",
        name: "Site",
        items: [{ kind: "single", slug: "homepage" }],
      },
    ];
    renderHeader(
      <Editor
        trail={{ kind: "single", slug: "homepage", label: "Homepage" }}
        title="Welcome to our site"
      />
    );

    // The Single's name, not what its title field says.
    expect(stepsOf()).toEqual(["Content", "Site", "Homepage"]);
    expect(within(trail()).queryAllByRole("link")).toEqual([]);
    const here = within(trail()).getByText("Homepage");
    expect(here).toHaveAttribute("aria-current", "page");
    // Its whole name as a tooltip, where the bar cuts it short.
    expect(here).toHaveAttribute("title", "Homepage");
  });

  it("makes a Single's way back on a narrow bar Content, a button that opens the menu", () => {
    menu.groups = [];
    const openMenu = vi.fn();
    renderHeader(
      <Editor
        trail={{ kind: "single", slug: "homepage", label: "Homepage" }}
        title="Homepage"
      />,
      openMenu
    );

    // Shown only on a narrow bar, named after Content.
    const back = within(trail()).getByRole("button", { name: "Content" });
    expect(back.className).toContain("@max-[37.5rem]/topbar:");
    fireEvent.click(back);
    expect(openMenu).toHaveBeenCalledTimes(1);
  });

  it("keeps Content plain text where the window shows the rail and its panel, however narrow the bar", () => {
    menu.groups = [];
    // A window at least 1024px wide, where the Content panel is on screen.
    const usual = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        ...usual(query),
        matches: query === "(min-width: 1024px)",
      }) as MediaQueryList;
    try {
      renderHeader(
        <Editor
          trail={{ kind: "single", slug: "homepage", label: "Homepage" }}
          title="Homepage"
        />,
        vi.fn()
      );

      expect(
        within(trail()).queryByRole("button", { name: "Content" })
      ).toBeNull();
      const content = within(trail()).getByText("Content");
      // The one step a narrow bar keeps, as text, with the page set aside.
      expect(content.closest("li")?.className).not.toContain(
        "@max-[37.5rem]/topbar:hidden"
      );
      expect(
        within(trail()).getByText("Homepage").closest("li")?.className
      ).toContain("@max-[37.5rem]/topbar:hidden");
    } finally {
      window.matchMedia = usual;
    }
  });

  it("calls a document being created New <singular>", () => {
    renderHeader(<Editor trail={{ ...ENTRY, mode: "create" }} title="" />);
    expect(within(trail()).getByText("New blog post")).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("starts at the plugin whose own menu entry lists the collection, as its list does", () => {
    branding.plugins = [
      {
        name: "@acme/builder",
        placement: "standalone",
        collections: ["posts"],
        appearance: { label: "Site Builder" },
        landing: "/admin/plugins/acme-builder/overview",
        menu: [{ label: "Blog posts", to: "/admin/collections/posts" }],
      },
    ];
    try {
      renderHeader(<Editor trail={ENTRY} title="Spring is here" />);
      const links = within(trail()).getAllByRole("link");
      expect(links.map(link => link.textContent)).toEqual([
        "Site Builder",
        "Blog posts",
      ]);
      expect(links[0]).toHaveAttribute(
        "href",
        "/admin/plugins/acme-builder/overview"
      );
    } finally {
      branding.plugins = [];
    }
  });

  it("starts at Content for a plugin's collection its own menu does not list, as the sidebar lights it", () => {
    branding.plugins = [
      {
        name: "@acme/builder",
        placement: "standalone",
        collections: ["posts"],
        appearance: { label: "Site Builder" },
        landing: "/admin/plugins/acme-builder/overview",
        menu: [{ label: "Parts", to: "/admin/collections/parts" }],
      },
    ];
    try {
      renderHeader(<Editor trail={ENTRY} title="Spring is here" />);
      // Content, as plain text: the list is the one step with a page.
      expect(stepsOf()).toEqual(["Content", "Blog posts", "Spring is here"]);
      const links = within(trail()).getAllByRole("link");
      expect(links.map(link => link.textContent)).toEqual(["Blog posts"]);
    } finally {
      branding.plugins = [];
    }
  });

  it("links the plugin's step where its rail item opens, the first collection its panel lists, where it names no landing", () => {
    branding.plugins = [
      {
        name: "@acme/forms",
        placement: "standalone",
        collections: ["forms", "form-submissions"],
        appearance: { label: "Forms" },
        // A menu link of its own, which its rail item opens only after its
        // collections.
        menu: [
          {
            id: "words",
            label: "Visitor words",
            to: "/admin/plugins/acme-forms/words",
          },
        ],
      },
    ];
    try {
      renderHeader(
        <Editor
          trail={{
            kind: "entry",
            collectionSlug: "form-submissions",
            pluralLabel: "Submissions",
            singularLabel: "Submission",
            mode: "edit",
          }}
          title="From Ada"
        />
      );
      const links = within(trail()).getAllByRole("link");
      expect(links.map(link => link.textContent)).toEqual([
        "Forms",
        "Submissions",
      ]);
      expect(links[0]).toHaveAttribute("href", "/admin/collections/forms");
    } finally {
      branding.plugins = [];
    }
  });

  it("calls a document with no title Untitled", () => {
    renderHeader(<Editor trail={ENTRY} title="" />);
    expect(within(trail()).getByText("Untitled")).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("follows the title as it is typed", () => {
    renderHeader(<Editor trail={ENTRY} title="Draft one" />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Draft two" },
    });
    expect(within(trail()).getByText("Draft two")).toBeInTheDocument();
  });

  it("draws one link to the list, which is the way back on a narrow bar", () => {
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);

    // One link to the list at every width: the step itself, not a second
    // back link beside it.
    const toList = within(trail())
      .getAllByRole("link")
      .filter(link => link.getAttribute("href") === "/admin/collections/posts");
    expect(toList).toHaveLength(1);

    // Under 600px the bar keeps only that link, with a chevron before it.
    const narrowHidden = "@max-[37.5rem]/topbar:hidden";
    // Content is plain text, set aside on a narrow bar with the rest.
    const content = within(trail()).getByText("Content", { selector: "span" });
    expect(content.closest("li")?.className).toContain(narrowHidden);
    expect(
      within(trail()).getByText("Spring is here").closest("li")?.className
    ).toContain(narrowHidden);
    expect(toList[0]?.closest("li")?.className).not.toContain(narrowHidden);
    expect(
      toList[0]?.querySelector("svg")?.getAttribute("class") ?? ""
    ).toContain("@max-[37.5rem]/topbar:inline");
    // Measured against the bar itself, so a sidebar narrowing it counts.
    expect(screen.getByRole("banner").className).toContain("@container/topbar");
    // An open document's controls measure the bar's right part, the room they have.
    expect(
      screen.getByRole("banner").querySelector('[data-top-bar-place="end"]')
        ?.className
    ).toContain("@container/toolbar");
  });

  it("lets a long list name shrink and truncate rather than push into the controls, keeping it whole in the tooltip", () => {
    // On a phone the list step is the trail's only item, and beside a plugin's
    // controls on any bar a long label would otherwise overflow them.
    const long = "Quarterly investor relations announcements";
    renderHeader(
      <Editor trail={{ ...ENTRY, pluralLabel: long }} title="Spring is here" />
    );
    const toList = within(trail()).getByRole("link", { name: long });
    expect(toList).toHaveAttribute("title", long);
    // Its floor is a 24px target, not its words' width, so it still shrinks.
    expect(toList.className).toMatch(/(^|\s)min-w-6(\s|$)/);
    // The step shrinks too, after the title (a hundredth of its weight), and
    // never below its own link and "/" (`min-w-12`), which would otherwise be
    // drawn over the title; under 600px of bar it may shrink fully.
    const step = toList.closest("li")!;
    expect(step.className).toMatch(/(^|\s)min-w-12(\s|$)/);
    expect(step.className).toMatch(/(^|\s)shrink-\[0\.01\](\s|$)/);
    expect(step.className).toContain("@max-[37.5rem]/topbar:min-w-0");
    expect(step.className).not.toMatch(/(^|\s)shrink-0(\s|$)/);
    expect(within(toList).getByText(long).className).toMatch(
      /(^|\s)truncate(\s|$)/
    );
  });

  it("takes the bar's width, and shrinks within it rather than overflowing", () => {
    // jsdom lays nothing out, so the flex roles that decide the widths are read instead.
    const long = "Quarterly investor relations announcements";
    renderHeader(
      <Editor trail={{ ...ENTRY, pluralLabel: long }} title="Spring is here" />
    );
    const slot = trail().parentElement!;
    // Keeps its own width and may shrink below its content: a long label is cut short within
    // the bar, never wider than it. The bar's right part is the one that grows into the rest,
    // so an open document's state sits right after the trail.
    expect(slot.className).toMatch(/(^|\s)min-w-0(\s|$)/);
    expect(slot.className).not.toMatch(/(^|\s)shrink-0(\s|$)/);
    expect(slot.className).not.toMatch(/(^|\s)flex-1(\s|$)/);
    const end = screen
      .getByRole("banner")
      .querySelector('[data-top-bar-place="end"]');
    expect(end?.className).toMatch(/(^|\s)flex-1(\s|$)/);
    // The trail's row is the room the bar gives it and the right part: the bar's own row less
    // a plugin's header items, growing into the bar and shrinking within it.
    const room = slot.parentElement!;
    expect(room.hasAttribute("data-bar-room")).toBe(true);
    expect(room.className).toMatch(/(^|\s)flex-1(\s|$)/);
    expect(room.className).toMatch(/(^|\s)min-w-0(\s|$)/);
    expect(room.parentElement).toBe(screen.getByRole("banner"));
  });

  it("draws nothing where no document is open", () => {
    renderHeader(null);
    expect(
      screen.queryByRole("navigation", { name: "Breadcrumb" })
    ).not.toBeInTheDocument();
  });

  it("is withdrawn when the document closes", () => {
    const { rerender } = renderHeader(
      <Editor trail={ENTRY} title="Spring is here" />
    );
    expect(trail()).toBeInTheDocument();
    rerender(
      <HeaderTrailProvider>
        <DashboardHeader />
      </HeaderTrailProvider>
    );
    expect(
      screen.queryByRole("navigation", { name: "Breadcrumb" })
    ).not.toBeInTheDocument();
  });

  it("is the way back alone, its chevron, wherever the editor is laid out for a phone, whatever the bar's width", () => {
    // A preview pane can narrow the editor below a phone's width on a wide
    // screen: its trail folds with its other phone folds, by the editor's
    // width, not the bar's.
    renderHeader(<Editor trail={ENTRY} title="Spring is here" compact />);
    const toList = within(trail()).getByRole("link", { name: "Blog posts" });
    expect(within(toList).getByText("Blog posts")).toHaveClass("sr-only");
    expect(toList.querySelector("svg")).not.toHaveClass("hidden");
    // Content is plain text, set aside with the rest.
    const content = within(trail()).getByText("Content", { selector: "span" });
    expect(content.closest("li")).toHaveClass("hidden");
    expect(
      within(trail()).getByText("Spring is here").closest("li")
    ).toHaveClass("hidden");
  });

  it("keeps its words where the editor is not laid out for a phone, which is the control", () => {
    renderHeader(<Editor trail={ENTRY} title="Spring is here" />);
    const toList = within(trail()).getByRole("link", { name: "Blog posts" });
    expect(within(toList).getByText("Blog posts")).not.toHaveClass("sr-only");
    expect(
      within(trail()).getByText("Content", { selector: "span" }).closest("li")
    ).not.toHaveClass("hidden");
  });
});
