/**
 * A media folder's name and the trail to it (`useFolderPath`), from each
 * folder's own record rather than the folder's contents, which bring a page
 * of its files too.
 *
 * Reaching a folder passes through its parent's list (the cards or the
 * tree), so its record normally starts from a list already loaded and asks
 * nothing. A folder no loaded list has is read by its id, and the walk goes
 * on up from its parent, so a deep folder still gets its whole trail.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QUERY_STALE_TIME } from "@admin/constants/query";
import type { MediaFolder } from "@admin/types/media";

const api = vi.hoisted(() => ({
  getFolderById: vi.fn(),
  getFolderContents: vi.fn(),
}));
vi.mock("@admin/services/mediaApi", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getFolderById: (...a: unknown[]) => api.getFolderById(...a),
  getFolderContents: (...a: unknown[]) => api.getFolderContents(...a),
}));

import { useFolderPath } from "../useMedia";

function folder(id: string, parentId: string | null): MediaFolder {
  return {
    id,
    name: `Folder ${id}`,
    parentId,
    createdBy: "u1",
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

/** A client as the admin's: answers kept fresh for its stale time. */
function adminClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: QUERY_STALE_TIME },
    },
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

// photos (root) > 2026 > trips
const PHOTOS = folder("photos", null);
const YEAR = folder("2026", "photos");
const TRIPS = folder("trips", "2026");

beforeEach(() => {
  api.getFolderById.mockReset();
  api.getFolderContents.mockReset();
});

describe("a media folder's path", () => {
  it("asks nothing for the root", () => {
    const client = adminClient();
    const { result } = renderHook(() => useFolderPath(null), {
      wrapper: wrapperFor(client),
    });
    expect(result.current).toEqual({ folder: null, trail: [] });
    expect(api.getFolderById).not.toHaveBeenCalled();
  });

  it("comes from the folder lists already loaded, asking nothing", () => {
    const client = adminClient();
    // As a reader who opened photos, then 2026, then trips has them.
    client.setQueryData(["folders", "root"], [PHOTOS]);
    client.setQueryData(["folders", "subfolders", "photos"], [YEAR]);
    client.setQueryData(["folders", "subfolders", "2026"], [TRIPS]);
    const { result } = renderHook(() => useFolderPath("trips"), {
      wrapper: wrapperFor(client),
    });
    expect(result.current.folder?.name).toBe("Folder trips");
    expect(result.current.trail).toEqual([
      { id: "photos", name: "Folder photos" },
      { id: "2026", name: "Folder 2026" },
      { id: "trips", name: "Folder trips" },
    ]);
    expect(api.getFolderById).not.toHaveBeenCalled();
    expect(api.getFolderContents).not.toHaveBeenCalled();
    // A list's row has no breadcrumbs: it is kept apart from the entry
    // `useFolderById` reads, whose answer is typed to carry them.
    expect(client.getQueryData(["folders", "byId", "trips"])).toBeUndefined();
  });

  it("walks up a deep folder no loaded list has, reading each by its id", async () => {
    const client = adminClient();
    const records: Record<string, MediaFolder> = {
      photos: PHOTOS,
      "2026": YEAR,
      trips: TRIPS,
    };
    api.getFolderById.mockImplementation((id: string) =>
      Promise.resolve(records[id])
    );
    const { result } = renderHook(() => useFolderPath("trips"), {
      wrapper: wrapperFor(client),
    });
    // Nothing is drawn as the trail until all of it is known.
    expect(result.current.trail).toBeNull();
    await waitFor(() =>
      expect(result.current.trail).toEqual([
        { id: "photos", name: "Folder photos" },
        { id: "2026", name: "Folder 2026" },
        { id: "trips", name: "Folder trips" },
      ])
    );
    expect(result.current.folder?.name).toBe("Folder trips");
    expect(api.getFolderById.mock.calls.map(call => call[0])).toEqual([
      "trips",
      "2026",
      "photos",
    ]);
    expect(api.getFolderContents).not.toHaveBeenCalled();
  });

  it("reads by its id only the folder the loaded lists lack", async () => {
    const client = adminClient();
    // The tree had 2026's subfolders; photos' list is gone.
    client.setQueryData(["folders", "subfolders", "2026"], [TRIPS]);
    api.getFolderById.mockImplementation((id: string) =>
      Promise.resolve({ "2026": YEAR, photos: PHOTOS }[id])
    );
    const { result } = renderHook(() => useFolderPath("trips"), {
      wrapper: wrapperFor(client),
    });
    expect(result.current.folder?.name).toBe("Folder trips");
    await waitFor(() => expect(result.current.trail).toHaveLength(3));
    expect(api.getFolderById.mock.calls.map(call => call[0])).toEqual([
      "2026",
      "photos",
    ]);
  });

  it("draws no trail where an ancestor cannot be read", async () => {
    const client = adminClient();
    client.setQueryData(["folders", "subfolders", "2026"], [TRIPS]);
    api.getFolderById.mockRejectedValue(new Error("Folder not found"));
    const { result } = renderHook(() => useFolderPath("trips"), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(api.getFolderById).toHaveBeenCalled());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(result.current.folder?.name).toBe("Folder trips");
    expect(result.current.trail).toBeNull();
  });
});
