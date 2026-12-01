/**
 * Which view Media opens in: the grid for someone who never chose, as the
 * agreed Media design does, and otherwise the view they last chose on this
 * device, drawn from Media's very first render. The other view is never
 * drawn first and then swapped, which a person sees as a flash.
 *
 * The grid and the list are watched by counting their renders, so "never
 * drawn" covers the loading render too, not only what is on screen at the
 * end.
 */
import { screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";

const api = vi.hoisted(() => ({ fetchMedia: vi.fn() }));
vi.mock("@admin/services/mediaApi", () => ({
  fetchMedia: (...a: unknown[]) => api.fetchMedia(...a),
  listRootFolders: vi.fn(() => Promise.resolve([])),
  listSubfolders: vi.fn(() => Promise.resolve([])),
  getFolderContents: vi.fn(),
  updateMedia: vi.fn(),
  bulkDeleteMedia: vi.fn(),
  deleteMedia: vi.fn(),
  getMediaById: vi.fn(),
  uploadMedia: vi.fn(),
  createFolder: vi.fn(),
  getFolderById: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
  moveMediaToFolder: vi.fn(),
  mediaFetchJson: vi.fn(),
}));

vi.mock("../media-library-api", () => ({
  fetchMediaLibraryCounts: vi.fn(() =>
    Promise.resolve({
      all: 1,
      missingAltText: 0,
      unused: 0,
      usageRecorded: true,
      root: 1,
      folders: {},
    })
  ),
  fetchMediaUsage: vi.fn(),
  deleteMediaLater: vi.fn(),
  undoMediaDelete: vi.fn(),
  replaceMediaFile: vi.fn(),
}));

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

/** How many times each view has been drawn, the loading render included. */
const drawn = vi.hoisted(() => ({ grid: 0, list: 0 }));

vi.mock("../MediaGrid", async importOriginal => {
  const actual = await importOriginal<typeof import("../MediaGrid")>();
  return {
    ...actual,
    MediaGrid: (props: React.ComponentProps<typeof actual.MediaGrid>) => {
      drawn.grid += 1;
      return <actual.MediaGrid {...props} />;
    },
  };
});

vi.mock("../MediaListView", async importOriginal => {
  const actual = await importOriginal<typeof import("../MediaListView")>();
  return {
    ...actual,
    MediaListView: (
      props: React.ComponentProps<typeof actual.MediaListView>
    ) => {
      drawn.list += 1;
      return <actual.MediaListView {...props} />;
    },
  };
});

import { MediaProvider } from "@admin/context/providers/MediaProvider";

import { MediaLibrary } from "..";

const VIEW_KEY = "nextly:admin:media:view-mode";

async function openMedia() {
  api.fetchMedia.mockResolvedValue({
    data: [
      {
        id: "m1",
        filename: "photo-1.jpg",
        originalFilename: "photo-1.jpg",
        mimeType: "image/jpeg",
        size: 1000,
        width: 1600,
        height: 900,
        url: "/uploads/photo-1.jpg",
        altText: "Photo 1",
        folderId: null,
        uploadedAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        uploadedBy: "u1",
      },
    ],
    meta: { total: 1, page: 1, limit: 24, totalPages: 1 },
  });
  renderWithProviders(
    <MediaProvider>
      <MediaLibrary />
    </MediaProvider>
  );
  // The items have arrived, so both the loading render and the drawn list
  // of items are behind what is counted.
  await waitFor(() =>
    expect(screen.getAllByText("photo-1.jpg").length).toBeGreaterThan(0)
  );
}

beforeEach(() => {
  drawn.grid = 0;
  drawn.list = 0;
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("the view Media opens in", () => {
  it("is the grid for someone who has never chosen one", async () => {
    await openMedia();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });

  it("is the list, from the first render, for someone who chose the list", async () => {
    window.localStorage.setItem(VIEW_KEY, "list");
    await openMedia();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
  });

  it("is the grid, from the first render, for someone who chose the grid", async () => {
    window.localStorage.setItem(VIEW_KEY, "grid");
    await openMedia();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });

  it("is the grid when what is kept is not a view", async () => {
    window.localStorage.setItem(VIEW_KEY, "table");
    await openMedia();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });
});
