/**
 * Media tables — SQLite.
 *
 * Tables: media, mediaFolders.
 * Moved verbatim from packages/nextly/src/database/schema/sqlite.ts as part of
 * Plan A schemas consolidation. No behavior change.
 *
 * Cross-table `relations()` blocks live in `../_dialect-bundles/sqlite.relations.ts` and are
 * re-exported at the bottom of this file. See `./postgres.ts` for the
 * rationale.
 *
 * @module schemas/media/sqlite
 * @since v0.0.3-alpha (Plan A — schemas consolidation)
 */

import type { BuildColumns } from "drizzle-orm";
import { sqliteTable, integer, text, index } from "drizzle-orm/sqlite-core";

import { MEDIA_INDEXES, sqliteIndexes } from "../_internal/core-indexes-sqlite";
import { sqliteTagList } from "../_internal/sqlite-tag-list";
import { sqliteTimestamp } from "../_internal/sqlite-timestamp";
import { users } from "../users/sqlite";

/** `media` columns, a fresh builder record per call (see `core-table-contributions`). */
export function mediaColumns() {
  return {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),

    // File identification
    filename: text("filename").notNull(),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),

    // Image/video dimensions
    width: integer("width"),
    height: integer("height"),
    duration: integer("duration"),

    // Storage URLs
    url: text("url").notNull(),
    thumbnailUrl: text("thumbnail_url"),

    // Crop point for smart image cropping (percentage from top-left, 0-100)
    focalX: integer("focal_x"),
    focalY: integer("focal_y"),

    // Metadata
    altText: text("alt_text"),
    caption: text("caption"),
    // A list of tags, kept as JSON text: SQLite has no array type.
    tags: sqliteTagList("tags"),

    // Folder organization (null for root/unorganized files)
    // Note: FK reference uses arrow function for forward reference since mediaFolders is defined later
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    folderId: text("folder_id").references((): any => mediaFolders.id, {
      onDelete: "set null",
    }),

    // Ownership and timestamps
    // Nullable: CLI seeds, data imports, and other system-context uploads
    // may not have a user to attribute the upload to.
    // Deleting the user empties the uploader and keeps the file, whatever
    // path removes the user row: an asset library is the site's, and only
    // the attribution belonged to the person.
    uploadedBy: text("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    uploadedAt: sqliteTimestamp("uploaded_at"),
    updatedAt: sqliteTimestamp("updated_at"),

    // The SHA-256 of the stored file's bytes, as 64 lowercase hex characters:
    // what tells two records of one file apart from two files. Null for a
    // record stored before fingerprints, until the background fill reaches it.
    // Last, as `nextly migrate` adds it to an existing table, so a new install
    // and an upgraded one hold the same columns in the same order.
    sha256: text("sha256"),

    // The admin-only thumbnails, the whole image fitted inside a 96 and a 320
    // px square in WebP, and the picture's main color as `#rrggbb`, made at
    // upload and on Replace for the library's rows and tiles. Never offered to
    // the website. Null where no image processing made them, and for a record
    // stored before they were made. Last, as `nextly migrate` adds them to an
    // existing table.
    thumbnail96Url: text("thumbnail_96_url"),
    thumbnail320Url: text("thumbnail_320_url"),
    mainColor: text("main_color"),
  };
}

/** `media` indexes, from `MEDIA_INDEXES`. */
export function mediaExtraConfig(
  t: BuildColumns<"media", ReturnType<typeof mediaColumns>, "sqlite">
) {
  return sqliteIndexes(MEDIA_INDEXES, t);
}

/**
 * Media table for storing uploaded files and images
 *
 * Supports various storage backends (Vercel Blob, S3, R2, local filesystem)
 * Stores file metadata in database, actual files in configured storage
 *
 * SQLite variant - uses TEXT for timestamps and JSON as text
 */
export const media = sqliteTable("media", mediaColumns(), mediaExtraConfig);

/**
 * Media Folders table for organizing media files (SQLite)
 *
 * Supports nested folder hierarchy for better media organization.
 * Folders can contain subfolders and media files.
 */
export const mediaFolders = sqliteTable(
  "media_folders",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),

    // Folder information
    name: text("name").notNull(),
    description: text("description"),

    // Hierarchy
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parentId: text("parent_id").references((): any => mediaFolders.id, {
      onDelete: "cascade",
    }), // Null for root folders

    // Ownership and timestamps
    // Empty when no signed-in user made the folder, or once its creator is
    // deleted: the folder, its subfolders (whoever made them) and the media
    // filed in them all stay.
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  t => [
    index("media_folders_parent_id_idx").on(t.parentId),
    index("media_folders_created_by_idx").on(t.createdBy),
    index("media_folders_created_at_idx").on(t.createdAt),
  ]
);
