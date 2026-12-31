/**
 * Form Files collection
 *
 * The files visitors send with a form: private files, kept in the site's
 * storage for private files and never in the media library. No public
 * address serves one. Staff open one only through Nextly's checked download,
 * which applies this collection's read rule and records who downloaded it.
 *
 * Only the plugin writes here (`ctx.files`): no caller may create, change or
 * delete a file through Nextly's routes. Reading needs this collection's own
 * read permission, which the preset roles hold, and the permission to read
 * the plugin's submissions, so a person who may not read submissions cannot
 * open the files sent with them.
 *
 * `form-uploads` records which form, field and submission each file is for:
 * this collection holds the bytes, that one the claims.
 *
 * A file moved here from the media library, sent before visitors' files were
 * private, names the media item it was copied from (`movedFrom`), so a move
 * stopped partway finds its copy again rather than making a second.
 *
 * @module collections/files
 */

import { text, type CollectionConfig } from "@nextlyhq/plugin-sdk";

import type { ResolvedFormBuilderConfig } from "../types";

/** The slug the visitors' files are kept under. */
export const FORM_FILES_SLUG = "form-files";

/**
 * The largest file a collection of files may take: the largest size every
 * supported database records. A larger `uploads.maxFileSize` is held to it.
 */
const LARGEST_FILE = 2_147_483_647;

/**
 * The file types a visitor may send when a form's field takes them: images,
 * documents, spreadsheets, slides, plain text, audio, video and zip archives.
 * Each is a type a browser does not run as a page or a script. The field's
 * own `accept`, or the plugin's `uploads.allowedMimeTypes`, then narrows it.
 */
const SAFE_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/bmp",
  "image/tiff",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/rtf",
  "text/plain",
  "text/csv",
  "text/markdown",
  "text/calendar",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/webm",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "application/zip",
];

/** A MIME type written exactly, as a collection of files takes one. */
const EXACT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/**
 * Types no collection of files takes, as a browser may run them as a page or
 * a script. Nextly refuses a site that lists one, so one named in
 * `uploads.allowedMimeTypes` is left out here rather than stop the site.
 */
const RUNNABLE_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "image/svg+xml",
  "application/xml",
  "text/xml",
]);

/**
 * The types the collection takes: the safe list, and each type the site's
 * `uploads.allowedMimeTypes` names exactly that is not one a browser runs. A
 * pattern (`image/*`) or an extension adds nothing: the safe list already
 * holds the types such a pattern means.
 */
export function formFileTypes(allowed: readonly string[]): string[] {
  const types = new Set(SAFE_TYPES);
  for (const raw of allowed) {
    const type = raw.trim().toLowerCase();
    if (EXACT_TYPE.test(type) && !RUNNABLE_TYPES.has(type)) types.add(type);
  }
  return [...types];
}

/** The largest file the collection takes: `uploads.maxFileSize`, held to what a collection of files may record. */
export function formFilesMaxSize(config: ResolvedFormBuilderConfig): number {
  return Math.min(Math.max(1, config.uploads.maxFileSize), LARGEST_FILE);
}

/** Nobody may write here through Nextly's routes; the plugin writes as itself. */
const nobody = () => false;

/**
 * The form files collection. `submissionsSlug` answers the slug the site
 * installed the submissions under, read each time the rule runs, so a renamed
 * collection is judged by its own permission.
 */
export function formFilesCollection(
  config: ResolvedFormBuilderConfig,
  submissionsSlug: () => string
): CollectionConfig {
  return {
    slug: FORM_FILES_SLUG,
    labels: { singular: "Form file", plural: "Form files" },
    internal: true,
    // A visitor's file is not an event a site announces.
    webhooks: false,
    files: {
      visibility: "private",
      accept: formFileTypes(config.uploads.allowedMimeTypes),
      maxSize: formFilesMaxSize(config),
    },
    access: {
      // Nextly checks this collection's own read permission first; this
      // adds the submissions' one.
      read: ({ permissions }) =>
        permissions.includes(`read-${submissionsSlug()}`),
      create: nobody,
      update: nobody,
      delete: nobody,
    },
    fields: [
      // The form's id and the file field's name it was sent for, kept once
      // for every language: they are keys, not words.
      text({ name: "form", localized: false }),
      text({ name: "field", localized: false }),
      // The media item a file sent before visitors' files were private was
      // copied from, on its move here; empty on every file sent since.
      text({ name: "movedFrom", localized: false }),
    ],
    indexes: [
      // One copy per media item: a move run twice, or by two runners at
      // once, cannot keep two.
      { fields: ["movedFrom"], unique: true },
    ],
  };
}
