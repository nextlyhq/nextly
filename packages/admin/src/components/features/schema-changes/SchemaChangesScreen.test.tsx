// @vitest-environment jsdom
/**
 * The Schema changes screen says when a read failed, rows or none: with
 * nothing shown, the error stands in for the list; with rows shown, they stay
 * and the failure is said beside them, so a list that could not be refreshed
 * or extended never passes for a current, complete one.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useJournal } from "@admin/hooks/queries/useJournal";
import type { JournalRow } from "@admin/services/journalApi";

import { SchemaChangesScreen } from "./SchemaChangesScreen";

vi.mock("@admin/hooks/queries/useJournal", () => ({ useJournal: vi.fn() }));
vi.mock("./use-entity-names", () => ({
  useEntityNames: () => ({
    collection: (slug: string) => (slug === "posts" ? "Posts" : undefined),
    single: () => undefined,
  }),
}));
vi.mock("@admin/hooks/useNowTick", () => ({
  useNowTick: () => new Date("2026-12-08T12:00:00.000Z").getTime(),
}));
vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  formatDateWithAdminTimezone: (value: Date | string) =>
    new Date(value).toISOString(),
}));
// The trail is drawn by the admin's top bar; nothing here is about it.
vi.mock("@admin/components/shared", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/shared")>()),
  Breadcrumbs: () => null,
}));

const mockJournal = vi.mocked(useJournal);

const ROW: JournalRow = {
  id: "a",
  source: "ui",
  event: "ui_save",
  status: "success",
  scope: { kind: "collection", slug: "posts" },
  appliedBy: { kind: "person", name: "Sara", standing: "found" },
  startedAt: "2026-12-08T11:58:00.000Z",
  endedAt: "2026-12-08T11:58:00.199Z",
  durationMs: 199,
  errorCode: null,
  errorMessage: null,
};

const refetch = vi.fn();
const fetchNextPage = vi.fn();

/** The journal's read as the screen sees it, rows loaded unless told otherwise. */
function journal(state: {
  rows?: JournalRow[];
  isFetchNextPageError?: boolean;
  isRefetchError?: boolean;
  isLoadingError?: boolean;
  fetchStatus?: "idle" | "fetching" | "paused";
}): void {
  const rows = state.rows ?? [ROW];
  const fetchStatus = state.fetchStatus ?? "idle";
  const failed =
    state.isFetchNextPageError === true ||
    state.isRefetchError === true ||
    state.isLoadingError === true;
  mockJournal.mockReturnValue({
    data:
      state.isLoadingError === true
        ? undefined
        : { pages: [{ rows, hasMore: true }], pageParams: [undefined] },
    isPending: false,
    isError: failed,
    error: failed ? new Error("The journal could not be read") : null,
    isFetchNextPageError: state.isFetchNextPageError === true,
    isRefetchError: state.isRefetchError === true,
    isLoadingError: state.isLoadingError === true,
    hasNextPage: true,
    isFetchingNextPage: false,
    // A paused read (offline) is not fetching, as TanStack has it.
    fetchStatus,
    isFetching: fetchStatus === "fetching",
    isPaused: fetchStatus === "paused",
    isRefetching: false,
    fetchNextPage,
    refetch,
  } as unknown as ReturnType<typeof useJournal>);
}

describe("SchemaChangesScreen", () => {
  beforeEach(() => {
    refetch.mockReset();
    fetchNextPage.mockReset();
  });

  it("stands the error in for the list when no rows were read", () => {
    journal({ isLoadingError: true });

    render(<SchemaChangesScreen />);

    expect(screen.getByText("Couldn't load the schema changes")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Schema changes" })).toBeNull();
  });

  it("keeps the rows and says a failed Load more can be tried again", () => {
    journal({ isFetchNextPageError: true });

    render(<SchemaChangesScreen />);

    expect(screen.getByRole("list", { name: "Schema changes" })).toBeTruthy();
    expect(screen.getByText("Posts collection changed")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't load more schema changes. Use Load more to try again."
    );
    // The way to try again is the button the hint names.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("keeps the rows and says a failed refresh left them possibly out of date", () => {
    journal({ isRefetchError: true });

    render(<SchemaChangesScreen />);

    expect(screen.getByText("Posts collection changed")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't refresh the schema changes, so this list may be out of date."
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  // TanStack reads which fetch failed from the fetch now started: while one runs, or waits
  // paused for the network, after a failure, the flags name that one, so either notice would
  // name the wrong read.
  it.each([
    {
      failed: "Load more",
      isFetchNextPageError: true,
      fetchStatus: "fetching",
    },
    { failed: "refresh", isRefetchError: true, fetchStatus: "fetching" },
    { failed: "Load more", isFetchNextPageError: true, fetchStatus: "paused" },
    { failed: "refresh", isRefetchError: true, fetchStatus: "paused" },
  ] as const)(
    "says nothing of a failed $failed while another read is $fetchStatus",
    ({ fetchStatus, ...failure }) => {
      journal({ ...failure, fetchStatus });

      render(<SchemaChangesScreen />);

      expect(screen.getByText("Posts collection changed")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    }
  );

  it("says nothing failed when every read answered", () => {
    journal({});

    render(<SchemaChangesScreen />);

    expect(screen.getByText("Posts collection changed")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
