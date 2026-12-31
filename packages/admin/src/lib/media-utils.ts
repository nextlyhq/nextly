import { mediaCategoryOf } from "nextly/media-categories";

import type { MediaType } from "@admin/types/media";

/**
 * Determine media type from MIME type: core's one answer, which the library
 * query narrows to a type by too, so a badge and a filter agree.
 *
 * @param mimeType - MIME type string (e.g., "image/png"), or null/undefined
 * @returns MediaType enum value
 */
export function getMediaType(mimeType: string | null | undefined): MediaType {
  return mediaCategoryOf(mimeType);
}

/**
 * Format a file size in bytes to a human-readable string.
 *
 * @param bytes - File size in bytes
 * @returns Formatted string (e.g., "2.4 MB")
 */
export function formatFileSize(bytes: number): string {
  // Handle edge cases
  if (!Number.isFinite(bytes) || bytes < 0) return "Invalid size";
  if (bytes === 0) return "0 Bytes";

  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(k)),
    sizes.length - 1
  );
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/**
 * Get Badge variant for a media type.
 *
 * @param type - Media type
 * @returns Badge variant name
 */
export function getMediaTypeBadgeVariant(
  type: MediaType
): "success" | "primary" | "default" | "warning" {
  switch (type) {
    case "image":
      return "success";
    case "video":
      return "primary";
    case "document":
      return "default";
    case "audio":
      return "warning";
    default:
      return "default";
  }
}

/**
 * A media URL as the library copies it: absolute, so it still works pasted
 * into an email or another application. Local storage serves a path
 * (`/uploads/...`), which is made absolute on the page's own origin, where
 * the admin is serving that path; a cloud storage URL is already absolute.
 */
export function copyableMediaUrl(url: string): string {
  return new URL(url, window.location.origin).href;
}

/**
 * Where the admin's media route serves a stored file by its address: the
 * gated mount, which the signed-in session reaches.
 */
const GATED_FILE_BASE = "/admin/api/media/file";

/**
 * The address the admin draws a stored media file from. The one place it is
 * decided, for every image the admin shows from the media library.
 *
 * A file kept on this site's local disk has an address on this site
 * (`/uploads/2026/04/photo.jpg`), served by the uploads route, which the
 * admin's session never reaches: its cookie is scoped to `/admin`. On a site
 * whose visitors may not read media, that route refuses everyone without a
 * credential, the admin included. So such an address is drawn through the
 * admin's own media route (`/admin/api/media/file/uploads/...`), which checks
 * the signed-in person may read media and keeps the answer private. The
 * server finds the file by the address, as the uploads route does, and sends
 * any other address on this site on to itself.
 *
 * An address on another host (cloud storage), a `data:` or `blob:` address,
 * and one already under `/admin` are drawn as they are.
 *
 * @param address - A stored media address, as an item's `url` or `thumbnailUrl` gives it; none draws nothing
 */
export function adminMediaSrc(address: string): string;
export function adminMediaSrc(
  address: string | null | undefined
): string | undefined;
export function adminMediaSrc(
  address: string | null | undefined
): string | undefined {
  // No address (no avatar, no image) draws nothing.
  if (address === null || address === undefined) return undefined;
  if (!address.startsWith("/") || address.startsWith("//")) return address;
  if (address === "/admin" || address.startsWith("/admin/")) return address;
  return `${GATED_FILE_BASE}${address}`;
}

/** What `mediaImageSrc` reads from an item. */
export interface MediaImageSource {
  url: string;
  thumbnailUrl?: string | null;
  thumbnail96Url?: string | null;
  thumbnail320Url?: string | null;
}

/**
 * What an image is drawn for: a `tile`, one of a page of many in the grid,
 * the media picker or an upload field; a `row`, a list row's small picture;
 * or a `preview`, one image on its own (the details panel, the viewer, the
 * edit dialog).
 */
export type MediaImagePurpose = "tile" | "row" | "preview";

/**
 * Where to draw an item's image from, for what it is drawn for. The one place
 * the choice is made.
 *
 * - A preview shows one image, whole and sharp: the original file.
 * - A tile takes the admin's 320 px thumbnail, at every screen density: the
 *   whole image fitted inside 320 by 320, WebP, sharp at a tile's size and a
 *   fraction of the 480 px one's bytes. Never the 96 px one, which a tile
 *   would blur.
 * - A row takes the admin's 96 px thumbnail, and the 320 px one when only
 *   that was made: either is sharp at a row's size.
 * - An item without them (uploaded before they were made, until they are
 *   made for it) is drawn from the stored 480 px thumbnail, as before; and
 *   from the original only when it has no thumbnail at all.
 */
export function mediaImageSrc(
  media: MediaImageSource,
  { purpose }: { purpose: MediaImagePurpose }
): string {
  if (purpose === "preview") return adminMediaSrc(media.url);
  const sized =
    purpose === "row"
      ? (media.thumbnail96Url ?? media.thumbnail320Url)
      : media.thumbnail320Url;
  return adminMediaSrc(sized ?? media.thumbnailUrl ?? media.url);
}

/** A color as the server records an item's main color: `#rrggbb`. */
const MAIN_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * The color a picture's space holds while it downloads: the item's main
 * color, or none, which leaves the neutral backdrop. It is drawn into a
 * style, so only a six-digit hex color passes.
 *
 * @param media - The item, as the admin's media answers carry it
 */
export function mediaPlaceholderColor(media: {
  mainColor?: string | null;
}): string | undefined {
  const color = media.mainColor;
  return typeof color === "string" && MAIN_COLOR.test(color)
    ? color
    : undefined;
}

/**
 * The day an item was uploaded, as the library shows it in the list's column
 * and in the details panel. One formatter, so the two never disagree.
 */
export function formatUploadedDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
