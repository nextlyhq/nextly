// @vitest-environment jsdom
/**
 * A bulk delete in the collections list takes exactly the collections its bar
 * counts, wherever each is by then: on another page, or hidden by a search.
 *
 * A selection outlives the page it was made on. The dialog and the delete used
 * to look the selected ids up among the rows on screen, so they took fewer than
 * the bar counted, and nothing at all while the rows were loading: the confirm
 * then sent no request and said nothing.
 *
 * The delete takes what can go. What stays is named in the dialog with why, and
 * stays selected; one that somebody else deleted is selected no more.
 *
 * The rows here are served by page and by search, as the server serves them,
 * and the delete is watched at the hook that sends it.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { ApiCollection } from "@admin/types/entities";

import CollectionTable from "../CollectionTable";

const {
  fetchCollections,
  fetchImpact,
  bulkDelete,
  inFlight,
  deleteOne,
  toastError,
  toastWarning,
} = vi.hoisted(() => ({
  /** Whether a bulk delete asked for stays running, as until the server answers. */
  inFlight: { stays: false },
  fetchCollections: vi.fn(),
  fetchImpact: vi.fn(),
  bulkDelete: vi.fn(),
  deleteOne: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock("@admin/services/collectionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/collectionApi")>();
  return {
    ...actual,
    fetchCollectionDeleteImpact: fetchImpact,
    collectionApi: { ...actual.collectionApi, fetchCollections },
  };
});

vi.mock("@admin/hooks/queries", async () => {
  const { useState } = await import("react");
  return {
    collectionKeys: { lists: () => ["collections", "list"] },
    useDeleteCollection: () => ({ mutate: deleteOne, isPending: false }),
    useDeleteSelectedCollections: () => {
      const [isPending, setPending] = useState(false);
      return {
        mutate: (...asked: unknown[]) => {
          if (inFlight.stays) setPending(true);
          bulkDelete(...asked);
        },
        isPending,
      };
    },
  };
});

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

vi.mock("@admin/components/ui", async importOriginal => {
  const actual = await importOriginal<typeof import("@admin/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, error: toastError, warning: toastWarning },
  };
});

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/context/providers/BrandingProvider")
    >();
  return { ...actual, useBranding: () => ({ mayChangeSchema: true }) };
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

/** The site's collections: two pages of ten. */
const SITE = Array.from({ length: 12 }, (_, index) => collection(index));

/** Serves the site's collections as the server does: by search, then by page. */
function serve(): void {
  fetchCollections.mockImplementation(
    (
      params: {
        pagination: { page: number; pageSize: number };
        filters?: { search?: string };
      },
      owner: unknown
    ) => {
      const search = params.filters?.search ?? "";
      const { page, pageSize } = params.pagination;
      const found =
        owner === "plugins"
          ? []
          : SITE.filter(row => search === "" || row.label === search);
      const totalPages = Math.ceil(found.length / pageSize);
      return Promise.resolve({
        items: found.slice(page * pageSize, (page + 1) * pageSize),
        meta: {
          total: found.length,
          page: page + 1,
          limit: pageSize,
          totalPages,
          hasNext: page + 1 < totalPages,
          hasPrev: page > 0,
        },
      });
    }
  );
}

const table = () => screen.findByRole("table", { name: "Collections table" });

/** Select the collection labelled `label`, once its row is on screen. */
async function select(label: string): Promise<void> {
  const row = (await within(await table()).findByText(label)).closest("tr");
  if (row === null) throw new Error(`${label} is in no row`);
  await userEvent.click(
    within(row).getByRole("checkbox", { name: "Select row" })
  );
}

const bar = () => screen.findByRole("region", { name: "Bulk actions" });

/** Press the bar's Delete; answers the dialog it opens. */
async function openDelete(): Promise<HTMLElement> {
  await userEvent.click(
    within(await bar()).getByRole("button", { name: "Delete selected" })
  );
  return screen.findByRole("dialog");
}

/** Press the dialog's confirm, once what else the delete takes is known. */
async function confirm(dialog: HTMLElement, name: string): Promise<void> {
  const button = within(dialog).getByRole("button", { name });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  await userEvent.click(button);
}

/** What the delete was asked to take. */
const asked = () =>
  bulkDelete.mock.calls.map(call =>
    (call[0] as { slug: string; id: string }[]).map(
      ({ slug, id }) => `${slug}:${id}`
    )
  );

type Answer = {
  message: string;
  items: { id: string; slug: string }[];
  errors: { id: string; outcome: string; message: string }[];
};
/** The server's answer to the next delete. */
const answers = (answer: Answer) =>
  bulkDelete.mockImplementation(
    (_selected: unknown, on: { onSuccess: (answer: Answer) => void }) =>
      on.onSuccess(answer)
  );

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  bulkDelete.mockReset();
  inFlight.stays = false;
  fetchImpact.mockResolvedValue([]);
  serve();
  render(
    <TooltipProvider>
      <CollectionTable />
    </TooltipProvider>
  );
});

describe("CollectionTable's bulk delete takes what its bar counts", () => {
  it("names and deletes a collection selected on another page with those on this one", async () => {
    await select("Collection 0");
    await userEvent.click(screen.getByRole("button", { name: /next page/i }));
    await select("Collection 11");
    expect((await bar()).textContent).toContain("2 collections selected");

    const dialog = await openDelete();

    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["• Collection 0 (c0)", "• Collection 11 (c11)"]);
    // What plugins hold is asked for the same set.
    await waitFor(() =>
      expect(fetchImpact).toHaveBeenCalledWith(["c0", "c11"])
    );
    await confirm(dialog, "Delete 2 Collections");
    expect(asked()).toEqual([["c0:col_0", "c11:col_11"]]);
    // With when each was created, which tells it from another made since under its address.
    expect(bulkDelete.mock.calls[0][0]).toEqual([
      expect.objectContaining({ createdAt: "2026-01-01T00:00:00.000Z" }),
      expect.objectContaining({ createdAt: "2026-01-01T00:00:00.000Z" }),
    ]);
  }, 30_000);

  it("names and deletes a selected collection a search now hides", async () => {
    await select("Collection 3");
    await userEvent.type(
      screen.getByPlaceholderText("Search collections..."),
      "Collection 11"
    );
    // The table is drawn again while the found rows load, so it is asked for each time.
    await waitFor(
      () => {
        const rows = within(
          screen.getByRole("table", { name: "Collections table" })
        );
        expect(rows.queryByText("Collection 11")).not.toBeNull();
        expect(rows.queryByText("Collection 3")).toBeNull();
      },
      { timeout: 5_000 }
    );

    const dialog = await openDelete();

    expect(dialog.textContent).toContain("Collection 3 (c3)");
    await confirm(dialog, "Delete 1 Collection");
    expect(asked()).toEqual([["c3:col_3"]]);
  }, 30_000);

  it("names every collection it takes, however many", async () => {
    for (let index = 0; index < 7; index += 1) {
      await select(`Collection ${String(index)}`);
    }

    const dialog = await openDelete();

    expect(within(dialog).getAllByRole("listitem")).toHaveLength(7);
    expect(dialog.textContent).not.toContain("more");
  }, 30_000);

  it("counts a collection deleted on its own no more", async () => {
    await select("Collection 0");
    await select("Collection 1");
    deleteOne.mockImplementation(
      (_name: string, on: { onSuccess: () => void }) => on.onSuccess()
    );
    await userEvent.click(
      within(await table()).getByRole("button", {
        name: "Actions for Collection 0",
      })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete" })
    );
    await confirm(await screen.findByRole("dialog"), "Delete 1 Collection");

    await waitFor(async () =>
      expect((await bar()).textContent).toContain("1 collection selected")
    );
    await confirm(await openDelete(), "Delete 1 Collection");
    expect(asked()).toEqual([["c1:col_1"]]);
  }, 30_000);

  it("says why the server refused, and keeps the selection", async () => {
    const reason = '"c0" cannot be deleted while other schema depends on it.';
    bulkDelete.mockImplementation(
      (_selected: unknown, on: { onError: (error: Error) => void }) =>
        on.onError(new Error(reason))
    );
    await select("Collection 0");
    await confirm(await openDelete(), "Delete 1 Collection");

    expect(toastError).toHaveBeenCalledWith("Deletion failed", {
      description: reason,
    });
    expect(screen.queryByRole("dialog")).not.toBeNull();
  }, 30_000);

  // The second is one this list does not know: such a collection may still be there.
  it.each(["kept", "one-from-a-later-server"])(
    "names in the dialog what is %s and why, and keeps only that selected",
    async outcome => {
      const reason = '"c1" is defined in code, so it can\'t be deleted here.';
      answers({
        message: "Deleted 1 of 2 collections.",
        items: [{ id: "col_0", slug: "c0" }],
        errors: [{ id: "col_1", outcome, message: reason }],
      });
      await select("Collection 0");
      await select("Collection 1");
      await confirm(await openDelete(), "Delete 2 Collections");

      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(
        `Deleted 1 of 2 collections. ${reason}`
      );
      expect(
        within(dialog)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual(["• Collection 1 (c1)"]);
    },
    30_000
  );

  it("says what stayed in a toast where its dialog was closed meanwhile", async () => {
    inFlight.stays = true;
    await select("Collection 1");
    await confirm(await openDelete(), "Delete 1 Collection");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const reason = '"c1" is defined in code, so it can\'t be deleted here.';
    const [, on] = bulkDelete.mock.calls[0] as [
      unknown,
      { onSuccess: (answer: Answer) => void },
    ];
    act(() =>
      on.onSuccess({
        message: "Deleted 0 of 1 collections.",
        items: [],
        errors: [{ id: "col_1", outcome: "kept", message: reason }],
      })
    );

    expect(toastWarning).toHaveBeenCalledWith("Deleted 0 of 1 collections.", {
      description: reason,
    });
    expect((await bar()).textContent).toContain("1 collection selected");
  }, 30_000);

  it("closes, selects nothing and says why, where the delete stopped once they were off the list", async () => {
    const reason =
      '"c1" is off the list, but the delete stopped before it was done.';
    answers({
      message: "Deleted 0 of 1 collections.",
      items: [],
      errors: [{ id: "col_1", outcome: "unfinished", message: reason }],
    });
    await select("Collection 1");
    await confirm(await openDelete(), "Delete 1 Collection");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toastError).toHaveBeenCalledWith("Deleted 0 of 1 collections.", {
      description: reason,
    });
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
  }, 30_000);

  it("closes, and selects nothing, where the others had been deleted already", async () => {
    answers({
      message: "Deleted 1 of 2 collections.",
      items: [{ id: "col_0", slug: "c0" }],
      errors: [
        {
          id: "col_1",
          outcome: "already-deleted",
          message: '"c1" had been deleted already.',
        },
      ],
    });
    await select("Collection 0");
    await select("Collection 1");
    await confirm(await openDelete(), "Delete 2 Collections");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
  }, 30_000);
});
