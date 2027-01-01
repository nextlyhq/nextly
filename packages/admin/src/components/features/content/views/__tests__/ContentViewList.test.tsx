/**
 * A Content panel View as a page, from the server's rows: each row names its
 * document (a link to where it opens), where it lives and when, who edited or
 * saved it by the admin's one rule for an activity actor, and for Scheduled
 * what the release does and which release carries it (none for a document
 * scheduled alone). The pages are walked by the cursor each page hands back.
 * The server's read is stood in; the hook and the page are the real ones.
 */
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";

import { refreshAfterEntryChange } from "@admin/hooks/queries/entry-cache";
import type { ContentViewRow } from "@admin/services/contentViewsApi";

import { ContentViewList } from "../ContentViewList";

const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress:
    () =>
    (
      document: { kind: string; slug: string; id?: string },
      options?: { locale?: string }
    ) =>
      `/opens/${document.kind}/${document.slug}/${document.id ?? ""}${
        options?.locale ? `?locale=${options.locale}` : ""
      }`,
}));
vi.mock("@admin/hooks/queries/useContentTypeLabels", async importOriginal => ({
  ...(await importOriginal<object>()),
  useContentTypeLabels: () =>
    new Map([
      ["collection:posts", "Posts"],
      ["single:homepage", "Homepage"],
    ]),
}));
vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  useAdminDateFormatter: () => ({
    formatDate: (value: string) => `on ${value.slice(0, 10)}`,
  }),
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

afterEach(() => {
  api.get.mockReset();
});

const person = (userId: string, userName: string | null) => ({
  userId,
  actorType: "user",
  userName,
  identityErasedAt: null,
});

/** The server's page of `rows`, with the cursor to the next where there is one. */
const pageOf = (rows: ContentViewRow[], nextBefore?: string) => ({
  items: rows,
  meta: {
    total: rows.length,
    page: 1,
    limit: 25,
    totalPages: 1,
    hasNext: nextBefore !== undefined,
    hasPrev: false,
    ...(nextBefore === undefined ? {} : { nextBefore }),
  },
});

describe("ContentViewList", () => {
  it("lists each draft with a link to it, where it lives, who edited it last and when", async () => {
    api.get.mockResolvedValue(
      pageOf([
        {
          kind: "collection",
          slug: "posts",
          entryId: "e1",
          locale: null,
          title: "Spring launch",
          status: "draft",
          at: "2026-12-20T10:00:00.000Z",
          by: person("u-ana", "Ana"),
        },
        {
          kind: "single",
          slug: "homepage",
          entryId: "",
          locale: "fr",
          title: "Homepage",
          status: "draft",
          at: "2026-12-19T10:00:00.000Z",
          // An erased person is named as the activity feed names them.
          by: {
            userId: "u-gone-1234567",
            actorType: "user",
            userName: null,
            identityErasedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      ])
    );
    render(<ContentViewList view="drafts" />);

    expect(screen.getByRole("heading", { name: "Drafts" })).toBeInTheDocument();
    await screen.findByRole("link", { name: "Spring launch" });
    const table = screen.getByRole("table", { name: "Drafts" });
    const spring = within(table).getByRole("row", { name: /Spring launch/ });
    expect(
      within(spring).getByRole("link", { name: "Spring launch" })
    ).toHaveAttribute("href", "/opens/collection/posts/e1");
    expect(spring).toHaveTextContent("Posts");
    expect(spring).toHaveTextContent("Ana");
    expect(spring).toHaveTextContent("on 2026-12-20");
    const home = within(table).getByRole("row", { name: /Homepage/ });
    // In its own language, which the row names.
    expect(
      within(home).getByRole("link", { name: "Homepage" })
    ).toHaveAttribute("href", "/opens/single/homepage/?locale=fr");
    expect(home).toHaveTextContent("Homepage (fr)");
    expect(home).toHaveTextContent("[deleted user · u-gone-1]");
    expect(api.get).toHaveBeenCalledWith("/content-views/drafts?limit=25");
  });

  it("names the release that carries a scheduled change, and none for one scheduled alone", async () => {
    api.get.mockResolvedValue(
      pageOf([
        {
          kind: "collection",
          slug: "posts",
          entryId: "e1",
          locale: null,
          title: "Spring launch",
          at: "2026-12-24T09:00:00.000Z",
          action: "publish",
          release: { id: "r1", title: "Holiday launch" },
        },
        {
          kind: "collection",
          slug: "posts",
          entryId: "e2",
          locale: null,
          title: "Old offer",
          at: "2026-12-25T09:00:00.000Z",
          action: "unpublish",
          release: null,
        },
      ])
    );
    render(<ContentViewList view="scheduled" />);

    await screen.findByRole("link", { name: "Spring launch" });
    const table = screen.getByRole("table", { name: "Scheduled" });
    const spring = within(table).getByRole("row", { name: /Spring launch/ });
    expect(spring).toHaveTextContent("Publish");
    expect(
      within(spring).getByRole("link", { name: "Holiday launch" })
    ).toHaveAttribute("href", "/admin/releases/r1");
    const offer = within(table).getByRole("row", { name: /Old offer/ });
    expect(offer).toHaveTextContent("Unpublish");
    // Its Release cell is empty: no release is named for it, linked or not.
    const releaseColumn = within(table)
      .getAllByRole("columnheader")
      .findIndex(header => header.textContent === "Release");
    expect(
      within(offer).getAllByRole("cell")[releaseColumn]
    ).toBeEmptyDOMElement();
    expect(
      within(spring).getAllByRole("cell")[releaseColumn]
    ).toHaveTextContent("Holiday launch");
    // Scheduled names no person.
    expect(
      within(table).queryByRole("columnheader", { name: /by$/ })
    ).not.toBeInTheDocument();
  });

  it("walks to the next page from the cursor the page before handed back, and back again", async () => {
    const first = {
      kind: "collection" as const,
      slug: "posts",
      entryId: "e1",
      locale: null,
      title: "First",
      at: "2026-12-20T10:00:00.000Z",
      by: person("u-ana", "Ana"),
    };
    api.get.mockImplementation(path =>
      Promise.resolve(
        path.includes("before=")
          ? pageOf([{ ...first, entryId: "e2", title: "Second" }])
          : pageOf([first], "cursor-1")
      )
    );
    render(<ContentViewList view="recent" />);

    await screen.findByRole("link", { name: "First" });
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    await screen.findByRole("link", { name: "Second" });
    expect(api.get).toHaveBeenLastCalledWith(
      "/content-views/recent?limit=25&before=cursor-1"
    );
    // The last page: no cursor came back.
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByRole("link", { name: "First" });
  });

  it("says a read that failed failed, never that the View is empty", async () => {
    api.get.mockRejectedValue(new Error("offline"));
    render(<ContentViewList view="recent" />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText(/has been saved yet/)).not.toBeInTheDocument();
  });

  it("says a page is incomplete where part of it could not be read, with Try again, and never that the View is empty", async () => {
    const incomplete = (rows: ContentViewRow[]) => {
      const page = pageOf(rows);
      return { ...page, meta: { ...page.meta, incomplete: true as const } };
    };
    const draft: ContentViewRow = {
      kind: "collection",
      slug: "posts",
      entryId: "e1",
      locale: null,
      title: "Spring launch",
      status: "draft",
      at: "2026-12-20T10:00:00.000Z",
      by: person("u-ana", "Ana"),
    };
    // Nothing listed, and part of the View unread.
    api.get.mockResolvedValue(incomplete([]));
    render(<ContentViewList view="drafts" />);

    // 🔴 The note, never "No drafts.".
    const note = await screen.findByRole("alert");
    expect(note).toHaveTextContent(/couldn't be read/);
    expect(screen.queryByText("No drafts.")).not.toBeInTheDocument();

    // Try again reads the page again; this time it lists a draft and still
    // says part of it is missing, above its rows.
    const asked = api.get.mock.calls.length;
    api.get.mockResolvedValue(incomplete([draft]));
    await userEvent.click(
      within(note).getByRole("button", { name: "Try again" })
    );
    await screen.findByRole("link", { name: "Spring launch" });
    expect(api.get.mock.calls.length).toBeGreaterThan(asked);
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't be read/);
  });

  it("draws no incomplete note on a page read whole", async () => {
    api.get.mockResolvedValue(pageOf([]));
    render(<ContentViewList view="drafts" />);
    await screen.findByText("No drafts.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("draws placeholder rows while the View is read, never a header over no rows", async () => {
    let answer: (page: unknown) => void = () => {};
    api.get.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    render(<ContentViewList view="drafts" />);

    // 🔴 Still reading: announced as loading, and no table named for the
    // View yet, so the page never reads as an empty list.
    const loading = await screen.findByRole("status", {
      name: "Loading Drafts",
    });
    // The placeholder itself: eight body rows, each with a cell for every
    // column Drafts draws (title, collection, who edited, when).
    const [, placeholderBody] = within(loading).getAllByRole("rowgroup");
    const placeholderRows = within(placeholderBody!).getAllByRole("row");
    expect(placeholderRows).toHaveLength(8);
    for (const row of placeholderRows) {
      expect(within(row).getAllByRole("cell")).toHaveLength(4);
    }
    expect(
      screen.queryByRole("table", { name: "Drafts" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("No drafts.")).not.toBeInTheDocument();

    answer(
      pageOf([
        {
          kind: "collection",
          slug: "posts",
          entryId: "e1",
          locale: null,
          title: "Spring launch",
          at: "2026-12-20T10:00:00.000Z",
          by: person("u-ana", "Ana"),
        },
      ])
    );
    await screen.findByRole("link", { name: "Spring launch" });
    expect(screen.getByRole("table", { name: "Drafts" })).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading Drafts" })
    ).not.toBeInTheDocument();
  });

  it("says so when the View has nothing", async () => {
    api.get.mockResolvedValue(pageOf([]));
    render(<ContentViewList view="drafts" />);

    expect(await screen.findByText("No drafts.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("draws each schedule of a document as its own row, when two releases schedule it", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const scheduled = {
      kind: "collection" as const,
      slug: "posts",
      entryId: "e1",
      locale: null,
      title: "Twice",
      at: "2026-12-20T10:00:00.000Z",
    };
    api.get.mockResolvedValue(
      pageOf([
        {
          ...scheduled,
          action: "publish",
          release: { id: "r1", title: "Launch" },
          scheduleId: "m1",
        },
        {
          ...scheduled,
          action: "unpublish",
          release: { id: "r2", title: "Wind down" },
          scheduleId: "m2",
        },
      ])
    );
    render(<ContentViewList view="scheduled" />);

    const table = await screen.findByRole("table", { name: "Scheduled" });
    await within(table).findByText("Launch");
    expect(within(table).getAllByRole("row", { name: /Twice/ })).toHaveLength(
      2
    );
    expect(within(table).getByText("Wind down")).toBeInTheDocument();
    // 🔴 One key per schedule: React is never handed two rows under one.
    expect(
      errors.mock.calls.some(call =>
        String(call[0]).includes("two children with the same key")
      )
    ).toBe(false);
    errors.mockRestore();
  });

  it("keeps the pager on a page with no row the reader may open, so the pages past it are still reached", async () => {
    api.get.mockImplementation(path =>
      Promise.resolve(
        path.includes("before=")
          ? pageOf([
              {
                kind: "collection",
                slug: "posts",
                entryId: "e9",
                locale: null,
                title: "Past the window",
                at: "2026-12-20T10:00:00.000Z",
                by: person("u-ana", "Ana"),
              },
            ])
          : pageOf([], "cursor-1")
      )
    );
    render(<ContentViewList view="recent" />);

    // 🔴 Not "nothing saved yet": the server read past this window, and
    // more lies beyond it.
    expect(
      await screen.findByText("Nothing you can open on this page.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/has been saved yet/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("link", { name: "Past the window" });
    expect(screen.getByRole("button", { name: "Previous" })).not.toBeDisabled();
  });

  it("reads the page again after a write refreshes the dashboard, and each time it is opened", async () => {
    // Answers kept five minutes, as the admin's own client keeps them.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 5 * 60 * 1000 },
      },
    });
    api.get.mockResolvedValue(
      pageOf([
        {
          kind: "collection",
          slug: "posts",
          entryId: "e1",
          locale: null,
          title: "A draft",
          at: "2026-12-20T10:00:00.000Z",
          by: person("u-ana", "Ana"),
        },
      ])
    );
    const reads = () =>
      api.get.mock.calls.filter(([path]) =>
        path.startsWith("/content-views/drafts")
      ).length;
    const first = render(<ContentViewList view="drafts" />, { queryClient });
    await screen.findByRole("link", { name: "A draft" });
    expect(reads()).toBe(1);

    // An entry saved elsewhere refreshes what the dashboard reads, this page
    // among it.
    await refreshAfterEntryChange(queryClient, "posts", "e1");
    await waitFor(() => expect(reads()).toBe(2));

    // Opened again within the five minutes: read again, not the copy kept.
    first.unmount();
    render(<ContentViewList view="drafts" />, { queryClient });
    await screen.findByRole("link", { name: "A draft" });
    await waitFor(() => expect(reads()).toBe(3));
  });
});
