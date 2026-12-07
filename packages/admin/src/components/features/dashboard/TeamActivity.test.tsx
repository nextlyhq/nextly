/**
 * The dashboard's Team activity card, drawn from the rows its `load` read from
 * `system:activity`: its "Number of entries" of rows at every size, each
 * saying who did what to which entry in the event's own verb and leading to
 * what it is about, and its own empty state. The frame draws loading, no
 * permission and error before the component is reached, so those are the
 * frame's own tests.
 */
import type { SizeTier } from "@nextlyhq/ui/format";
import type { CoreListWidgetData } from "nextly/core-widget-data";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { parseActivityLogAddress } from "@admin/components/features/activity-log/activity-log-address";
import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import { CardTierContext } from "@admin/components/features/widgets/frame/tier";

import { TeamActivityCard, type TeamActivityCardProps } from "./TeamActivity";

// The grants the reader holds, and the AI status, set per case: no grant, and
// the status answered with AI on, by default. `asked` counts the status asks.
const reader = vi.hoisted(() => ({
  held: [] as string[],
  ai: { kind: "answered" } as
    | { kind: "pending" }
    | { kind: "answered"; reason?: string }
    | { kind: "failed" },
  asked: 0,
}));
// Only the grant check is the case's; the rest of the reader's access is the real hook's.
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      ...actual.useCurrentUserPermissions(),
      hasPermission: (slug: string) => reader.held.includes(slug),
    }),
  };
});
vi.mock("@admin/hooks/queries/useAIStatus", () => ({
  useAIStatus: () => {
    reader.asked += 1;
    const { ai } = reader;
    return {
      data: ai.kind === "answered" ? { reason: ai.reason } : undefined,
      isError: ai.kind === "failed",
    };
  },
}));
afterEach(() => {
  reader.held = [];
  reader.ai = { kind: "answered" };
  reader.asked = 0;
});

/** One row of the card's data, as JSON carries it. */
type Row = CoreListWidgetData["items"][number];

/** A row's field, as JSON carries it, or `undefined` for one it leaves out. */
type Field = Row[string] | undefined;

/** The collections the workspace payload publishes to the reader, as a test sets them. */
let mockBranding: { widgetSources?: unknown[] } = {};
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<object>()),
  useBranding: () => mockBranding,
}));
afterEach(() => {
  mockBranding = {};
});

/**
 * The screen as wide as `wide` says: whether the query for the whole phrase (Tailwind's `xl`,
 * 80rem) matches. The setup's stub matches nothing, so each test says which it means; the
 * cards below are drawn wide unless a test says otherwise.
 */
const setupMatchMedia = window.matchMedia;
function screenIsWide(wide: boolean) {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      ...setupMatchMedia(query),
      matches: wide && query === "(min-width: 80rem)",
    }) as MediaQueryList;
}
beforeEach(() => screenIsWide(true));
afterEach(() => {
  window.matchMedia = setupMatchMedia;
});

/**
 * One feed row as `system:activity` answers it, as JSON carries it: a field an
 * override leaves `undefined` is not there at all.
 */
function row(n: number, overrides: Record<string, Field> = {}): Row {
  const fields: Record<string, Field> = {
    id: `a${n}`,
    actorType: "user",
    userId: "u1",
    userName: "Ana",
    userEmail: "ana@example.test",
    action: "update",
    event: "saved",
    collection: "posts",
    entryId: `p${n}`,
    entryTitle: `Doc ${n}`,
    subjectKind: "collection",
    createdAt: "2026-10-22T12:00:00.000Z",
    count: 1,
    countAtLeast: false,
    identityErasedAt: null,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, Row[string]] => entry[1] !== undefined
    )
  );
}

function draw(
  items: readonly Row[],
  { limit, tier = "medium" }: { limit?: number; tier?: SizeTier } = {}
) {
  const full: TeamActivityCardProps = {
    widgetId: "core/team-activity",
    placementId: "card-1",
    settings: limit === undefined ? {} : { limit },
    size: { w: 6, h: 5, tier },
    refreshing: false,
    retry: () => undefined,
    data: { items },
  };
  return render(
    <CardTierContext.Provider value={tier}>
      {inFrame(<TeamActivityCard {...full} />, "Team activity")}
    </CardTierContext.Provider>
  );
}

/** The document each drawn row names, in order. */
const titles = () =>
  screen
    .queryAllByTestId("entity-row-title")
    .map(n => /Doc \d+/.exec(n.textContent ?? "")?.[0]);

/** Each drawn stacked row's title, meta line and spoken form, in order. */
const rowsSaid = () =>
  screen.getAllByTestId("entity-row").map(entry => ({
    title: within(entry).getByTestId("entity-row-title").textContent,
    meta: within(entry).queryByTestId("entity-row-meta")?.textContent,
    spoken: entry.querySelector(".sr-only")?.textContent,
  }));

/** A spoken form with its relative time, which depends on the clock, as "<when>". */
const withWhen = (spoken: string | undefined) =>
  spoken?.replace(/, posts, \S.*$/, ", posts, <when>");

/** An agent's row: through the command door, for Ana, approved on phone. */
const agentFields: Record<string, Field> = {
  agentName: "Claude Code",
  door: "command",
  approvedVia: "phone",
};

describe("the Team activity card", () => {
  it("uses the standard empty state when there is nothing to show", () => {
    draw([]);
    expect(screen.getByTestId("card-empty")).toHaveTextContent(
      "No activity yet"
    );
  });

  it("draws the rows its reader asked for, and no footer for a reader who may not open the Activity log", () => {
    // Asked for 3: its `load` asked 4, and the fourth is not drawn. This reader has no list to
    // open, and a footer holds a link, never a bare count.
    reader.held = ["read-posts"];
    const { unmount } = draw(
      [1, 2, 3, 4].map(n => row(n)),
      { limit: 3 }
    );
    expect(titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    expect(screen.queryByTestId("list-card-footer")).not.toBeInTheDocument();
    // Nor is it asked whether AI is on, which only View all needs.
    expect(reader.asked).toBe(0);
    unmount();

    // And an answer no longer than the rows drawn draws them all, and no footer either.
    draw(
      [1, 2, 3].map(n => row(n)),
      { limit: 3 }
    );
    expect(titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    expect(screen.queryByTestId("list-card-footer")).not.toBeInTheDocument();
  });

  it("offers a holder of “View activity log” View all, opening the log filtered to what the card shows", () => {
    reader.held = ["read-activity-log"];
    draw(
      [1, 2, 3, 4].map(n => row(n)),
      { limit: 3 }
    );
    expect(titles()).toEqual(["Doc 1", "Doc 2", "Doc 3"]);
    const footer = screen.getByTestId("list-card-footer");
    expect(footer).toHaveTextContent("View all (4+)");
    const opened = new URL(footer.getAttribute("href") ?? "", "http://x");
    expect(opened.pathname).toBe("/admin/settings/activity-log");
    expect(parseActivityLogAddress(opened.searchParams)).toMatchObject({
      types: ["content", "settings"],
      sources: ["people", "agents"],
    });
  });

  it("opens Source People alone from View all while AI is turned off for the site", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "answered", reason: "turned-off" };
    draw([1, 2].map(n => row(n)));
    const opened = new URL(
      screen.getByTestId("list-card-footer").getAttribute("href") ?? "",
      "http://x"
    );
    expect(parseActivityLogAddress(opened.searchParams)).toMatchObject({
      types: ["content", "settings"],
      sources: ["people"],
    });
  });

  it("draws no View all until the AI status has answered, the rows already there", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "pending" };
    draw([1, 2].map(n => row(n)));
    expect(titles()).toEqual(["Doc 1", "Doc 2"]);
    expect(screen.queryByTestId("list-card-footer")).not.toBeInTheDocument();
  });

  it("opens Source People alone from View all when the AI status can't be read", () => {
    reader.held = ["read-activity-log"];
    reader.ai = { kind: "failed" };
    draw([1, 2].map(n => row(n)));
    const opened = new URL(
      screen.getByTestId("list-card-footer").getAttribute("href") ?? "",
      "http://x"
    );
    expect(parseActivityLogAddress(opened.searchParams).sources).toEqual([
      "people",
    ]);
  });

  it("links each row to the entry or Single it is about, and a deletion to nothing", () => {
    draw([
      row(1),
      row(2, { subjectKind: "single", collection: "home" }),
      // Its subject is gone, so there is nothing to open.
      row(3, { action: "delete" }),
    ]);
    const hrefs = screen
      .getAllByTestId("entity-row-title")
      .map(title => title.closest("a")?.getAttribute("href"));
    expect(hrefs).toEqual([
      "/admin/collections/posts/p1",
      "/admin/singles/home",
      undefined,
    ]);
  });

  it("says what happened in the event's own verb, and a deletion leads nowhere", () => {
    draw(
      [
        row(1, { action: "create", event: "created" }),
        row(2, { event: "saved" }),
        row(3, { event: "published" }),
        row(4, { event: "unpublished" }),
        row(5, { action: "delete", event: "deleted" }),
      ],
      { limit: 10 }
    );
    const drawn = screen.getAllByTestId("entity-row-title");
    expect(drawn.map(title => title.textContent)).toEqual([
      "Ana created Doc 1",
      "Ana saved Doc 2",
      "Ana published Doc 3",
      "Ana unpublished Doc 4",
      "Ana deleted Doc 5",
    ]);
    // Every row but the deletion opens its entry.
    expect(drawn.map(title => title.closest("a") !== null)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it("says what an older server's row did by its action, when the row names no event", () => {
    draw([
      row(1, { event: undefined }),
      // An event outside the server's closed set is read as none, never drawn as a verb.
      row(2, { event: "archived" }),
    ]);
    expect(
      screen.getAllByTestId("entity-row-title").map(title => title.textContent)
    ).toEqual(["Ana updated Doc 1", "Ana updated Doc 2"]);
  });

  it.each([10, 20])(
    "draws %i rows of the one more its load read at every size, and no footer",
    limit => {
      // 🔴 Counted by its size, a small card drew three, and a medium one five.
      const read = Array.from({ length: limit + 1 }, (_, i) => row(i + 1));
      for (const tier of ["small", "medium", "large"] as const) {
        const { unmount } = draw(read, { limit, tier });
        // List rows below large, table rows at it.
        expect(
          [
            ...screen.queryAllByTestId("entity-row"),
            ...screen.queryAllByTestId("list-card-table-row"),
          ],
          tier
        ).toHaveLength(limit);
        expect(screen.queryAllByText(`Ana saved Doc ${limit}`)).not.toEqual([]);
        expect(screen.queryAllByText(`Ana saved Doc ${limit + 1}`)).toEqual([]);
        // The feed has no list to open, so however many more there are, no View all is drawn.
        expect(
          screen.queryByTestId("list-card-footer")
        ).not.toBeInTheDocument();
        expect(screen.queryByRole("link", { name: /^View all/ })).toBeNull();
        unmount();
      }
    }
  );

  it("draws every row when there are fewer than its number", () => {
    draw(
      [1, 2, 3, 4, 5, 6, 7].map(n => row(n)),
      { limit: 10, tier: "small" }
    );
    expect(titles()).toHaveLength(7);
    expect(screen.queryByTestId("list-card-footer")).not.toBeInTheDocument();
  });

  it("draws five until its reader sets a number", () => {
    draw([1, 2, 3, 4, 5, 6].map(n => row(n)));
    expect(titles()).toEqual(["Doc 1", "Doc 2", "Doc 3", "Doc 4", "Doc 5"]);
  });

  it("draws a run of saves with its count, and leaves out a row it cannot read", () => {
    draw([
      row(1, { count: 12 }),
      // No id: not a row this build can draw, so it is not drawn from guesses.
      row(2, { id: undefined }),
    ]);
    expect(titles()).toEqual(["Doc 1"]);
    // The count's own words: a bare /12/ also matches a relative time such as "12h ago".
    // Seen with its dot in the row's title, and heard with a comma in its spoken form.
    expect(screen.getByTestId("entity-row-title")).toHaveTextContent(
      "Ana saved Doc 1 · 12 times"
    );
    expect(screen.getByText("Ana saved Doc 1, 12 times")).toHaveClass(
      "sr-only"
    );
  });

  it("heads a Single's row by its label, with no collection beside it", () => {
    // A collection's entry names its collection on the meta line; a Single's row
    // has no collection, and drawing its slug there would name one that does not
    // exist. The collection row is the control.
    draw([
      row(1, {
        subjectKind: "single",
        collection: "site-settings",
        entryTitle: "Site Settings",
      }),
      row(2, { entryTitle: "Hello" }),
    ]);
    const [single, collection] = screen.getAllByTestId("entity-row");
    expect(single).toHaveTextContent("Site Settings");
    expect(single?.textContent).not.toContain("site-settings");
    expect(collection).toHaveTextContent("Hello");
    expect(
      within(collection!).getByTestId("entity-row-meta")
    ).toHaveTextContent("posts");
  });

  it("says a search of the email delivery log was one, naming no entry or collection", () => {
    draw([
      row(1, {
        action: "read",
        event: undefined,
        collection: "email-deliveries",
        entryId: null,
        entryTitle: null,
        subjectKind: undefined,
      }),
    ]);
    const [only] = screen.getAllByTestId("entity-row");
    expect(within(only!).getByTestId("entity-row-title")).toHaveTextContent(
      /^Ana searched email deliveries$/
    );
    expect(only).not.toHaveTextContent("email-deliveries");
    expect(within(only!).queryByRole("link")).toBeNull();
  });

  it("names an untitled entry's collection by the label it shows, in the title and the meta alike", () => {
    // 🔴 Relabelled on the meta line alone, one row would say "Ana saved blog_posts" over
    // "Blog Posts".
    mockBranding = {
      widgetSources: [
        {
          collection: "blog_posts",
          label: "Blog Posts",
          lifecycle: true,
          fields: [],
        },
      ],
    };
    draw([row(1, { collection: "blog_posts", entryTitle: null })]);
    const [only] = screen.getAllByTestId("entity-row");
    expect(within(only!).getByTestId("entity-row-title")).toHaveTextContent(
      "Ana saved an entry in Blog Posts"
    );
    expect(within(only!).getByTestId("entity-row-meta")).toHaveTextContent(
      "Blog Posts"
    );
    expect(only).not.toHaveTextContent("blog_posts");
  });

  it("leads an agent's row with the agent, and names who it acted for, the approval and the door under it", () => {
    draw([
      row(1, agentFields),
      row(2, { door: "local" }),
      row(3, {
        actorType: "system",
        userId: "deployment",
        userName: null,
        userEmail: null,
        door: "deploy",
        deploymentHost: "Vercel build",
        deploymentCommit: "3f2a1c9d8e7b",
      }),
      row(4),
      // A name with a comma of its own takes none after it: nothing was added.
      row(5, { userName: "Malik, Sara" }),
    ]);
    const said = screen
      .getAllByTestId("entity-row-title")
      .map(title => title.textContent);
    expect(said).toEqual([
      // The agent leads its own sentence at every width.
      "Claude Code saved Doc 1",
      // A person's own clauses stay in the title, closed with a comma, so the verb reads as
      // theirs.
      expect.stringContaining("Ana, from the command line, saved Doc 2"),
      // A deployment's own commas are inside its name.
      expect.stringContaining(
        "Deployment (Vercel build, commit 3f2a1c9) saved Doc 3"
      ),
      expect.stringContaining("Ana saved Doc 4"),
      expect.stringContaining("Malik, Sara saved Doc 5"),
    ]);
    // Under the agent's row: who it acted for, the approval, the door, then the collection.
    // Every other row keeps its clauses in the title: its meta line names the collection alone,
    // and a row that reads well as seen has no separate spoken form.
    const said2 = rowsSaid();
    expect(said2.map(r => r.meta)).toEqual([
      "for Ana · approved on phone · Command line · posts",
      "posts",
      "posts",
      "posts",
      "posts",
    ]);
    // The agent's row is heard as one sentence, clauses in place, then what its line adds.
    expect(said2.map(r => withWhen(r.spoken))).toEqual([
      "Claude Code, for Ana, approved on phone, saved Doc 1, Command line, posts, <when>",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("names each door an agent came through in words, and none the phrase already says", () => {
    draw(
      [
        row(1, { ...agentFields, door: "chat-app" }),
        row(2, { ...agentFields, door: "local" }),
        // A door this build has no word for is left unsaid, never shown as its code.
        row(3, { ...agentFields, door: "fax" }),
        row(4, { agentName: "Claude Code", door: null }),
      ],
      { limit: 10 }
    );
    expect(rowsSaid().map(r => r.meta)).toEqual([
      "for Ana · approved on phone · AI app · posts",
      "for Ana · from the command line · approved on phone · posts",
      "for Ana · approved on phone · posts",
      "for Ana · posts",
    ]);
  });

  it("says an agent acted with a key, without naming the key's door twice", () => {
    draw([
      row(1, {
        actorType: "apiKey",
        userId: "1a2b3c4d5e6f",
        userName: null,
        userEmail: null,
        agentName: "Cursor",
        door: "rest-key",
      }),
    ]);
    const [said] = rowsSaid();
    expect(said?.title).toBe("Cursor saved Doc 1");
    expect(said?.meta).toBe("with API key · 1a2b3c4d · posts");
  });

  it("says a refusal under the agent, where it was refused", () => {
    draw([
      row(1, {
        ...agentFields,
        approvedVia: "admin",
        approvalDecision: "refused",
      }),
    ]);
    const [said] = rowsSaid();
    expect(said?.title).toBe("Claude Code saved Doc 1");
    expect(said?.meta).toBe(
      "for Ana · refused in the admin · Command line · posts"
    );
  });

  it("keeps the person's avatar beside an agent's row, since the agent acted as them", () => {
    draw([row(1, agentFields)]);
    expect(screen.getByTestId("entity-row-leading")).toHaveTextContent(/^A$/);
  });

  describe("below the width that holds the whole phrase", () => {
    beforeEach(() => screenIsWide(false));

    it("keeps who acted in the title and moves how it arrived to the meta line, saying it all aloud", () => {
      draw([
        row(1, agentFields),
        row(2, { door: "local" }),
        row(3, {
          actorType: "system",
          userId: "deployment",
          userName: null,
          userEmail: null,
          door: "deploy",
          deploymentHost: "Vercel build",
          deploymentCommit: "3f2a1c9d8e7b",
          approvedVia: "admin",
        }),
        row(4),
      ]);
      const said = rowsSaid();
      expect(said.map(r => r.title)).toEqual([
        // The agent leads its own sentence; who it acted for goes beneath.
        expect.stringContaining("Claude Code saved Doc 1"),
        expect.stringContaining("Ana saved Doc 2"),
        expect.stringContaining(
          "Deployment (Vercel build, commit 3f2a1c9) saved Doc 3"
        ),
        expect.stringContaining("Ana saved Doc 4"),
      ]);
      expect(said.map(r => r.meta)).toEqual([
        // The same order as at every other width.
        "for Ana · approved on phone · Command line · posts",
        "from the command line · posts",
        "approved in the admin · posts",
        "posts",
      ]);
      // Heard as the whole sentence, clauses in place; a row with none reads well as seen.
      // Heard with the door, the collection and when after it, which the hidden row text would
      // have said.
      expect(said.map(r => withWhen(r.spoken))).toEqual([
        "Claude Code, for Ana, approved on phone, saved Doc 1, Command line, posts, <when>",
        "Ana, from the command line, saved Doc 2, posts, <when>",
        "Deployment (Vercel build, commit 3f2a1c9), approved in the admin, saved Doc 3, posts, <when>",
        undefined,
      ]);
    });

    it("says a run's count in the title and aloud, with the clauses heard in place", () => {
      draw([row(1, { door: "local", count: 3 })]);
      const [said] = rowsSaid();
      expect(said?.title).toContain("Ana saved Doc 1 · 3 times");
      expect(said?.meta).toBe("from the command line · posts");
      expect(said?.spoken).toMatch(
        /^Ana, from the command line, saved Doc 1, 3 times, posts, \S/
      );
    });
  });

  describe("in a large card's table", () => {
    /** Each table row's cells' text, in order. */
    const cellsSaid = () =>
      screen.getAllByTestId("list-card-table-row").map(tableRow =>
        within(tableRow)
          .getAllByRole("cell")
          .map(cell => cell.textContent)
      );

    it("keeps a person's whole phrase in the title, and draws no column for clauses", () => {
      draw([row(1, { door: "local", approvedVia: "admin" }), row(2)], {
        tier: "large",
      });
      expect(cellsSaid().map(cells => cells.slice(0, 2))).toEqual([
        [
          "AAna, from the command line, approved in the admin, saved Doc 1",
          "posts",
        ],
        ["AAna saved Doc 2", "posts"],
      ]);
      expect(
        screen.queryByRole("columnheader", { name: "How" })
      ).not.toBeInTheDocument();
    });

    it("leads an agent's row with the agent, and says who it acted for in the How column", () => {
      draw([row(1, agentFields), row(2, { door: "local" }), row(3)], {
        tier: "large",
      });
      expect(
        screen.getByRole("columnheader", { name: "How" })
      ).toBeInTheDocument();
      // One table says the clauses in one place: every row's go to the column.
      expect(cellsSaid().map(cells => cells.slice(0, 3))).toEqual([
        [
          "AClaude Code saved Doc 1",
          "for Ana · approved on phone · Command line",
          "posts",
        ],
        ["AAna saved Doc 2", "from the command line", "posts"],
        ["AAna saved Doc 3", "—", "posts"],
      ]);
      // A table's cells are read one by one, so each title is named by its own text, with no
      // spoken form saying the cells beside it again.
      expect(
        screen
          .getAllByTestId("list-card-table-row")
          .map(tableRow => within(tableRow).getByRole("link"))
          .map(link => link.getAttribute("aria-label"))
      ).toEqual([null, null, null]);
    });
  });

  describe("a deletion", () => {
    const titleOf = (items: readonly Row[]) => {
      draw(items, { limit: 10 });
      return screen
        .getAllByTestId("entity-row-title")
        .map(title => title.textContent);
    };
    const deletion = { action: "delete", event: "deleted" };

    it("names the entry it deleted when the row carries its title", () => {
      expect(
        titleOf([
          row(1, { ...deletion, entryTitle: "Spring launch announcement" }),
        ])
      ).toEqual(["Ana deleted Spring launch announcement"]);
    });

    it("says it deleted an entry in the collection when the row carries no title, never the collection itself", () => {
      // 🔴 "Ana deleted Blog Posts" reads as though the collection went. The server drops a
      // removed document's title and id, so this is how every deletion it redacts arrives.
      mockBranding = {
        widgetSources: [
          {
            collection: "blog_posts",
            label: "Blog Posts",
            lifecycle: true,
            fields: [],
          },
        ],
      };
      expect(
        titleOf([
          row(1, {
            ...deletion,
            collection: "blog_posts",
            entryId: null,
            entryTitle: null,
          }),
        ])
      ).toEqual(["Ana deleted an entry in Blog Posts"]);
    });

    it("names a Single by its label, and says a Single when the row carries none", () => {
      expect(
        titleOf([
          row(1, {
            ...deletion,
            subjectKind: "single",
            collection: "home",
            entryTitle: "Home",
          }),
          row(2, {
            ...deletion,
            subjectKind: "single",
            collection: "gone",
            entryTitle: null,
          }),
        ])
      ).toEqual(["Ana deleted Home", "Ana deleted a Single"]);
    });

    it("leaves a settings change named by its label, since it is about no entry", () => {
      // The control for the wording above: only an entry's row says "an entry in".
      expect(
        titleOf([
          row(1, {
            action: "update",
            event: undefined,
            subjectKind: "settings",
            collection: "email-providers",
            entryId: null,
            entryTitle: null,
          }),
        ])
      ).toEqual(["Ana updated email-providers"]);
    });
  });
});
