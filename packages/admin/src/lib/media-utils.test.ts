/**
 * The URL the media library copies: one that works where it is pasted. And
 * the image a library tile draws: the stored thumbnail, and the original only
 * when there is none.
 *
 * @module lib/media-utils.test
 */

import { describe, expect, it } from "vitest";

import {
  adminMediaSrc,
  copyableMediaUrl,
  mediaImageSrc,
  mediaPlaceholderColor,
} from "./media-utils";

describe("copyableMediaUrl", () => {
  // Local storage serves a path, which a page resolves on its own host but an
  // email or another application cannot.
  it("makes a path absolute on the page's own origin", () => {
    expect(copyableMediaUrl("/uploads/2026/10/a.png")).toBe(
      `${window.location.origin}/uploads/2026/10/a.png`
    );
  });

  it("leaves an absolute storage URL as it is", () => {
    const url = "https://bucket.s3.eu-west-1.amazonaws.com/2026/10/a.png";
    expect(copyableMediaUrl(url)).toBe(url);
  });
});

/**
 * A 1920 by 800 photo and its thumbnail, as the server sends an item. An item
 * uploaded before image sizes were removed held sizes too; one is added here
 * the way an older response carried it, to show it is not drawn from.
 */
function wide() {
  return {
    url: "/uploads/original.jpg",
    thumbnailUrl: "/uploads/thumb.jpg",
    width: 1920,
    height: 800,
    ...({
      sizes: {
        small: {
          url: "/uploads/small.jpg",
          path: "small.jpg",
          width: 480,
          height: 200,
        },
      },
    } as object),
  };
}

describe("mediaImageSrc for a tile", () => {
  const tile = { purpose: "tile" } as const;

  it("takes the stored thumbnail, whatever sizes an older item carried", () => {
    // The thumbnail is the whole image fitted inside 480 by 480, or for an
    // older item a square: the tile draws either whole, so it is the one
    // light copy a page of many needs.
    expect(mediaImageSrc(wide(), tile)).toBe(
      "/admin/api/media/file/uploads/thumb.jpg"
    );
  });

  it("takes the original only when there is no thumbnail", () => {
    expect(mediaImageSrc({ ...wide(), thumbnailUrl: null }, tile)).toBe(
      "/admin/api/media/file/uploads/original.jpg"
    );
  });
});

describe("mediaImageSrc for a preview", () => {
  it("takes the original", () => {
    // The panel and the viewer show one image at a time, and must show it
    // whole and sharp.
    expect(mediaImageSrc(wide(), { purpose: "preview" })).toBe(
      "/admin/api/media/file/uploads/original.jpg"
    );
  });

  it("takes the original even beside the admin's own thumbnails", () => {
    expect(mediaImageSrc(withAdminThumbnails(), { purpose: "preview" })).toBe(
      "/admin/api/media/file/uploads/original.jpg"
    );
  });
});

/**
 * The photo as the admin's own media answers carry it: with the two small
 * WebP thumbnails made for the list (96 px) and the grid (320 px).
 */
function withAdminThumbnails() {
  return {
    ...wide(),
    thumbnail96Url: "/uploads/thumb-96.webp",
    thumbnail320Url: "/uploads/thumb-320.webp",
  };
}

describe("mediaImageSrc with the admin's own thumbnails", () => {
  it("draws a grid tile from the 320 px one", () => {
    expect(mediaImageSrc(withAdminThumbnails(), { purpose: "tile" })).toBe(
      "/admin/api/media/file/uploads/thumb-320.webp"
    );
  });

  it("draws a list row from the 96 px one", () => {
    expect(mediaImageSrc(withAdminThumbnails(), { purpose: "row" })).toBe(
      "/admin/api/media/file/uploads/thumb-96.webp"
    );
  });

  it("draws a list row from the 320 px one when only that was made", () => {
    // Still lighter than the 480 px thumbnail, and sharp at a row's size.
    const item = { ...withAdminThumbnails(), thumbnail96Url: null };
    expect(mediaImageSrc(item, { purpose: "row" })).toBe(
      "/admin/api/media/file/uploads/thumb-320.webp"
    );
  });

  it("never draws a grid tile from the 96 px one, which a tile would blur", () => {
    const item = { ...withAdminThumbnails(), thumbnail320Url: null };
    expect(mediaImageSrc(item, { purpose: "tile" })).toBe(
      "/admin/api/media/file/uploads/thumb.jpg"
    );
  });
});

describe("mediaImageSrc for an item without the admin's own thumbnails", () => {
  // An item uploaded before they were made, until they are made for it.
  it("draws a list row from the stored thumbnail, as a tile", () => {
    expect(mediaImageSrc(wide(), { purpose: "row" })).toBe(
      "/admin/api/media/file/uploads/thumb.jpg"
    );
  });

  it("draws a list row from the original only when there is no thumbnail", () => {
    expect(
      mediaImageSrc({ ...wide(), thumbnailUrl: null }, { purpose: "row" })
    ).toBe("/admin/api/media/file/uploads/original.jpg");
  });
});

// The admin's session is scoped to `/admin`, so a file on this site's local
// disk is drawn through the admin's own media route, which it reaches.
describe("adminMediaSrc", () => {
  it("draws a file on this site through the admin's media route", () => {
    expect(adminMediaSrc("/uploads/2026/10/a b.png")).toBe(
      "/admin/api/media/file/uploads/2026/10/a b.png"
    );
  });

  it("leaves an address on another host, or of another kind, as it is", () => {
    for (const address of [
      "https://bucket.s3.eu-west-1.amazonaws.com/2026/10/a.png",
      "//cdn.example.com/a.png",
      "data:image/png;base64,AAAA",
      "blob:http://localhost/1234",
    ]) {
      expect(adminMediaSrc(address)).toBe(address);
    }
  });

  it("draws nothing for no address", () => {
    expect(adminMediaSrc(undefined)).toBeUndefined();
    expect(adminMediaSrc(null)).toBeUndefined();
    expect(adminMediaSrc("")).toBe("");
  });

  it("leaves an address already under /admin as it is", () => {
    expect(adminMediaSrc("/admin/api/media/1/raw")).toBe(
      "/admin/api/media/1/raw"
    );
  });
});

describe("mediaPlaceholderColor", () => {
  // The color a picture's space holds while it downloads.
  it("is the item's main color", () => {
    expect(mediaPlaceholderColor({ mainColor: "#1d4ed8" })).toBe("#1d4ed8");
  });

  it("is none for an item without one, which keeps the neutral backdrop", () => {
    expect(mediaPlaceholderColor({ mainColor: null })).toBeUndefined();
    expect(mediaPlaceholderColor({})).toBeUndefined();
  });

  it("is none for anything but a six-digit hex color", () => {
    // Drawn into a style, so nothing else may pass.
    expect(mediaPlaceholderColor({ mainColor: "red" })).toBeUndefined();
    expect(
      mediaPlaceholderColor({ mainColor: "#123;background:url(x)" })
    ).toBeUndefined();
    expect(mediaPlaceholderColor({ mainColor: "#fff" })).toBeUndefined();
  });
});
