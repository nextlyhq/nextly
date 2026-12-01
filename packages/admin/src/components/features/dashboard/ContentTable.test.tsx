/**
 * The dashboard's Content table, drawn from the rows its `load` read from `system:content`: its columns in order, a
 * collection's row and a Single's, the + only where the reader may create, Edit or View on a
 * Single by whether they may update it, Drafts linked to the list's Draft filter, zeros and
 * empty collections muted, the table at the medium and large tiers and narrowed on a narrow
 * medium card, the stacked form at the small tier, its "Number of entries" of rows whatever its
 * size, only the types the Content lists hold, the subtitle counting the collections and Singles
 * those lists hold, and no footer, since the admin has no page listing the collections.
 */
import type { SizeTier } from "@nextlyhq/ui/format";
import type { CoreListWidgetData } from "nextly/core-widget-data";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@admin/__tests__/utils";
import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import {
  CardHeightContext,
  CardTierContext,
} from "@admin/components/features/widgets/frame/tier";

import { ContentTable, type ContentTableProps } from "./ContentTable";

// The server's answer about what the reader may do: by default arrived; a case holds it back or
// fails it.
const answer = vi.hoisted(() => ({
  content: { isLoading: false, hasAnswer: true, error: null as Error | null },
  retry: vi.fn(),
}));

// The lists the Content panel and the Content page draw, which decide the types the card shows
// and counts. By default every row a test draws is listed; a test names them to leave one out.
const lists = vi.hoisted(() => ({
  collections: [] as string[],
  singles: [] as string[],
  arrived: true,
  /** Which list's read failed, if one did. */
  failed: undefined as "collections" | "singles" | undefined,
  retryCollections: vi.fn(),
  retrySingles: vi.fn(),
}));
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useEveryListedCollection: () => ({
    items: lists.collections.map(name => ({ name })),
    isLoading: !lists.arrived && lists.failed !== "collections",
    error: lists.failed === "collections" ? new Error("offline") : null,
    retry: lists.retryCollections,
  }),
  useSidebarSingleList: () => ({
    items: lists.singles.map(slug => ({ slug })),
    isLoading: !lists.arrived && lists.failed !== "singles",
    isComplete: lists.arrived && lists.failed !== "singles",
    hasArrived: lists.arrived && lists.failed !== "singles",
    error: lists.failed === "singles" ? new Error("offline") : null,
    retry: lists.retrySingles,
    isPinned: () => false,
    togglePin: () => undefined,
  }),
}));

// What the admin's one "open this document" rule reads for a Single's row:
// every Single's fields, the published views, and whether the reader may
// update it. One Single's main field is a page layout; the others are not
// known here, so they open as their forms.
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEverySingle: () => ({
    data: [
      {
        slug: "landing",
        fields: [
          { name: "title", type: "text" },
          { name: "layout", type: "blocks" },
        ],
      },
    ],
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const original = await importOriginal<{
    useBranding: () => Record<string, unknown>;
  }>();
  return {
    ...original,
    useBranding: () => ({
      ...original.useBranding(),
      plugins: [
        {
          name: "@acme/builder",
          documentViews: [
            {
              fieldType: "blocks",
              path: "builder",
              component: "@acme/builder#View",
              opensFirst: "mainField",
            },
          ],
        },
      ],
    }),
  };
});
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const original = await importOriginal<{
    useCurrentUserPermissions: () => Record<string, unknown>;
  }>();
  return {
    ...original,
    useCurrentUserPermissions: () => ({
      ...original.useCurrentUserPermissions(),
      canAccessCollection: () => true,
      // The server's answer about what the reader may do, which the lists are filtered through.
      content: answer.content,
      retry: answer.retry,
    }),
  };
});

/** One row of the card's data, as JSON carries it. */
type Row = CoreListWidgetData["items"][number];

/**
 * A row as JSON carries it, from fields a case may leave `undefined`: such a
 * field is not there at all, as the browser receives it.
 */
function fields(given: Record<string, Row[string] | undefined>): Row {
  return Object.fromEntries(
    Object.entries(given).filter(
      (entry): entry is [string, Row[string]] => entry[1] !== undefined
    )
  );
}

/** One collection's row as `system:content` answers it. */
function collectionRow(
  slug: string,
  overrides: Record<string, Row[string] | undefined> = {}
): Row {
  return fields({
    kind: "collection",
    slug,
    label: slug.charAt(0).toUpperCase() + slug.slice(1),
    group: null,
    count: 9,
    draft: 2,
    canCreate: true,
    updatedAt: "2026-10-29T10:00:00.000Z",
    userId: "user-1",
    userName: "Ana",
    actorType: "user",
    identityErasedAt: null,
    ...overrides,
  });
}

/** One Single's row: no counts, no create decision, and one the reader may update. */
const HOME = {
  kind: "single",
  slug: "home",
  label: "Home",
  group: null,
  canUpdate: true,
  updatedAt: "2026-10-29T09:00:00.000Z",
  userId: "user-2",
  userName: "Ben",
  actorType: "user",
  identityErasedAt: null,
};

function draw(
  items: readonly Row[],
  {
    tier = "large",
    total,
    totalByKind,
    h,
    settings = {},
    listed,
    arrived = true,
    failed,
  }: {
    tier?: SizeTier;
    total?: number;
    totalByKind?: Record<string, number>;
    h?: number;
    settings?: Record<string, unknown>;
    /** The slugs the Content lists hold; every row drawn when left out. */
    listed?: { collections: string[]; singles: string[] };
    /** Whether the Content lists have arrived yet. */
    arrived?: boolean;
    /** Which list's read failed, if one did. */
    failed?: "collections" | "singles";
  } = {}
) {
  const slugsOf = (kind: string) =>
    items.flatMap(item =>
      item.kind === kind && typeof item.slug === "string" ? [item.slug] : []
    );
  lists.collections = listed?.collections ?? slugsOf("collection");
  lists.singles = listed?.singles ?? slugsOf("single");
  lists.arrived = arrived;
  lists.failed = failed;
  const props: ContentTableProps = {
    widgetId: "core/content-table",
    placementId: "core/content-table",
    settings,
    size: { w: 12, h: h ?? 4, tier },
    refreshing: false,
    retry: () => undefined,
    data: {
      items,
      ...(total === undefined ? {} : { total }),
      ...(totalByKind === undefined ? {} : { totalByKind }),
    },
  };
  return render(
    <CardTierContext.Provider value={tier}>
      <CardHeightContext.Provider value={h}>
        {inFrame(<ContentTable {...props} />, "Content")}
      </CardHeightContext.Provider>
    </CardTierContext.Provider>
  );
}

/** `n` collections' rows, in the order the answer gives them. */
const collectionRows = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    collectionRow(`c${String(i).padStart(2, "0")}`)
  );

/**
 * Every element measured `width` px wide, as a card's body is once drawn; jsdom measures nothing.
 * The card's tier is still the one each case provides, which wins over a measured one.
 */
function bodyWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width, height: 40 })
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  answer.content = { isLoading: false, hasAnswer: true, error: null };
});

/** Lists holding `collections` collections and `singles` Singles, by made-up slugs. */
function listedOf(collections: number, singles: number) {
  return {
    collections: Array.from({ length: collections }, (_, i) => `c${i}`),
    singles: Array.from({ length: singles }, (_, i) => `s${i}`),
  };
}

const rows = () => screen.getAllByTestId("content-table-row");
const rowOf = (label: string) =>
  rows().find(row => within(row).queryByRole("link", { name: label }))!;

describe("the Content table", () => {
  it("heads its columns in order: Name, Entries, Drafts, Updated, then the action", () => {
    draw([collectionRow("posts")]);
    const headings = within(screen.getByTestId("content-table"))
      .getAllByRole("columnheader")
      .map(heading => heading.textContent);
    // "Name", not "Collection": a Single's row sits under it too.
    expect(headings).toEqual([
      "Name",
      "Entries",
      "Drafts",
      "Updated",
      "Actions",
    ]);
  });

  it("draws a collection's row: its list, its entries, its drafts and a + to a new entry", () => {
    draw([collectionRow("posts")]);
    const row = rowOf("Posts");
    expect(within(row).getByRole("link", { name: "Posts" })).toHaveAttribute(
      "href",
      "/admin/collections/posts"
    );
    const cells = within(row).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("9");
    // The drafts open the list under its own Draft filter, the rule they were counted by.
    expect(
      within(row).getByRole("link", { name: "2 drafts in Posts" })
    ).toHaveAttribute("href", "/admin/collections/posts?status=draft");
    expect(
      within(row).getByRole("link", { name: "New entry in Posts" })
    ).toHaveAttribute("href", "/admin/collections/posts/create");
  });

  it("draws + only on the rows the reader may create in", () => {
    draw([
      collectionRow("posts"),
      collectionRow("tags", { canCreate: false }),
      // A row whose answer says nothing about creating is a refusal, not a guess.
      collectionRow("pages", { canCreate: undefined }),
    ]);
    expect(
      screen
        .getAllByRole("link", { name: /^New entry in / })
        .map(link => link.getAttribute("aria-label"))
    ).toEqual(["New entry in Posts"]);
  });

  it("draws a Single's row with Single in place of the counts and Edit in place of +", () => {
    draw([collectionRow("posts"), HOME]);
    const row = rowOf("Home");
    const cells = within(row).getAllByRole("cell");
    // The label, "Single" across both count columns, Updated, and the action.
    expect(cells).toHaveLength(4);
    expect(cells[1]).toHaveTextContent(/^Single$/);
    expect(cells[1]).toHaveAttribute("colspan", "2");
    // 🔴 Centred across both count columns, not set right where it reads as a Drafts value.
    expect(cells[1]).toHaveClass("text-center");
    expect(cells[1]).not.toHaveClass("text-right");
    expect(
      within(row).getByRole("link", { name: "Edit Home" })
    ).toHaveAttribute("href", "/admin/singles/home");
    expect(
      within(row).queryByRole("link", { name: /^New entry/ })
    ).not.toBeInTheDocument();
  });

  it("opens a Single whose main field is a page layout where the sidebar does, by the admin's one rule", () => {
    draw([{ ...HOME, slug: "landing", label: "Landing" }]);
    const row = rowOf("Landing");
    const builder = "/admin/singles/landing/builder?field=layout";
    expect(within(row).getByRole("link", { name: "Landing" })).toHaveAttribute(
      "href",
      builder
    );
    expect(
      within(row).getByRole("link", { name: "Edit Landing" })
    ).toHaveAttribute("href", builder);
  });

  it("names one draft in the singular, in the table and stacked", () => {
    draw([collectionRow("posts", { draft: 1 })]);
    expect(
      within(rowOf("Posts")).getByRole("link", { name: "1 draft in Posts" })
    ).toHaveAttribute("href", "/admin/collections/posts?status=draft");
    cleanup();

    draw([collectionRow("posts", { draft: 1 })], { tier: "small" });
    const details = within(rowOf("Posts")).getByTestId("content-row-details");
    expect(details).toHaveTextContent(/^9 entries · 1 draft · \S/);
    expect(
      within(details).getByRole("link", { name: "1 draft in Posts" })
    ).toBeInTheDocument();
  });

  it("shows — for drafts in a collection without the Draft / Published lifecycle", () => {
    draw([collectionRow("tags", { draft: null })]);
    const drafts = within(rowOf("Tags")).getAllByRole("cell")[2]!;
    expect(drafts).toHaveTextContent("—");
    expect(within(drafts).queryByRole("link")).not.toBeInTheDocument();
  });

  it("draws a zero muted and never as a count, and an empty collection's whole row muted", () => {
    draw([
      collectionRow("posts", { draft: 0 }),
      collectionRow("authors", { count: 0, draft: 0 }),
    ]);
    const posts = within(rowOf("Posts")).getAllByRole("cell");
    // A count is drawn at the count's weight; a zero is not.
    expect(posts[1]?.querySelector("[data-zero]")).toBeNull();
    expect(posts[1]?.firstElementChild).toHaveClass("font-medium");
    expect(posts[2]?.querySelector("[data-zero]")).toHaveClass(
      "text-muted-foreground"
    );
    expect(posts[2]?.querySelector("[data-zero]")).not.toHaveClass(
      "font-medium"
    );
    // A zero is not a link to an empty list.
    expect(within(posts[2]!).queryByRole("link")).not.toBeInTheDocument();
    const authors = rowOf("Authors");
    expect(authors).toHaveAttribute("data-empty", "true");
    expect(rowOf("Posts")).not.toHaveAttribute("data-empty");
    expect(within(authors).getByRole("link", { name: "Authors" })).toHaveClass(
      "text-muted-foreground"
    );
  });

  it("shows when each was last updated, with who saved it on hover, and — only where there is no date", () => {
    draw([
      collectionRow("posts"),
      collectionRow("tags", { updatedAt: undefined, userId: undefined }),
      // A date nobody is named for, as a Single saved before the trail holds.
      fields({
        ...HOME,
        updatedAt: "2024-01-05T08:00:00.000Z",
        userId: undefined,
      }),
    ]);
    const time = within(rowOf("Posts")).getByText(/ago|just now|Oct/);
    expect(time).toHaveAttribute("datetime", "2026-10-29T10:00:00.000Z");
    expect(time.getAttribute("title")).toMatch(/^Saved by Ana, /);
    expect(within(rowOf("Tags")).getAllByRole("cell")[3]).toHaveTextContent(
      "—"
    );
    // 🔴 The date stands without a name.
    const home = rowOf("Home").querySelector("time");
    expect(home).toHaveAttribute("datetime", "2024-01-05T08:00:00.000Z");
    expect(home?.getAttribute("title")).not.toMatch(/^Saved by/);
  });

  it("keeps the order the answer gives", () => {
    draw([collectionRow("tags"), HOME, collectionRow("posts")]);
    expect(
      rows().map(row => within(row).getAllByRole("link")[0]?.textContent)
    ).toEqual(["Tags", "Home", "Posts"]);
  });

  // A card six columns wide is medium; twelve columns wide is large.
  it.each(["medium", "large"] as const)(
    "draws its Number of entries at the %s tier, whatever its height",
    tier => {
      // Its `load` asked ten, and one more that says more exist. 🔴 Counted by its height, the
      // card two rows high drew none and the one eight rows high ten.
      for (const h of [2, 8]) {
        const { unmount } = draw(collectionRows(11), {
          tier,
          h,
          total: 14,
          settings: { limit: 10 },
        });
        expect(rows(), `${tier} at h ${h}`).toHaveLength(10);
        unmount();
      }
    }
  );

  it("draws twenty rows for a Number of entries of twenty", () => {
    draw(collectionRows(21), { settings: { limit: 20 }, total: 30 });
    expect(rows()).toHaveLength(20);
  });

  it("names what the last change was on hover, from the change the answer names", () => {
    draw([
      collectionRow("posts", { userName: "Ben", event: "published" }),
      // An event this build does not know reads as a save, never as nothing.
      collectionRow("tags", { event: "archived" }),
    ]);
    expect(rowOf("Posts").querySelector("time")?.getAttribute("title")).toMatch(
      /^Published by Ben, /
    );
    expect(rowOf("Tags").querySelector("time")?.getAttribute("title")).toMatch(
      /^Saved by Ana, /
    );
  });

  it("offers View, not Edit, on a Single the reader may read and not update, to the same page", () => {
    draw([
      HOME,
      { ...HOME, slug: "about", label: "About", canUpdate: false },
      // A row whose answer says nothing about updating is a refusal, not a guess.
      fields({ ...HOME, slug: "terms", label: "Terms", canUpdate: undefined }),
    ]);
    expect(
      within(rowOf("Home")).getByRole("link", { name: "Edit Home" })
    ).toHaveAttribute("href", "/admin/singles/home");
    // 🔴 It opens read-only for this reader, so it is not offered as an edit.
    const about = rowOf("About");
    expect(
      within(about).queryByRole("link", { name: /^Edit/ })
    ).not.toBeInTheDocument();
    expect(
      within(about).getByRole("link", { name: "View About" })
    ).toHaveAttribute("href", "/admin/singles/about");
    expect(
      within(about).getByRole("link", { name: "View About" })
    ).toHaveTextContent("View");
    expect(
      within(rowOf("Terms")).getByRole("link", { name: "View Terms" })
    ).toBeInTheDocument();
  });

  it("says in its subtitle how many collections and Singles the reader may see", () => {
    draw([collectionRow("posts"), HOME], {
      total: 13,
      listed: listedOf(8, 5),
    });
    expect(screen.getByTestId("widget-card-subtitle")).toHaveTextContent(
      /^8 collections · 5 Singles$/
    );
  });

  it.each([
    [{ collection: 1, single: 0 }, "1 collection"],
    [{ collection: 0, single: 1 }, "1 Single"],
    [{ collection: 3, single: 0 }, "3 collections"],
  ])("writes %o as %s", (counts, said) => {
    draw([collectionRow("posts")], {
      listed: listedOf(counts.collection, counts.single),
    });
    expect(screen.getByTestId("widget-card-subtitle")).toHaveTextContent(
      new RegExp(`^${said}$`)
    );
  });

  it("draws and counts only the types the Content lists hold, never a plugin's internal collection", () => {
    draw([collectionRow("posts"), collectionRow("form-uploads"), HOME], {
      listed: { collections: ["posts"], singles: [String(HOME.slug)] },
    });
    expect(rowOf("Posts")).toBeInTheDocument();
    expect(screen.queryByText("Form-uploads")).not.toBeInTheDocument();
    expect(rows()).toHaveLength(2);
    expect(screen.getByTestId("widget-card-subtitle")).toHaveTextContent(
      /^1 collection · 1 Single$/
    );
  });

  it("draws its loading state, not its rows or its empty state, until the Content lists have arrived", () => {
    draw([collectionRow("posts")], { arrived: false });
    expect(screen.queryAllByTestId("content-table-row")).toEqual([]);
    expect(screen.queryByText("No content to show")).toBeNull();
  });

  it.each(["collections", "singles"] as const)(
    "says it could not read the content types, with Retry, when the %s read fails",
    failed => {
      lists.retryCollections.mockClear();
      lists.retrySingles.mockClear();
      draw([collectionRow("posts"), HOME], { failed });
      // Neither a spinner that never ends nor rows and a count of none.
      expect(screen.queryAllByTestId("content-table-row")).toEqual([]);
      expect(
        screen.queryByTestId("widget-card-subtitle")?.textContent ?? ""
      ).not.toMatch(/collection|Single/);
      expect(
        screen.getByText("We couldn't read your content types just now.")
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /retry/i }));
      // Only the read that failed is asked again.
      expect(lists.retryCollections).toHaveBeenCalledTimes(
        failed === "collections" ? 1 : 0
      );
      expect(lists.retrySingles).toHaveBeenCalledTimes(
        failed === "singles" ? 1 : 0
      );
    }
  );

  it("draws its loading state, not its empty state, while the answer about what the reader may do is still out", () => {
    answer.content = { isLoading: true, hasAnswer: false, error: null };
    draw([collectionRow("posts")], {
      listed: { collections: [], singles: [] },
    });
    expect(screen.queryByText("No content to show")).toBeNull();
    expect(screen.queryAllByTestId("content-table-row")).toEqual([]);
  });

  it("says it could not read the content types, with Retry that asks for the answer again, when that answer fails", () => {
    answer.retry.mockClear();
    answer.content = {
      isLoading: false,
      hasAnswer: false,
      error: new Error("offline"),
    };
    draw([collectionRow("posts")], {
      listed: { collections: [], singles: [] },
    });
    expect(screen.queryByText("No content to show")).toBeNull();
    expect(
      screen.getByText("We couldn't read your content types just now.")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(answer.retry).toHaveBeenCalledTimes(1);
  });

  it("draws five rows until its reader sets a number, and nothing under them: no footer, no count, no link to all", () => {
    draw([HOME, ...collectionRows(10)], {
      tier: "medium",
      h: 4,
      total: 14,
    });
    // 🔴 Rows past its number are cut, with nothing said under them.
    expect(rows()).toHaveLength(5);
    expect(screen.queryByText(/more/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /^View all|^Show all/ })
    ).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole("link")
        .filter(link => link.getAttribute("href") === "/admin/collections")
    ).toEqual([]);
  });

  describe("at a card's width", () => {
    it.each(["medium", "large"] as const)(
      "draws the table at the %s tier, its rows in the default density's height",
      tier => {
        draw(collectionRows(5), { tier, h: 4 });
        expect(screen.getByTestId("content-table")).toBeInTheDocument();
        expect(screen.queryByTestId("content-list")).not.toBeInTheDocument();
        // Every row 52 px tall, the height the frame's skeleton holds each row's place at.
        expect(rows()).toHaveLength(5);
        for (const row of rows()) expect(row).toHaveClass("h-13");
      }
    );

    it("keeps every column on a medium card wide enough for them", () => {
      // The default half-width card at 1440: 516 px, its body 482.
      bodyWidth(482);
      draw([collectionRow("posts"), HOME], { tier: "medium" });
      const table = screen.getByTestId("content-table");
      expect(table).not.toHaveAttribute("data-narrow");
      expect(
        within(table)
          .getAllByRole("columnheader")
          .map(h => h.textContent)
      ).toEqual(["Name", "Entries", "Drafts", "Updated", "Actions"]);
    });

    it("on a narrow medium card keeps every column, the + as a smaller icon, and draws Updated short", () => {
      // A card on a 390 px phone: 342 px, its body 308.
      bodyWidth(308);
      draw(
        [
          collectionRow("posts", { singularLabel: "Post" }),
          // An answer that names no singular: the label stands in.
          collectionRow("tags"),
          HOME,
        ],
        { tier: "medium" }
      );
      const table = screen.getByTestId("content-table");
      expect(table).toHaveAttribute("data-narrow", "true");
      expect(
        within(table)
          .getAllByRole("columnheader")
          .map(h => h.textContent)
      ).toEqual(["Name", "Entries", "Drafts", "Updated", "Actions"]);
      // 🔴 Creating stays on the row: the dashboard has nowhere else to start
      // a new entry, so a narrow card must not drop it.
      const create = within(rowOf("Posts")).getByRole("link", {
        name: "Create Post",
      });
      expect(create).toHaveAttribute("href", "/admin/collections/posts/create");
      expect(create).toHaveClass("size-6");
      // An icon alone: no words take the name's room.
      expect(create.textContent).toBe("");
      expect(
        within(rowOf("Tags")).getByRole("link", { name: "Create Tags" })
      ).toHaveAttribute("href", "/admin/collections/tags/create");
      expect(
        within(rowOf("Home")).getByRole("link", { name: "Edit Home" })
      ).toHaveAttribute("href", "/admin/singles/home");
      // "5m"-style, never "5m ago".
      const time = rowOf("Posts").querySelector("time");
      expect(time?.textContent).not.toMatch(/ago|just now/);
      expect(time?.getAttribute("title")).toMatch(/^Saved by Ana, /);
    });

    it("never narrows a large card, however it is measured", () => {
      bodyWidth(308);
      draw([collectionRow("posts")], { tier: "large" });
      expect(screen.getByTestId("content-table")).not.toHaveAttribute(
        "data-narrow"
      );
    });
  });

  describe("a small card, stacked", () => {
    it("draws each name on its own line, with the counts and Updated under it, and no columns", () => {
      draw(
        [
          collectionRow("posts"),
          collectionRow("tags", { draft: null, count: 1 }),
          HOME,
        ],
        { tier: "small" }
      );
      // 🔴 No table: the figures take no width from the names.
      expect(screen.queryByTestId("content-table")).not.toBeInTheDocument();
      expect(screen.queryAllByRole("columnheader")).toEqual([]);
      expect(screen.getByTestId("content-list")).toBeInTheDocument();

      const posts = rowOf("Posts");
      const details = within(posts).getByTestId("content-row-details");
      expect(details).toHaveTextContent(/^9 entries · 2 drafts · \S/);
      // The same links and action as the table's.
      expect(
        within(posts).getByRole("link", { name: "Posts" })
      ).toHaveAttribute("href", "/admin/collections/posts");
      expect(
        within(details).getByRole("link", { name: "2 drafts in Posts" })
      ).toHaveAttribute("href", "/admin/collections/posts?status=draft");
      expect(
        within(posts).getByRole("link", { name: "New entry in Posts" })
      ).toHaveAttribute("href", "/admin/collections/posts/create");
      expect(
        within(details)
          .getByText(/ago|just now|Oct/)
          .getAttribute("title")
      ).toMatch(/^Saved by Ana, /);

      // No drafts named for a collection without the lifecycle; one entry, singular.
      expect(
        within(rowOf("Tags")).getByTestId("content-row-details")
      ).toHaveTextContent(/^1 entry · \S/);

      // 🔴 A Single says "Single" in place of the counts, then its time.
      const home = within(rowOf("Home")).getByTestId("content-row-details");
      expect(home).toHaveTextContent(/^Single · \S/);
      expect(home).not.toHaveTextContent(/entr|draft/);
      expect(
        within(rowOf("Home")).getByRole("link", { name: "Edit Home" })
      ).toHaveAttribute("href", "/admin/singles/home");
    });

    it("keeps the table's order and mutes an empty collection's row", () => {
      draw(
        [
          collectionRow("tags"),
          HOME,
          collectionRow("authors", { count: 0, draft: 0 }),
        ],
        { tier: "small" }
      );
      expect(
        rows().map(row => within(row).getAllByRole("link")[0]?.textContent)
      ).toEqual(["Tags", "Home", "Authors"]);
      expect(rowOf("Authors")).toHaveAttribute("data-empty", "true");
      expect(
        within(rowOf("Authors")).getByRole("link", { name: "Authors" })
      ).toHaveClass("text-muted-foreground");
    });

    it("draws its Number of entries stacked, whatever its height", () => {
      // 🔴 Counted by its height, a card four rows high drew four.
      draw(collectionRows(11), {
        tier: "small",
        h: 4,
        settings: { limit: 10 },
      });
      expect(rows()).toHaveLength(10);
      for (const row of rows()) expect(row).toHaveClass("h-13");
    });
  });
});
