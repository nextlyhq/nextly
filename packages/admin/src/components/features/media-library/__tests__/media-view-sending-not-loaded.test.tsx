/**
 * Media when what sends preference changes cannot load (the admin was updated
 * under the page, or the network dropped as it loaded), after a change of
 * another preference let the page's first read go: the person's preferences
 * were never read, so Media opens in the grid rather than waiting for an
 * answer that will not come.
 */
import { act, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  createTestQueryClient,
  renderWithProviders,
} from "@admin/__tests__/utils";
import {
  type MyPreferencesChange,
  useChangeMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

/**
 * The person's preferences read, and each change sent, as the server answers.
 */
const prefs = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: prefs }));

// What sends changes is loaded with the first change; here that load fails.
vi.mock("@admin/hooks/queries/my-preferences-sending", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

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

const PERSON = "user-a";

/** Another preference's change, as the editors' panel toggle makes one. */
const changeAnother = vi.hoisted(() => ({
  send: undefined as undefined | ((change: MyPreferencesChange) => void),
}));

function OtherPreference() {
  changeAnother.send = useChangeMyPreferences();
  return null;
}

beforeEach(() => {
  drawn.grid = 0;
  drawn.list = 0;
  window.localStorage.clear();
  resetDeviceMemoryForTests();
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
  prefs.get.mockReset().mockReturnValue(new Promise(() => {}));
  prefs.patch.mockReset().mockReturnValue(new Promise(() => {}));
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
});

afterEach(() => {
  window.localStorage.clear();
});

it("opens the grid, and its files show, when what sends changes cannot load", async () => {
  renderWithProviders(
    <MediaProvider>
      <MediaLibrary />
      <OtherPreference />
    </MediaProvider>,
    { queryClient: createTestQueryClient() }
  );
  await waitFor(() => expect(prefs.get).toHaveBeenCalledTimes(1));
  act(() => changeAnother.send?.({ editorPanel: "folded" }));

  await waitFor(() =>
    expect(screen.getAllByText("photo-1.jpg").length).toBeGreaterThan(0)
  );
  expect(drawn.grid).toBeGreaterThan(0);
  expect(drawn.list).toBe(0);
  expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  // Nothing was sent: the change could not be.
  expect(prefs.patch).not.toHaveBeenCalled();
});
