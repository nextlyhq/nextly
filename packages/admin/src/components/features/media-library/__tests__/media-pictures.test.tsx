/**
 * How the library's pictures arrive, in a grid tile and a list row:
 *
 * - a picture the browser already has is drawn at full opacity in the first
 *   frame, with no fade, so coming back to Media shows every tile at once;
 * - a picture still downloading holds its space with the plain neutral
 *   backdrop (never a pulsing block) and fades in over about 100 ms when it
 *   arrives, with no fade where the person asks for reduced motion;
 * - the first screen (12 items) loads at once and the rest lazily, the same
 *   on a site without image processing, where every picture is the original.
 *
 * jsdom loads no image, so "already in the browser" is a picture whose
 * element says it is complete with a width when the tile mounts, as the
 * browser's own says for a picture in its memory cache.
 *
 * These read the classes once React has settled, so they cannot tell a check
 * made before the browser paints from one made just after; that the first
 * painted frame is already at full opacity is measured frame by frame in the
 * browser test (`e2e/tests/media-view-and-pictures.spec.ts`).
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Media } from "@admin/types/media";

import { MediaCard } from "../MediaCard";
import { MediaGrid } from "../MediaGrid";
import { MediaListView } from "../MediaListView";

function media(n: number, overrides: Partial<Media> = {}): Media {
  return {
    id: `m${n}`,
    filename: `photo-${n}.jpg`,
    originalFilename: `photo-${n}.jpg`,
    mimeType: "image/jpeg",
    size: 2048,
    width: 1600,
    height: 900,
    url: `/uploads/photo-${n}.jpg`,
    thumbnailUrl: `/uploads/thumb_photo-${n}.jpg`,
    altText: `Photo ${n}`,
    uploadedBy: "u1",
    uploadedAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

const page = (count: number, overrides: Partial<Media> = {}) =>
  Array.from({ length: count }, (_, i) => media(i + 1, overrides));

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

/** Make every image say it already holds its picture, as a cached one does. */
function picturesAlreadyInTheBrowser() {
  Object.defineProperty(HTMLImageElement.prototype, "complete", {
    configurable: true,
    get: () => true,
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get: () => 320,
  });
}

afterEach(() => {
  // Back to jsdom's own answers: an image it never loads.
  for (const [name, descriptor] of Object.entries(jsdomAnswers)) {
    if (descriptor) {
      Object.defineProperty(HTMLImageElement.prototype, name, descriptor);
    }
  }
});

const FADE = [
  "transition-opacity",
  "duration-100",
  "motion-reduce:transition-none",
];

/**
 * The list draws its rows twice, as a table and as cards for a narrow
 * container, and shows one by a container query; these read the table's.
 */
const listTable = () => within(screen.getByRole("table"));

function renderRow(item: Media) {
  render(<MediaListView media={[item]} />);
  return listTable().getByRole("img", { name: item.altText ?? "" });
}

describe("a picture already in the browser", () => {
  it("is drawn at full opacity on the tile's first frame, with no fade", () => {
    picturesAlreadyInTheBrowser();
    render(<MediaCard media={media(1)} />);
    const image = screen.getByRole("img", { name: "Photo 1" });

    expect(image).toHaveClass("opacity-100");
    expect(image).not.toHaveClass("opacity-0");
    for (const name of FADE) expect(image).not.toHaveClass(name);
  });

  it("is drawn at full opacity on the row's first frame, with no fade", () => {
    picturesAlreadyInTheBrowser();
    const image = renderRow(media(1));

    expect(image).toHaveClass("opacity-100");
    for (const name of FADE) expect(image).not.toHaveClass(name);
  });
});

describe("a picture still downloading", () => {
  it("waits hidden on the tile's neutral backdrop, then fades in over about 100 ms", () => {
    render(<MediaCard media={media(1)} />);
    const image = screen.getByRole("img", { name: "Photo 1" });

    expect(image).toHaveClass("opacity-0", ...FADE);
    fireEvent.load(image);
    expect(image).toHaveClass("opacity-100", ...FADE);
  });

  it("waits hidden in the row's box, then fades in the same way", () => {
    const image = renderRow(media(1));

    expect(image).toHaveClass("opacity-0", ...FADE);
    fireEvent.load(image);
    expect(image).toHaveClass("opacity-100");
  });

  it("holds the tile's square with the plain backdrop, and nothing pulses", () => {
    const { container } = render(<MediaCard media={media(1)} />);
    const square = screen.getByRole("img", { name: "Photo 1" }).parentElement;

    expect(square).toHaveClass("aspect-square", "bg-muted");
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("gives way to the item's type icon in the row when the picture can't be loaded", () => {
    const image = renderRow(media(1));
    const box = image.parentElement;

    fireEvent.error(image);
    expect(listTable().queryByRole("img", { name: "Photo 1" })).toBeNull();
    expect(box?.querySelector("svg")).not.toBeNull();
  });

  it("tries a replaced file's picture afresh in the row after the old one failed", () => {
    const { rerender } = render(<MediaListView media={[media(1)]} />);
    fireEvent.error(listTable().getByRole("img", { name: "Photo 1" }));
    expect(listTable().queryByRole("img", { name: "Photo 1" })).toBeNull();

    // The same item, its file replaced: a new address.
    rerender(
      <MediaListView
        media={[media(1, { thumbnailUrl: "/uploads/thumb_photo-1-v2.jpg" })]}
      />
    );
    expect(listTable().getByRole("img", { name: "Photo 1" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/thumb_photo-1-v2.jpg"
    );
  });

  it("tries a replaced file's picture afresh in the tile after the old one failed", () => {
    const { rerender } = render(<MediaCard media={media(1)} />);
    fireEvent.error(screen.getByRole("img", { name: "Photo 1" }));
    expect(screen.queryByRole("img", { name: "Photo 1" })).toBeNull();

    rerender(
      <MediaCard
        media={media(1, { thumbnailUrl: "/uploads/thumb_photo-1-v2.jpg" })}
      />
    );
    expect(screen.getByRole("img", { name: "Photo 1" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/thumb_photo-1-v2.jpg"
    );
  });

  it("holds the row's 40 px box with the same backdrop as a tile", () => {
    const box = renderRow(media(1)).parentElement;

    expect(box).toHaveClass("h-10", "w-10", "bg-muted");
    expect(box?.querySelector(".animate-pulse")).toBeNull();
  });
});

describe("which pictures load at once", () => {
  const loadingModes = (scope = within(document.body)) =>
    scope.getAllByRole("img").map(image => image.getAttribute("loading"));
  const FIRST_SCREEN = [
    ...Array<string>(12).fill("eager"),
    ...Array<string>(12).fill("lazy"),
  ];

  it("loads the grid's first 12 at once and the other 12 of a page of 24 lazily", () => {
    render(<MediaGrid media={page(24)} />);
    expect(loadingModes()).toEqual(FIRST_SCREEN);
  });

  it("loads the list's first 12 at once and the rest lazily", () => {
    render(<MediaListView media={page(24)} />);
    expect(loadingModes(listTable())).toEqual(FIRST_SCREEN);
  });

  it("does the same where nothing has a thumbnail, drawing each original", () => {
    // A site without image processing stores no thumbnails at all.
    const originals = page(24, { thumbnailUrl: null });

    render(<MediaGrid media={originals} />);
    expect(loadingModes()).toEqual(FIRST_SCREEN);
    expect(screen.getByRole("img", { name: "Photo 1" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/photo-1.jpg"
    );
  });

  it("does the same in the list where nothing has a thumbnail", () => {
    render(<MediaListView media={page(24, { thumbnailUrl: null })} />);
    expect(loadingModes(listTable())).toEqual(FIRST_SCREEN);
  });
});
