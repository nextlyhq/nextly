/**
 * The list screen of a collection removed from code: the notice naming it and
 * its next step, its entries still listed, and no control that would write —
 * no New, no row selection, no bulk or row Delete — for a caller who holds
 * every permission.
 *
 * The data hooks are replaced and the page itself is real.
 */

import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseApiError } from "@admin/lib/api/parseApiError";
import type { RemovedFromCodeState } from "@admin/types/removed-from-code";

import { renderWithProviders } from "../../../../../__tests__/utils";

type EntriesQuery = {
  data: unknown;
  isLoading: boolean;
  error: Error | null;
};

let entriesQuery: EntriesQuery;
let collection: Record<string, unknown>;
// What the list asked of its entries query, last render last.
let entriesAsked: Array<{ enabled?: boolean }>;

vi.mock("@admin/hooks/queries", () => ({
  useEntries: (options: { enabled?: boolean }) => {
    entriesAsked.push(options);
    return entriesQuery;
  },
  useBulkDeleteEntries: () => ({ mutate: vi.fn(), isPending: false }),
  useBulkUpdateEntries: () => ({ mutate: vi.fn(), isPending: false }),
}));
// The Content menu's headings, which the list's trail reads for the group it
// sits under; none here, so the trail starts at Content alone.
vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useContentMenu")
  >()),
  useContentMenuGroups: () => ({ data: undefined, isPending: false }),
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  // The sidebar's collections read, which the list's trail follows.
  useCollections: () => ({ data: undefined }),
  NAV_COLLECTIONS_PARAMS: {},
  // The list opens rows by its own copy of the collection.
  useEveryNavCollection: () => ({ data: undefined }),
  useCollection: () => ({ data: collection, isLoading: false }),
}));
// Every permission held: what is withheld below is withheld because the
// collection was removed from code, not for want of a grant.
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ enabled: false }),
}));
vi.mock("@admin/hooks/useSearchParams", () => ({
  useSearchParams: () => ({}),
}));
// The list place's contributions, as the server sent them: none unless a
// test sets them.
const branding = vi.hoisted(() => ({
  contributions: undefined as unknown,
  // What the server says of the reader: whether the Builder's lists open for them.
  workspace: {} as { showBuilder?: boolean; mayChangeSchema?: boolean },
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/context/providers/BrandingProvider")
    >();
  return {
    ...actual,
    useBranding: () => ({
      ...actual.useBranding(),
      contributions: branding.contributions,
      ...branding.workspace,
    }),
  };
});
// A known viewer, so the place draws what it was sent.
vi.mock("@admin/hooks/useDashboardUser", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useDashboardUser")>()),
  useDashboardUser: () => ({ user: { id: "u1" } }),
}));

import { registerComponent } from "@admin/lib/plugins/component-registry";

import { EntryList } from "../EntryList";

const REPLACED_LIST = "@acme/a/admin#ReplacedList";
registerComponent(REPLACED_LIST, () => (
  <div data-testid="replaced-list">a plugin's list</div>
));

const ONE_ENTRY = {
  items: [{ id: "e1", title: "About us", status: "published" }],
  meta: {
    total: 1,
    page: 1,
    limit: 25,
    totalPages: 1,
    hasNext: false,
    hasPrev: false,
  },
};

function pages(state?: RemovedFromCodeState): Record<string, unknown> {
  return {
    name: "pages",
    label: "Page",
    labels: { singular: "Page", plural: "Pages" },
    status: true,
    fields: [{ name: "title", type: "text" }],
    ...(state === undefined
      ? {}
      : { removedFromCode: true, removedFromCodeState: state }),
  };
}

beforeEach(() => {
  entriesQuery = { data: ONE_ENTRY, isLoading: false, error: null };
  entriesAsked = [];
  branding.contributions = undefined;
});

describe("EntryList for a collection removed from code", () => {
  it("names it, gives its step, and offers nothing that writes", () => {
    collection = pages({ state: "not-dropped" });
    renderWithProviders(<EntryList collectionSlug="pages" />);

    const notice = screen.getByTestId("removed-from-code-notice");
    expect(notice).toHaveTextContent(
      "“Pages” is no longer in the configuration"
    );
    expect(notice).toHaveTextContent(
      "To retire it, run npx nextly migrate:create retire_pages, then npx nextly migrate."
    );
    // The entry is still listed.
    expect(screen.getAllByText("About us").length).toBeGreaterThan(0);
    // Nothing that writes.
    expect(screen.queryByRole("button", { name: /new page/i })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("menuitem", { name: /delete/i })).toBeNull();
  });

  it("lists its entries where its stored List view is no longer in the component map", () => {
    // Its stored metadata still names the view it had while declared; the
    // regenerated map, which no longer declares it, does not register it.
    collection = {
      ...pages({ state: "not-dropped" }),
      admin: {
        components: {
          views: { List: { Component: "@acme/gone/admin#PagesList" } },
        },
      },
    };
    renderWithProviders(<EntryList collectionSlug="pages" />);

    expect(screen.getAllByText("About us").length).toBeGreaterThan(0);
  });

  it("keeps the notice where a plugin replaces the list itself", () => {
    collection = pages({ state: "not-dropped" });
    // As the server sends it: the replacement where the list was.
    branding.contributions = {
      "collection.list": {
        block: [
          { builtIn: "toolbar" },
          {
            plugin: "@acme/a",
            id: "acme-a.list",
            kind: "block",
            component: REPLACED_LIST,
            replaces: "table",
          },
        ],
      },
    };
    renderWithProviders(<EntryList collectionSlug="pages" />);

    expect(screen.getByTestId("replaced-list")).toBeTruthy();
    expect(screen.getByTestId("removed-from-code-notice")).toHaveTextContent(
      "“Pages” is no longer in the configuration"
    );
  });

  it("names the migration that retires it while that is pending", () => {
    collection = pages({
      state: "drop-pending",
      migration: "20261027_120000_drop_pages.sql",
    });
    renderWithProviders(<EntryList collectionSlug="pages" />);
    expect(screen.getByTestId("removed-from-code-notice")).toHaveTextContent(
      "Run npx nextly migrate to apply 20261027_120000_drop_pages.sql."
    );
  });

  it("says a half-retired one was left part-retired, in place of the failed read", () => {
    collection = pages({ state: "half-retired" });
    entriesQuery = {
      data: undefined,
      isLoading: false,
      error: parseApiError(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: "Something went wrong.",
            requestId: "r1",
          },
        },
        500
      ),
    };
    renderWithProviders(<EntryList collectionSlug="pages" />);

    const notice = screen.getByTestId("removed-from-code-notice");
    expect(notice).toHaveTextContent("An earlier release left it part-retired");
    expect(notice).toHaveTextContent(
      "Run npx nextly prune, which lists what remains."
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/no pages yet/i)).toBeNull();
  });

  it("does not ask for a half-retired one's entries, whose table is gone", () => {
    // The read would only fail, after its retries, so the table's skeleton
    // would stand under the notice until then. It is not sent at all.
    collection = pages({ state: "half-retired" });
    entriesQuery = { data: undefined, isLoading: true, error: null };
    renderWithProviders(<EntryList collectionSlug="pages" />);

    expect(entriesAsked.at(-1)?.enabled).toBe(false);
    expect(screen.getByTestId("removed-from-code-notice")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByPlaceholderText(/search pages/i)).toBeNull();
  });

  it("does not ask for the entries of one whose table was lost, or that a stopped attempt dropped", () => {
    const migration = "20261027_120000_drop_pages.sql";
    for (const state of [
      { state: "table-lost" },
      { state: "retirement-unfinished", migration },
      { state: "attempt-stopped", migration, mainTablePresent: false },
    ] as const) {
      collection = pages(state);
      const { unmount } = renderWithProviders(
        <EntryList collectionSlug="pages" />
      );
      expect(entriesAsked.at(-1)?.enabled).toBe(false);
      unmount();
    }
  });

  it.each([
    [
      "the Collections list for a reader who may change the schema",
      { showBuilder: true, mayChangeSchema: true },
      "← Back to Collections",
      "/admin/builder/collections",
    ],
    [
      "the Dashboard for anyone else, whom that list refuses",
      { showBuilder: true, mayChangeSchema: false },
      "← Back to Dashboard",
      "/admin",
    ],
  ])(
    "leads back to %s, where the table is gone",
    (_to, workspace, name, href) => {
      branding.workspace = workspace;
      collection = pages({ state: "table-lost" });
      renderWithProviders(<EntryList collectionSlug="pages" />);
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    }
  );

  it("gives no way back beside a list it can show", () => {
    branding.workspace = { showBuilder: true, mayChangeSchema: true };
    collection = pages({ state: "not-dropped" });
    renderWithProviders(<EntryList collectionSlug="pages" />);
    expect(screen.queryByRole("link", { name: /back to/i })).toBeNull();
  });

  it("still asks for the entries of one whose table exists", () => {
    collection = pages({ state: "not-dropped" });
    renderWithProviders(<EntryList collectionSlug="pages" />);

    expect(entriesAsked.at(-1)?.enabled).not.toBe(false);
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("is the same list as before for a declared collection", () => {
    // The control: the same page, unmarked, offers New and selection.
    collection = pages();
    renderWithProviders(<EntryList collectionSlug="pages" />);
    expect(screen.queryByTestId("removed-from-code-notice")).toBeNull();
    expect(
      screen.getByRole("button", { name: /new page/i })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
    expect(
      within(screen.getByRole("table")).getByText("About us")
    ).toBeInTheDocument();
  });
});
