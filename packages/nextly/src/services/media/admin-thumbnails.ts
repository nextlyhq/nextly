/**
 * The admin's own media fields, added back to the answers of the admin's
 * gated media mount: each item's two admin thumbnails and its main color.
 *
 * Every media read strips them (`withoutFingerprint`), so the Direct API, a
 * populated upload field and the public media mount never carry them: they
 * are not part of the published media shape. The admin reads them here, for
 * the items an answer already holds, in one read per answer (in chunks of
 * {@link IDS_PER_READ}), never one per item.
 *
 * @module services/media/admin-thumbnails
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { normalizeMediaUrls } from "../../lib/media-variant";

/** The fields the admin's media answers carry beside the published ones. */
export interface AdminThumbnailFields {
  /** The whole image fitted inside a 96 px square, WebP: a list row's picture. */
  thumbnail96Url: string | null;
  /** The whole image fitted inside a 320 px square, WebP: a grid tile's picture. */
  thumbnail320Url: string | null;
  /** The picture's main color, `#rrggbb`, which a tile holds its space with. */
  mainColor: string | null;
}

/** Ids per read, under every dialect's limit on bound parameters. */
const IDS_PER_READ = 500;

/** A stored URL as a page reads it, as every other media URL is handed out. */
function readable(url: unknown): string | null {
  if (typeof url !== "string" || url === "") return null;
  return normalizeMediaUrls({ url }).url ?? null;
}

/** A stored color, as `#rrggbb`, or none. */
function colorOf(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toLowerCase()
    : null;
}

/**
 * `items` with each one's admin fields, read for all of them at once. An
 * item the read does not find (deleted meanwhile) gets none, as does an item
 * stored before they were made.
 */
export async function withAdminThumbnails<T extends { id: string }>(
  adapter: Pick<DrizzleAdapter, "select">,
  items: readonly T[]
): Promise<Array<T & AdminThumbnailFields>> {
  const ids = [...new Set(items.map(item => String(item.id)))];
  const found = new Map<string, AdminThumbnailFields>();
  for (let at = 0; at < ids.length; at += IDS_PER_READ) {
    const rows = await adapter.select<{
      id: unknown;
      thumbnail96Url: unknown;
      thumbnail320Url: unknown;
      mainColor: unknown;
    }>("media", {
      columns: ["id", "thumbnail96Url", "thumbnail320Url", "mainColor"],
      where: {
        and: [
          { column: "id", op: "IN", value: ids.slice(at, at + IDS_PER_READ) },
        ],
      },
    });
    for (const row of rows) {
      found.set(String(row.id), {
        thumbnail96Url: readable(row.thumbnail96Url),
        thumbnail320Url: readable(row.thumbnail320Url),
        mainColor: colorOf(row.mainColor),
      });
    }
  }
  return items.map(item => ({
    ...item,
    ...(found.get(String(item.id)) ?? {
      thumbnail96Url: null,
      thumbnail320Url: null,
      mainColor: null,
    }),
  }));
}

/** One item with its admin fields: `withAdminThumbnails` of one. */
export async function withAdminThumbnailsOf<T extends { id: string }>(
  adapter: Pick<DrizzleAdapter, "select">,
  item: T
): Promise<T & AdminThumbnailFields> {
  const [withFields] = await withAdminThumbnails(adapter, [item]);
  return withFields;
}
