/**
 * A Content panel View as a page, from the server's rows: each row names its
 * document (a link to where it opens), where it lives and when, who edited or
 * saved it by the admin's one rule for an activity actor, and for Scheduled
 * what the release does and which release carries it (none for a document
 * scheduled alone). The pages are walked by the cursor each page hands back.
 * The server's read is stood in; the hook and the page are the real ones.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";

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

  it("says so when the View has nothing", async () => {
    api.get.mockResolvedValue(pageOf([]));
    render(<ContentViewList view="drafts" />);

    expect(await screen.findByText("No drafts.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
