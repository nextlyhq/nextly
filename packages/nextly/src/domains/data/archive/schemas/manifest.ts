/**
 * The manifest: the first entry of every `.nextly` file, and the only one a
 * reader needs to say what the file holds.
 *
 * It names the format and its version, which Nextly made the file, from which
 * database (never which site: no file carries a site's stamp or ID), the
 * site's languages and plugins, the options the file
 * was made with, and every part with its SHA-256 and size, so each part is
 * checked against it as it is read. Media files are not listed here: each is
 * stored under the SHA-256 of its bytes, which checks it, and the media index
 * names them.
 *
 * Two profiles share this shape. An `export` carries content and settings to
 * another site and is never encrypted. A `backup` restores this same site,
 * carries what an export never does, and is always encrypted: every part but
 * this manifest, under a key whose fingerprint the manifest holds and whose
 * value it never does. A manifest never holds content or a secret, so it can
 * always be read in the clear.
 *
 * @module domains/data/archive/schemas/manifest
 */
import { z } from "zod";

import { ARCHIVE_FORMAT, ARCHIVE_FORMAT_VERSION } from "../format";

import {
  countSchema,
  instantSchema,
  languageCodeSchema,
  nameSchema,
  partPathSchema,
  sha256Schema,
} from "./common";

/** What every part listed in the manifest says about its bytes. */
const partBytes = {
  path: partPathSchema,
  sha256: sha256Schema.describe("The SHA-256 of the part's bytes as stored."),
  bytes: countSchema.describe("The part's length in bytes."),
};

/**
 * The first path `parts` lists a second time, or `undefined` when each is
 * listed once. The one test of it: the manifest's schema holds the writer and
 * an upgraded manifest to it, and the reader a manifest as it was written.
 */
export function pathListedTwice(
  parts: ReadonlyArray<{ readonly path: string }>
): string | undefined {
  const listed = new Set<string>();
  for (const { path } of parts) {
    if (listed.has(path)) return path;
    listed.add(path);
  }
  return undefined;
}

/** What an NDJSON part adds: how many lines it holds. */
const lines = countSchema.describe("How many lines the part holds.");

/** One part of the archive, by what it holds. */
export const archivePartSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("schema"), ...partBytes }),
  z.strictObject({
    kind: z.literal("settings"),
    mark: z
      .enum(["content", "site"])
      .describe(
        "content: moves with content to another site. site: describes this site only, and is in a backup alone."
      ),
    ...partBytes,
  }),
  z.strictObject({
    kind: z.literal("content"),
    collection: nameSchema,
    ...partBytes,
    lines,
  }),
  z.strictObject({
    kind: z.literal("single"),
    single: nameSchema,
    ...partBytes,
  }),
  z.strictObject({
    kind: z.literal("versions"),
    scope: z
      .enum(["collection", "single"])
      .describe("Whether the history is a collection's or a Single's."),
    of: nameSchema.describe("The collection's or Single's slug."),
    ...partBytes,
    lines,
  }),
  z.strictObject({ kind: z.literal("media-folders"), ...partBytes, lines }),
  z.strictObject({ kind: z.literal("media-index"), ...partBytes, lines }),
  z.strictObject({
    kind: z.literal("plugin"),
    plugin: nameSchema,
    table: nameSchema.describe("The table's name in the database."),
    ...partBytes,
    lines,
  }),
]);

/** Someone a file was made by or for. */
const actorSchema = z.strictObject({
  kind: z
    .enum(["person", "agent", "system"])
    .describe(
      "person: someone signed in. agent: an AI agent or an API key acting for someone. system: Nextly itself, such as a scheduled run."
    ),
  id: z.string().max(255).nullable(),
  name: z.string().max(255).nullable(),
});

/** Why a plugin's tables are not in the file. */
const notIncludedReasonSchema = z.enum([
  "no-archive-hook",
  "plugin-disabled",
  "not-in-archive-hook",
]);

/** What names the format, first in every manifest. */
const manifestHead = {
  format: z.literal(ARCHIVE_FORMAT),
  formatVersion: z.literal(ARCHIVE_FORMAT_VERSION),
};

/** Everything after the profile and its encryption: the same in both. */
const manifestBody = {
  nextlyVersion: z
    .string()
    .min(1)
    .max(64)
    .describe("The version of Nextly that made the file."),
  madeAt: instantSchema,
  madeBy: actorSchema.nullable(),
  madeFor: actorSchema
    .nullable()
    .describe(
      "The person the file was made for, when someone made it for them."
    ),
  // The database it was read from, and nothing that names the site: its ID
  // and its environment are the site's stamp, which never leaves the site in
  // a file, and a file carrying them is refused rather than read.
  source: z.strictObject({
    database: z.enum(["postgresql", "mysql", "sqlite"]),
  }),
  schemaHash: sha256Schema.describe(
    "The SHA-256 of the schema part, so a site can tell at once whether its own schema is the same."
  ),
  languages: z
    .strictObject({
      default: languageCodeSchema,
      all: z.array(languageCodeSchema).min(1),
    })
    .nullable()
    .describe("The site's languages; null where the site has none set up."),
  plugins: z.array(z.strictObject({ name: nameSchema, version: z.string() })),
  notIncluded: z
    .array(
      z.strictObject({
        plugin: nameSchema,
        tables: z.array(nameSchema),
        reason: notIncludedReasonSchema,
      })
    )
    .describe("Plugins whose own tables the file leaves out, and why."),
  options: z.strictObject({
    history: z.boolean().describe("Whether version history is in the file."),
    mediaFiles: z
      .boolean()
      .describe("Whether media files are in the file, or only their records."),
  }),
  counts: z.strictObject({
    entries: z.record(nameSchema, countSchema),
    singles: countSchema,
    versions: countSchema,
    media: z.strictObject({
      records: countSchema,
      folders: countSchema,
      files: countSchema,
      fileBytes: countSchema,
    }),
    pluginRows: z.record(nameSchema, z.record(nameSchema, countSchema)),
  }),
  // Each part once: a part listed twice would be read once and counted
  // twice, so the file would say it holds more than it does.
  parts: z
    .array(archivePartSchema)
    .refine(parts => pathListedTwice(parts) === undefined, {
      message: "A part is listed twice.",
    })
    .describe("Every part the file holds, each listed once, in its order."),
};

/** The manifest, by profile. */
export const archiveManifestSchema = z.discriminatedUnion("profile", [
  z.strictObject({
    ...manifestHead,
    profile: z.literal("export"),
    encryption: z.null(),
    ...manifestBody,
  }),
  z.strictObject({
    ...manifestHead,
    profile: z.literal("backup"),
    encryption: z.strictObject({
      algorithm: z.literal("aes-256-gcm"),
      keyFingerprint: sha256Schema.describe(
        "The SHA-256 of the key every part is encrypted under; never the key."
      ),
    }),
    ...manifestBody,
  }),
]);

/** The manifest of one archive. */
export type ArchiveManifest = z.infer<typeof archiveManifestSchema>;

/** One part the manifest lists. */
export type ArchivePart = z.infer<typeof archivePartSchema>;

/** Someone a file was made by or for. */
export type ArchiveActor = z.infer<typeof actorSchema>;
