/**
 * The media screen and its folder view with a file that has no uploader and
 * a folder that has no creator: a deleted user's, whose uploads and folders
 * stay with the uploader and creator emptied, and a folder made with no
 * signed-in user.
 *
 * Nothing here reads who uploaded or made something, so each is drawn and
 * opened as any other. A screen that came to read one, say to show a name,
 * would have to answer "nobody" rather than fail, and these are the cases it
 * would meet.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openMediaIn } from "./media-view-for-tests";

import { renderWithProviders } from "@admin/__tests__/utils";

/** A folder whose creator was deleted, as the server answers it. */
const KEPT_FOLDER = {
  id: "kept-folder",
  name: "Kept folder",
  description: null,
  parentId: null,
  createdBy: null,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

/** A file whose uploader was deleted, as the server answers it. */
const KEPT_FILE = {
  id: "kept-file",
  filename: "kept-file.jpg",
  originalFilename: "kept-file.jpg",
  mimeType: "image/jpeg",
  size: 1000,
  width: 1600,
  height: 900,
  url: "/uploads/kept-file.jpg",
  altText: "Kept",
  folderId: null,
  uploadedAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  uploadedBy: null,
};

const api = vi.hoisted(() => ({
  fetchMedia: vi.fn(),
  listRootFolders: vi.fn(),
  getFolderById: vi.fn(),
}));
vi.mock("@admin/services/mediaApi", () => ({
  fetchMedia: (...a: unknown[]) => api.fetchMedia(...a),
  listRootFolders: (...a: unknown[]) => api.listRootFolders(...a),
  listSubfolders: vi.fn(() => Promise.resolve([])),
  getFolderContents: vi.fn(),
  updateMedia: vi.fn(),
  bulkDeleteMedia: vi.fn(),
  deleteMedia: vi.fn(),
  getMediaById: vi.fn(),
  uploadMedia: vi.fn(),
  createFolder: vi.fn(),
  getFolderById: (...a: unknown[]) => api.getFolderById(...a),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
  moveMediaToFolder: vi.fn(),
}));

// The permissions the page is rendered with, by slug.
const held = vi.hoisted(() => ({ slugs: new Set<string>() }));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => held.slugs.has(slug),
}));

import { MediaProvider } from "@admin/context/providers/MediaProvider";

import { MediaLibrary } from "..";

function renderLibrary() {
  api.fetchMedia.mockResolvedValue({
    data: [KEPT_FILE],
    meta: { total: 1, page: 1, limit: 24, totalPages: 1 },
  });
  api.listRootFolders.mockResolvedValue([KEPT_FOLDER]);
  api.getFolderById.mockResolvedValue(KEPT_FOLDER);
  return renderWithProviders(
    <MediaProvider>
      <MediaLibrary />
    </MediaProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  held.slugs = new Set([
    "read-media",
    "create-media",
    "update-media",
    "delete-media",
  ]);
});

afterEach(() => {
  window.localStorage.clear();
});

describe("the media screen with no user behind a file or a folder", () => {
  it("draws the file in grid view and opens its details", async () => {
    openMediaIn("grid");
    renderLibrary();
    const file = await screen.findByRole("button", {
      name: /^kept-file\.jpg/,
    });
    fireEvent.click(file);
    const details = await screen.findByRole("complementary", {
      name: "Media details",
    });
    // The panel drew the file it opened, not an empty shell.
    expect(
      within(details).getAllByText(/kept-file\.jpg/).length
    ).toBeGreaterThan(0);
  });

  it("draws the file in list view", async () => {
    openMediaIn("list");
    renderLibrary();
    // In the list's own table: the grid shows the same name, and has none.
    const list = await screen.findByRole("table");
    expect(within(list).getAllByText(/kept-file\.jpg/).length).toBeGreaterThan(
      0
    );
  });

  it("draws the folder among the library's folders", async () => {
    openMediaIn("grid");
    renderLibrary();
    await waitFor(() =>
      expect(screen.getAllByText("Kept folder").length).toBeGreaterThan(0)
    );
  });
});
