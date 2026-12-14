/**
 * Each kind of part: the schema its values are checked against, and whether
 * it is one JSON value or one value per line.
 *
 * The writer and the reader both take a part's schema from here, so the two
 * can never check one kind of part against different schemas; and the
 * manifest's counts are worked out from its parts here, once, for the writer
 * to write and the reader to check.
 *
 * @module domains/data/archive/part-kinds
 */
import type { z } from "zod";

import type { ArchiveManifest, ArchivePart } from "./schemas/manifest";
import {
  entryLineSchema,
  mediaFolderLineSchema,
  mediaRecordLineSchema,
  pluginRowLineSchema,
  schemaPartSchema,
  settingsPartSchema,
  singlePartSchema,
  versionLineSchema,
} from "./schemas/parts";

/** A part kind's shape: one JSON value, or one value per line. */
export interface PartKind {
  readonly layout: "json" | "lines";
  readonly schema: z.ZodType;
}

/** Every part kind the manifest can list. */
export const PART_KINDS: Readonly<Record<ArchivePart["kind"], PartKind>> = {
  schema: { layout: "json", schema: schemaPartSchema },
  settings: { layout: "json", schema: settingsPartSchema },
  single: { layout: "json", schema: singlePartSchema },
  content: { layout: "lines", schema: entryLineSchema },
  versions: { layout: "lines", schema: versionLineSchema },
  "media-folders": { layout: "lines", schema: mediaFolderLineSchema },
  "media-index": { layout: "lines", schema: mediaRecordLineSchema },
  plugin: { layout: "lines", schema: pluginRowLineSchema },
};

/** The media files an archive holds: how many, and their bytes. */
export interface MediaFilesHeld {
  readonly files: number;
  readonly fileBytes: number;
}

/**
 * The manifest's counts, from its parts and the media files: entries per
 * collection, Singles, versions, media records and folders, and rows per
 * plugin table.
 */
export function countsOf(
  parts: readonly ArchivePart[],
  media: MediaFilesHeld
): ArchiveManifest["counts"] {
  // Maps, not objects: the names come from an archive a reader is checking,
  // and a name such as `__proto__` must count like any other.
  const entries = new Map<string, number>();
  const pluginRows = new Map<string, Map<string, number>>();
  let singles = 0;
  let versions = 0;
  let records = 0;
  let folders = 0;
  for (const part of parts) {
    switch (part.kind) {
      case "content":
        entries.set(
          part.collection,
          (entries.get(part.collection) ?? 0) + part.lines
        );
        break;
      case "single":
        singles += 1;
        break;
      case "versions":
        versions += part.lines;
        break;
      case "media-index":
        records += part.lines;
        break;
      case "media-folders":
        folders += part.lines;
        break;
      case "plugin": {
        const tables = pluginRows.get(part.plugin) ?? new Map<string, number>();
        tables.set(part.table, (tables.get(part.table) ?? 0) + part.lines);
        pluginRows.set(part.plugin, tables);
        break;
      }
      case "schema":
      case "settings":
        break;
    }
  }
  return {
    entries: Object.fromEntries(entries),
    singles,
    versions,
    media: { records, folders, ...media },
    pluginRows: Object.fromEntries(
      [...pluginRows].map(([plugin, tables]) => [
        plugin,
        Object.fromEntries(tables),
      ])
    ),
  };
}
