// @vitest-environment jsdom
/**
 * The collections list stops a selection at the most collections one delete
 * takes, and says so where it stops.
 *
 * The limit is the server's own number, `COLLECTION_DELETE_LIMIT` from
 * `nextly/config`, read here as the list reads it: a list that kept a second
 * number would select past the server's and offer a delete the server refuses
 * whole. A page of one more collection than the limit is served, and the
 * header's Select all is clicked.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import userEvent from "@testing-library/user-event";
import { COLLECTION_DELETE_LIMIT } from "nextly/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type { ApiCollection } from "@admin/types/entities";

import CollectionTable from "../CollectionTable";
import {
  COLLECTION_SELECTION_AT_LIMIT,
  COLLECTION_SELECTION_LIMIT_NOTICE,
} from "../collection-delete-limit-copy";

const { fetchCollections, warning } = vi.hoisted(() => ({
  fetchCollections: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@admin/services/collectionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/collectionApi")>();
  return {
    ...actual,
    collectionApi: { ...actual.collectionApi, fetchCollections },
  };
});

vi.mock("@admin/hooks/queries", () => ({
  collectionKeys: { lists: () => ["collections", "list"] },
  useDeleteCollection: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSelectedCollections: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

vi.mock("@admin/components/ui/toaster", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/components/ui/toaster")>();
  return { ...actual, toast: { ...actual.toast, warning } };
});

function collection(index: number): ApiCollection {
  return {
    id: `col_${String(index)}`,
    name: `c${String(index)}`,
    label: `Collection ${String(index)}`,
    tableName: `dc_c${String(index)}`,
    source: "ui",
    migrationStatus: "synced",
    locked: false,
    schemaDefinition: { fields: [] },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** One page holding `count` of the site's collections, and no plugin's. */
function serve(count: number): void {
  const items = Array.from({ length: count }, (_, index) => collection(index));
  fetchCollections.mockImplementation((_params: unknown, owner: unknown) => {
    const rows = owner === "plugins" ? [] : items;
    return Promise.resolve({
      items: rows,
      meta: {
        total: rows.length,
        page: 1,
        limit: rows.length,
        totalPages: rows.length > 0 ? 1 : 0,
        hasNext: false,
        hasPrev: false,
      },
    });
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe("CollectionTable's selection limit", () => {
  it("stops Select all at the server's limit and says so in the bar and the warning", async () => {
    serve(COLLECTION_DELETE_LIMIT + 1);
    render(
      <TooltipProvider>
        <CollectionTable />
      </TooltipProvider>
    );
    const table = await screen.findByRole("table", {
      name: "Collections table",
    });
    await within(table).findByText(
      `Collection ${String(COLLECTION_DELETE_LIMIT)}`
    );

    await userEvent.click(
      within(table).getByRole("checkbox", { name: "Select all" })
    );

    const bar = await screen.findByRole("region", { name: "Bulk actions" });
    expect(bar.textContent).toContain(
      `${String(COLLECTION_DELETE_LIMIT)} selected, ${COLLECTION_SELECTION_AT_LIMIT}`
    );
    expect(warning).toHaveBeenCalledWith(
      COLLECTION_SELECTION_LIMIT_NOTICE.title,
      undefined
    );
    // The words as the admin's owner chose them: the bar reads
    // "500 selected, the most you can delete at a time".
    expect(COLLECTION_SELECTION_LIMIT_NOTICE.title).toBe(
      "You can delete up to 500 collections at a time"
    );
    expect(COLLECTION_SELECTION_AT_LIMIT).toBe(
      "the most you can delete at a time"
    );
  }, 30_000);

  it("says nothing of the limit under it", async () => {
    serve(3);
    render(
      <TooltipProvider>
        <CollectionTable />
      </TooltipProvider>
    );
    const table = await screen.findByRole("table", {
      name: "Collections table",
    });
    await within(table).findByText("Collection 2");
    await userEvent.click(
      within(table).getByRole("checkbox", { name: "Select all" })
    );
    const bar = await screen.findByRole("region", { name: "Bulk actions" });
    expect(bar.textContent).toContain("3 collections selected");
    expect(bar.textContent).not.toContain(COLLECTION_SELECTION_AT_LIMIT);
    expect(warning).not.toHaveBeenCalled();
  });
});
