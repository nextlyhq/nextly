/**
 * Which file each of the library's pictures is drawn from, and the color its
 * space holds while it downloads:
 *
 * - a grid tile draws the admin's 320 px thumbnail, a list row the 96 px one;
 * - an item without them (uploaded before they were made) is drawn from its
 *   480 px thumbnail as before, and from its original only without one;
 * - the details panel and the viewer keep the original, whatever else the
 *   item has;
 * - while a picture downloads, its box shows the item's main color, or its
 *   neutral backdrop for an item without one; once the picture arrives the
 *   color is gone and the picture sits on the neutral backdrop.
 *
 * jsdom loads no image, so every picture here is still downloading until a
 * test fires its `load`.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Media } from "@admin/types/media";

import { MediaCard } from "../MediaCard";
import { MediaDetailsPanel } from "../MediaDetailsPanel";
import { MediaListView } from "../MediaListView";
import { MediaViewer } from "../MediaViewer";

/** A photo as the admin's own media answers carry it. */
function photo(overrides: Partial<Media> = {}): Media {
  return {
    id: "m1",
    filename: "coast.jpg",
    originalFilename: "coast.jpg",
    mimeType: "image/jpeg",
    size: 2048,
    width: 1920,
    height: 800,
    url: "/uploads/coast.jpg",
    thumbnailUrl: "/uploads/thumb_coast.jpg",
    thumbnail96Url: "/uploads/coast-96.webp",
    thumbnail320Url: "/uploads/coast-320.webp",
    mainColor: "#1d4ed8",
    altText: "Coastline at dusk",
    uploadedBy: "u1",
    uploadedAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

/** The same photo as an item uploaded before the admin's thumbnails. */
const older = (overrides: Partial<Media> = {}) =>
  photo({
    thumbnail96Url: null,
    thumbnail320Url: null,
    mainColor: null,
    ...overrides,
  });

const FILE = "/admin/api/media/file/uploads";

function tilePicture(item: Media): HTMLElement {
  render(<MediaCard media={item} />);
  return screen.getByRole("img", { name: "Coastline at dusk" });
}

/** The list's table row (it also draws cards, for a narrow container). */
function rowPicture(item: Media): HTMLElement {
  render(<MediaListView media={[item]} />);
  return within(screen.getByRole("table")).getByRole("img", {
    name: "Coastline at dusk",
  });
}

/** The color layer in the box that holds `picture`, if it has one. */
function placeholderOf(picture: HTMLElement): HTMLElement | null {
  return (
    picture.parentElement?.querySelector<HTMLElement>(
      "[data-media-placeholder]"
    ) ?? null
  );
}

describe("which file a picture is drawn from", () => {
  it("draws a grid tile from the 320 px thumbnail", () => {
    expect(tilePicture(photo())).toHaveAttribute(
      "src",
      `${FILE}/coast-320.webp`
    );
  });

  it("draws a list row from the 96 px thumbnail", () => {
    expect(rowPicture(photo())).toHaveAttribute("src", `${FILE}/coast-96.webp`);
  });

  it("draws an item without them from its 480 px thumbnail, in the grid", () => {
    expect(tilePicture(older())).toHaveAttribute(
      "src",
      `${FILE}/thumb_coast.jpg`
    );
  });

  it("draws an item without them from its 480 px thumbnail, in the list", () => {
    expect(rowPicture(older())).toHaveAttribute(
      "src",
      `${FILE}/thumb_coast.jpg`
    );
  });

  it("draws an item with no thumbnail at all from its original, in the grid", () => {
    const bare = older({ thumbnailUrl: null });
    expect(tilePicture(bare)).toHaveAttribute("src", `${FILE}/coast.jpg`);
  });

  it("draws an item with no thumbnail at all from its original, in the list", () => {
    const bare = older({ thumbnailUrl: null });
    expect(rowPicture(bare)).toHaveAttribute("src", `${FILE}/coast.jpg`);
  });

  it("keeps the original in the details panel", () => {
    render(
      <MediaDetailsPanel
        media={photo()}
        layout="beside"
        folderName={null}
        readOnly={false}
        onSave={() => Promise.resolve()}
        onCopyUrl={vi.fn()}
        onDownload={vi.fn()}
        onMove={vi.fn()}
        onDelete={vi.fn()}
        onPrevious={vi.fn()}
        onNext={vi.fn()}
        onExpand={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const panel = screen.getByRole("complementary", { name: "Media details" });

    expect(
      within(panel).getByRole("img", { name: "Coastline at dusk" })
    ).toHaveAttribute("src", `${FILE}/coast.jpg`);
  });

  it("keeps the original in the viewer", () => {
    render(
      <MediaViewer
        open
        media={photo()}
        folderName={null}
        readOnly={false}
        onSave={() => Promise.resolve()}
        onCopyUrl={vi.fn()}
        onDownload={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const viewer = screen.getByRole("dialog", { name: "coast.jpg" });
    const pictures = within(viewer).getAllByRole("img", {
      name: "Coastline at dusk",
    });

    // The viewer's picture, and the details beside it: both the original.
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) {
      expect(picture).toHaveAttribute("src", `${FILE}/coast.jpg`);
    }
  });
});

describe("the color a picture's space holds while it downloads", () => {
  it("fills a grid tile's square with the item's main color", () => {
    const placeholder = placeholderOf(tilePicture(photo()));

    expect(placeholder).toHaveStyle({ backgroundColor: "#1d4ed8" });
    expect(placeholder).toHaveClass("absolute", "inset-0", "opacity-100");
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
  });

  it("fills a list row's box with the item's main color", () => {
    const picture = rowPicture(photo());

    expect(placeholderOf(picture)).toHaveStyle({
      backgroundColor: "#1d4ed8",
    });
    // The box the color fills is positioned, so the color stays inside it.
    expect(picture.parentElement).toHaveClass("relative", "h-10", "w-10");
  });

  it("is gone once the picture arrives, which sits on the neutral backdrop", () => {
    const picture = tilePicture(photo());

    fireEvent.load(picture);
    expect(placeholderOf(picture)).toHaveClass("opacity-0");
    expect(picture).toHaveClass("opacity-100");
    expect(picture.parentElement).toHaveClass("bg-muted");
  });

  it("leaves the neutral backdrop for an item without a main color", () => {
    const picture = tilePicture(older());

    expect(placeholderOf(picture)).toBeNull();
    expect(picture.parentElement).toHaveClass("bg-muted");
  });

  it("leaves the neutral backdrop in a row for an item without a main color", () => {
    expect(placeholderOf(rowPicture(older()))).toBeNull();
  });

  it("draws the picture above the color, at the box's size", () => {
    const picture = tilePicture(photo());
    const placeholder = placeholderOf(picture);

    // Neither sets a z-index, so of two positioned siblings the later one is
    // drawn on top: the color must come first and the picture after it.
    expect(placeholder).not.toBeNull();
    expect(placeholder?.compareDocumentPosition(picture) ?? 0).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(picture).toHaveClass("relative", "h-full", "w-full");
    expect(placeholder?.className).not.toMatch(/(^|\s)-?z-/);
    expect(picture.className).not.toMatch(/(^|\s)-?z-/);
    expect(picture.parentElement).toHaveClass("aspect-square");
  });
});

describe("a picture the browser already holds", () => {
  /** jsdom's own answers, put back after each test. */
  const jsdomAnswers = {
    complete: Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      "complete"
    ),
    naturalWidth: Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      "naturalWidth"
    ),
  };

  beforeEach(() => {
    // Every image says it already holds its picture, as a cached one does.
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get: () => 320,
    });
  });

  afterEach(() => {
    for (const [name, descriptor] of Object.entries(jsdomAnswers)) {
      if (descriptor) {
        Object.defineProperty(HTMLImageElement.prototype, name, descriptor);
      }
    }
  });

  const FADE = ["transition-opacity", "duration-100"];

  it("never shows the main color in a grid tile, which would flash on a revisit", () => {
    const picture = tilePicture(photo());
    const placeholder = placeholderOf(picture);

    expect(picture).toHaveClass("opacity-100");
    expect(placeholder).toHaveClass("opacity-0");
    for (const name of FADE) expect(placeholder).not.toHaveClass(name);
  });

  it("never shows the main color in a list row either", () => {
    const placeholder = placeholderOf(rowPicture(photo()));

    expect(placeholder).toHaveClass("opacity-0");
    for (const name of FADE) expect(placeholder).not.toHaveClass(name);
  });
});
