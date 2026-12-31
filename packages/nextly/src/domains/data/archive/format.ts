/**
 * The `.nextly` archive format: its name, its version, and where each part
 * sits inside the file.
 *
 * A `.nextly` file is a tar stream. Its first entry is `manifest.json`, so a
 * reader learns what the file holds, and checks the format version, before it
 * reads anything else. Every other entry is a part the manifest lists with its
 * SHA-256, or a media file named by the SHA-256 of its bytes:
 *
 * ```
 * manifest.json
 * schema/schema.json                  collections, Singles and field groups
 * settings/content.json               settings that move with content
 * settings/site.json                  settings of this site only (a backup)
 * content/<collection>/<n>.ndjson     one entry per line
 * singles/<slug>.json                 one Single
 * versions/collections/<slug>/<n>.ndjson  one version per line, when asked for
 * versions/singles/<slug>/<n>.ndjson       the same, for a Single
 * media/folders.ndjson                one media folder per line
 * media/index.ndjson                  one media record per line
 * plugins/<plugin>/<table>/<n>.ndjson one row per line, through the plugin's hook
 * media/files/<sha256>                each file once; absent when left out
 * ```
 *
 * The version is a whole number that goes up by one with each change a reader
 * of the previous version could not take. An older archive is brought up to
 * this version step by step as it is read (`upgrade-steps.ts`), so every
 * archive a release could write, a later release can read.
 *
 * @module domains/data/archive/format
 */

/** The `format` every manifest names, so another tool's tar is told apart. */
export const ARCHIVE_FORMAT = "nextly-archive";

/** The version this release writes, and the newest it reads. */
export const ARCHIVE_FORMAT_VERSION = 1;

/** The first entry of every archive. */
export const MANIFEST_PATH = "manifest.json";

/** Where the description of the site's collections, Singles and field groups is. */
export const SCHEMA_PATH = "schema/schema.json";

/** Where the media records are, one per line. */
export const MEDIA_INDEX_PATH = "media/index.ndjson";

/** Where the media folders are, one per line. */
export const MEDIA_FOLDERS_PATH = "media/folders.ndjson";

/** The folder each media file is stored in, under its SHA-256. */
const MEDIA_FILES_DIR = "media/files/";

/**
 * Whether a setting moves with content to another site, or describes this
 * site and travels only in a backup of it.
 */
export type SettingsMark = "content" | "site";

/** Where each mark's settings are. */
export const SETTINGS_PATHS: Readonly<Record<SettingsMark, string>> = {
  content: "settings/content.json",
  site: "settings/site.json",
};

/**
 * The most bytes one NDJSON part holds before the writer starts the next,
 * unless a single line is longer. Bounded so one part is one step's work and
 * a reader holds at most one part's line at a time.
 */
export const PART_MAX_BYTES = 8 * 1024 * 1024;

/** The most lines one NDJSON part holds before the writer starts the next. */
export const PART_MAX_LINES = 1000;

/**
 * The longest manifest a reader accepts. A manifest lists every part, so it
 * grows with the site; past this the file is refused rather than held.
 */
export const MANIFEST_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The longest single line, or single JSON part, a reader accepts. One entry
 * with all its languages is one line, so this is a bound on one entry.
 */
export const LINE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * A path segment as the archive spells it. Slugs and table names already
 * keep to letters, digits, `-` and `_`; a plugin's name may carry `@` and
 * `/`, which are escaped so every part sits exactly where its kind says.
 */
function segment(name: string): string {
  return encodeURIComponent(name);
}

/** The `n`th part (from 1) of a collection's entries. */
export function contentPartPath(collection: string, n: number): string {
  return `content/${segment(collection)}/${n}.ndjson`;
}

/** A Single's part. */
export function singlePartPath(slug: string): string {
  return `singles/${segment(slug)}.json`;
}

/** The `n`th part (from 1) of a collection's or a Single's version history. */
export function versionsPartPath(
  scope: "collection" | "single",
  slug: string,
  n: number
): string {
  // Apart by kind: a collection and a Single may carry the same slug.
  const folder = scope === "collection" ? "collections" : "singles";
  return `versions/${folder}/${segment(slug)}/${n}.ndjson`;
}

/** The `n`th part (from 1) of a plugin table's rows. */
export function pluginPartPath(
  plugin: string,
  table: string,
  n: number
): string {
  return `plugins/${segment(plugin)}/${segment(table)}/${n}.ndjson`;
}

/** Where a media file with this SHA-256 is stored. */
export function mediaFilePath(sha256: string): string {
  return `${MEDIA_FILES_DIR}${sha256}`;
}

/** The SHA-256 a media file's path names, or `undefined` for any other path. */
export function mediaFileHashOf(path: string): string | undefined {
  if (!path.startsWith(MEDIA_FILES_DIR)) return undefined;
  const hash = path.slice(MEDIA_FILES_DIR.length);
  return /^[0-9a-f]{64}$/.test(hash) ? hash : undefined;
}
