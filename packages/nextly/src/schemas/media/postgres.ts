/**
 * Media tables — PostgreSQL.
 *
 * Tables: media, mediaFolders.
 * Moved verbatim from packages/nextly/src/database/schema/postgres.ts as part
 * of Plan A schemas consolidation. No behavior change.
 *
 * Drizzle v2 relations for this feature live centrally in
 * `../_dialect-bundles/postgres.relations.ts` (defineRelations).
 * cross-feature import. Re-exported at the bottom so namespace consumers
 * see them.
 *
 * @module schemas/media/postgres
 * @since v0.0.3-alpha (Plan A — schemas consolidation)
 */

import {
  pgTable,
  text,
  timestamp,
  integer,
  index,
  varchar,
  type AnyPgColumn,
  type PgBuildExtraConfigColumns,
} from "drizzle-orm/pg-core";

import { MEDIA_INDEXES, pgIndexes } from "../_internal/core-indexes-postgres";
import { users } from "../users/postgres";

/** `media` columns, a fresh builder record per call (see `core-table-contributions`). */
export function mediaColumns() {
  return {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),

    // File identification
    filename: varchar("filename", { length: 255 }).notNull(), // Stored filename (UUID-based or storage-generated)
    originalFilename: varchar("original_filename", { length: 255 }).notNull(), // User's original filename
    mimeType: varchar("mime_type", { length: 100 }).notNull(), // "image/png", "video/mp4", "application/pdf"
    size: integer("size").notNull(), // File size in bytes

    // Image/video dimensions (null for non-media files)
    width: integer("width"),
    height: integer("height"),
    duration: integer("duration"), // Video duration in seconds

    // Storage URLs
    url: text("url").notNull(), // Public URL to access the file
    thumbnailUrl: text("thumbnail_url"), // Optimized thumbnail URL (300x300)

    // Crop point for smart image cropping (percentage from top-left, 0-100)
    focalX: integer("focal_x"), // Horizontal position (0=left, 100=right)
    focalY: integer("focal_y"), // Vertical position (0=top, 100=bottom)

    // Metadata for accessibility and searchability
    altText: text("alt_text"), // Alt text for images (accessibility)
    caption: text("caption"), // Optional caption/description
    tags: text("tags").array(), // Array of tags for organization and search

    // Folder organization (null for root/unorganized files).
    // Self-reference uses an explicit return type to break TS's
    // circular inference; AnyPgColumn matches Drizzle's references()
    // callback contract without the bare `any`.
    folderId: text("folder_id").references((): AnyPgColumn => mediaFolders.id, {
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
    uploadedAt: timestamp("uploaded_at", { withTimezone: false })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: false })
      .defaultNow()
      .notNull(),

    // The SHA-256 of the stored file's bytes, as 64 lowercase hex characters:
    // what tells two records of one file apart from two files. Null for a
    // record stored before fingerprints, until the background fill reaches it.
    // Last, as `nextly migrate` adds it to an existing table, so a new install
    // and an upgraded one hold the same columns in the same order.
    sha256: varchar("sha256", { length: 64 }),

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
  t: PgBuildExtraConfigColumns<ReturnType<typeof mediaColumns>>
) {
  return pgIndexes(
    [
      ...MEDIA_INDEXES,
      // Search by tags.
      { name: "media_tags_idx", columns: ["tags"] },
    ] as const,
    t
  );
}

/**
 * Media table for storing uploaded files and images
 *
 * Supports various storage backends (Vercel Blob, S3, R2, local filesystem)
 * Stores file metadata in database, actual files in configured storage
 *
 * @example
 * const media = await db.insert(media).values({
 *   filename: 'abc123.png',
 *   originalFilename: 'profile-photo.png',
 *   mimeType: 'image/png',
 *   size: 102400,
 *   width: 1920,
 *   height: 1080,
 *   url: 'https://blob.vercel-storage.com/abc123.png',
 *   uploadedBy: userId,
 * });
 */
export const media = pgTable("media", mediaColumns(), mediaExtraConfig);

/**
 * Media Folders table for organizing media files
 *
 * Supports nested folder hierarchy for better media organization.
 * Folders can contain subfolders and media files.
 *
 * @example
 * ```typescript
 * // Create a folder
 * await db.insert(mediaFolders).values({
 *   name: 'Product Images',
 *   description: 'All product photos',
 *   createdBy: userId,
 * });
 *
 * // Create a subfolder
 * await db.insert(mediaFolders).values({
 *   name: 'Electronics',
 *   parentId: productImagesId,
 *   createdBy: userId,
 * });
 * ```
 */
export const mediaFolders = pgTable(
  "media_folders",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),

    // Folder information
    name: varchar("name", { length: 255 }).notNull(), // Folder name
    description: text("description"), // Optional description

    // Hierarchy. Self-reference uses AnyPgColumn (see folderId comment).
    parentId: text("parent_id").references((): AnyPgColumn => mediaFolders.id, {
      onDelete: "cascade",
    }), // Null for root folders

    // Ownership and timestamps
    // Empty when no signed-in user made the folder, or once its creator is
    // deleted: the folder, its subfolders (whoever made them) and the media
    // filed in them all stay.
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: false })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: false })
      .defaultNow()
      .notNull(),
  },
  t => [
    index("media_folders_parent_id_idx").on(t.parentId), // For querying subfolders
    index("media_folders_created_by_idx").on(t.createdBy), // For filtering by creator
    index("media_folders_created_at_idx").on(t.createdAt), // For sorting by creation date
  ]
);
