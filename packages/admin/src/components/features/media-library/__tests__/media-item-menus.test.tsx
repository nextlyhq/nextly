/**
 * Media mounts no item's action menu for a page of 24 items until the person
 * opens one: in the grid and the media picker an item has no menu at all, and
 * in the list each row draws its button alone until it is opened, when that
 * one menu is built, complete.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Media } from "@admin/types/media";

// Counts the menus mounted, by wrapping the shared menu's root: one per menu
// built, open or not.
const { mounted } = vi.hoisted(() => ({ mounted: { count: 0 } }));
vi.mock("@nextlyhq/ui", async importOriginal => {
  const ui = await importOriginal<typeof import("@nextlyhq/ui")>();
  function CountedDropdownMenu(props: Parameters<typeof ui.DropdownMenu>[0]) {
    useEffect(() => {
      mounted.count += 1;
      return () => {
        mounted.count -= 1;
      };
    }, []);
    return <ui.DropdownMenu {...props} />;
  }
  return { ...ui, DropdownMenu: CountedDropdownMenu };
});

function media(n: number): Media {
  return {
    id: `m${n}`,
    filename: `photo-${n}.png`,
    originalFilename: `photo-${n}.png`,
    mimeType: "image/png",
    size: 2048,
    width: 640,
    height: 480,
    url: `/uploads/photo-${n}.png`,
    thumbnailUrl: null,
    altText: `Photo ${n}`,
    uploadedBy: "u1",
    uploadedAt: new Date(0),
    updatedAt: new Date(0),
  };
}
const PAGE = Array.from({ length: 24 }, (_, i) => media(i + 1));

// The picker reads the library through these; it is shown the page above.
vi.mock("@admin/hooks/queries/useMedia", () => ({
  useInfiniteMedia: () => ({
    data: { pages: [{ data: PAGE, meta: { total: PAGE.length } }] },
    isLoading: false,
    error: null,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    refetch: vi.fn(() => Promise.resolve()),
  }),
  useRootFolders: () => ({ data: [] }),
  useSubfolders: () => ({ data: [] }),
  useFolderContents: () => ({ data: undefined }),
  // The trail above the picker's tiles, at the library's root.
  useFolderPath: () => ({ folder: null, trail: [] }),
  useCreateFolder: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
    reset: vi.fn(),
  }),
}));
vi.mock("../MediaUploadDropzone", () => ({ MediaUploadDropzone: () => null }));

const { MediaGrid } = await import("../MediaGrid");
const { MediaListView } = await import("../MediaListView");
const { MediaPickerDialog } = await import("../MediaPickerDialog");

beforeEach(() => {
  mounted.count = 0;
});

describe("Media's item menus, built when one opens", () => {
  it("mounts none in the grid, where an item has no menu", () => {
    render(<MediaGrid media={PAGE} />);
    expect(screen.getAllByRole("img")).toHaveLength(24);
    expect(mounted.count).toBe(0);
  });

  it("mounts none in the media picker, where an item has no menu", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MediaPickerDialog
          mode="multi"
          open
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
          accept="image/*"
        />
      </QueryClientProvider>
    );
    expect(screen.getAllByRole("img").length).toBeGreaterThanOrEqual(24);
    expect(mounted.count).toBe(0);
  });

  it("mounts none in the list until a row's is opened, then that one, complete", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(
      <MediaListView
        media={PAGE}
        onEdit={onEdit}
        onCopyUrl={vi.fn()}
        onDownload={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    const table = within(screen.getByRole("table"));
    const buttons = table.getAllByRole("button", { name: /^Actions for / });
    expect(buttons).toHaveLength(24);
    // Each named for its file, so a screen reader tells the 24 apart.
    expect(buttons[6]).toHaveAccessibleName("Actions for photo-7.png");
    expect(mounted.count).toBe(0);

    await user.click(buttons[6]);

    expect(mounted.count).toBe(1);
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["Edit", "Copy URL", "Download", "Delete"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledWith(PAGE[6]);
  });
});
