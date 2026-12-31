// @vitest-environment jsdom
/**
 * The Schema Builder's collections list offers "Delete selected" for the
 * collections a person selects, by the rule its screens open on: one who may
 * change the schema (`mayChangeSchema`, as `SchemaChangeGuard` reads it).
 *
 * The bulk-action bar it shares with the entry lists offers Delete on an entry
 * permission, which names a collection. The collections list names none, so
 * the bar asked about `delete-` alone, which nobody holds, and never offered
 * it: a bulk delete of collections could not be started from the list. The
 * control: one who may not change the schema is offered none.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type { ApiCollection } from "@admin/types/entities";

import CollectionTable from "../CollectionTable";

const { fetchCollections, branding } = vi.hoisted(() => ({
  fetchCollections: vi.fn(),
  /** Whether the reader may change the schema, as the branding answers it. */
  branding: { mayChangeSchema: true as boolean | undefined },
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

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/context/providers/BrandingProvider")
    >();
  return {
    ...actual,
    useBranding: () => ({ mayChangeSchema: branding.mayChangeSchema }),
  };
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

/** One page holding two of the site's collections, and no plugin's. */
function serveTwo(): void {
  const items = [collection(0), collection(1)];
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

/** The list with both collections selected, row by row; answers the bulk-action bar. */
async function bothSelected(): Promise<HTMLElement> {
  serveTwo();
  render(
    <TooltipProvider>
      <CollectionTable />
    </TooltipProvider>
  );
  const table = await screen.findByRole("table", {
    name: "Collections table",
  });
  await within(table).findByText("Collection 1");
  for (const box of within(table).getAllByRole("checkbox", {
    name: "Select row",
  })) {
    await userEvent.click(box);
  }
  const bar = await screen.findByRole("region", { name: "Bulk actions" });
  expect(bar.textContent).toContain("2 collections selected");
  return bar;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe("CollectionTable's bulk delete", () => {
  it("offers Delete selected for the selected collections to one who may change the schema", async () => {
    branding.mayChangeSchema = true;
    const bar = await bothSelected();
    expect(
      within(bar).queryByRole("button", { name: "Delete selected" })
    ).not.toBeNull();
  }, 30_000);

  it("offers no Delete selected to one who may not change the schema", async () => {
    branding.mayChangeSchema = false;
    const bar = await bothSelected();
    expect(
      within(bar).queryByRole("button", { name: "Delete selected" })
    ).toBeNull();
  }, 30_000);
});
