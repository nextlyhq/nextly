/**
 * Media's first page, asked for by its route while the screen's code loads.
 *
 * The screen then takes that answer only where its own first read is the
 * very same request, so the route must ask what the screen will: the same
 * page, size and order, in the folder and view the library opens on. And
 * the open folder must be readable before the screen mounts, for as long as
 * the admin's frame holds it, as it was when it was the frame's own state.
 */
import { act, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";

const api = vi.hoisted(() => ({
  fetchMedia: vi.fn(),
  getFolderById: vi.fn(),
  startMediaListRead: vi.fn(),
}));
vi.mock("@admin/services/mediaApi", () => ({
  fetchMedia: (...a: unknown[]) => api.fetchMedia(...a),
  startMediaListRead: (...a: unknown[]) => api.startMediaListRead(...a),
  listRootFolders: vi.fn(() => Promise.resolve([])),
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
  mediaFetchJson: vi.fn(),
}));

import { mediaActiveFolderId } from "@admin/context/providers/media-active-folder";
import {
  MediaProvider,
  useMediaContext,
} from "@admin/context/providers/MediaProvider";

import { MediaLibrary } from "..";
import { mediaFirstPageParams, startMediaFirstPage } from "../media-first-page";
import { setMediaLibraryView } from "../media-library-view";

const EMPTY = {
  data: [],
  meta: { total: 0, page: 1, limit: 24, totalPages: 0 },
};

/** Opens `folderId` from inside the provider, as the cards or tree do. */
function OpenFolder({ folderId }: { folderId: string | null }) {
  const { setActiveFolderId } = useMediaContext();
  return (
    <button type="button" onClick={() => setActiveFolderId(folderId)}>
      open
    </button>
  );
}

/** The frame: its provider, with the library shown or not. */
function Frame() {
  const [shown, setShown] = useState(true);
  return (
    <MediaProvider>
      <OpenFolder folderId="f1" />
      <button type="button" onClick={() => setShown(value => !value)}>
        toggle
      </button>
      {shown ? <MediaLibrary /> : null}
    </MediaProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.fetchMedia.mockResolvedValue(EMPTY);
  api.getFolderById.mockImplementation((id: string) =>
    Promise.resolve({
      id,
      name: `Folder ${id}`,
      parentId: null,
      createdBy: "u1",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })
  );
});

afterEach(() => {
  setMediaLibraryView(null);
});

describe("Media's first page", () => {
  it("is the screen's own first read, at the library's root", async () => {
    renderWithProviders(
      <MediaProvider>
        <MediaLibrary />
      </MediaProvider>
    );
    await waitFor(() => expect(api.fetchMedia).toHaveBeenCalled());
    expect(api.fetchMedia.mock.calls[0]![0]).toEqual(mediaFirstPageParams());
    // POPULATION CONTROL: the first page of the root, newest first.
    expect(mediaFirstPageParams()).toEqual({
      page: 1,
      limit: 24,
      folderId: null,
      sortBy: "uploadedAt",
      sortOrder: "desc",
    });
  });

  it("is the screen's own first read in the folder the library opens on", async () => {
    const { getByText } = renderWithProviders(<Frame />);
    await waitFor(() => expect(api.fetchMedia).toHaveBeenCalled());
    act(() => getByText("open").click());
    await waitFor(() =>
      expect(api.fetchMedia.mock.calls.at(-1)![0]).toMatchObject({
        folderId: "f1",
      })
    );
    // Media is left and opened again, in the same frame.
    act(() => getByText("toggle").click());
    expect(mediaActiveFolderId()).toBe("f1");
    api.fetchMedia.mockClear();
    const ahead = mediaFirstPageParams();
    expect(ahead).toMatchObject({ folderId: "f1" });
    act(() => getByText("toggle").click());
    await waitFor(() => expect(api.fetchMedia).toHaveBeenCalled());
    expect(api.fetchMedia.mock.calls[0]![0]).toEqual(ahead);
  });

  it("is the screen's own first read in the view the library opens on", async () => {
    setMediaLibraryView("missing-alt");
    renderWithProviders(
      <MediaProvider>
        <MediaLibrary />
      </MediaProvider>
    );
    await waitFor(() => expect(api.fetchMedia).toHaveBeenCalled());
    expect(mediaFirstPageParams()).toMatchObject({ view: "missing-alt" });
    expect(api.fetchMedia.mock.calls[0]![0]).toEqual(mediaFirstPageParams());
  });

  it("is started by its route with those params", () => {
    startMediaFirstPage();
    expect(api.startMediaListRead).toHaveBeenCalledWith(mediaFirstPageParams());
  });
});

describe("the folder open in Media", () => {
  it("lasts as long as the frame's provider, and goes back to the root with it", () => {
    const { getByText, unmount } = render(
      <MediaProvider>
        <OpenFolder folderId="f2" />
      </MediaProvider>
    );
    act(() => getByText("open").click());
    expect(mediaActiveFolderId()).toBe("f2");
    unmount();
    expect(mediaActiveFolderId()).toBeNull();
  });
});
