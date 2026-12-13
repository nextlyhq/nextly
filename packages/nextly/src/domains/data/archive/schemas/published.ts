/**
 * The archive format's JSON Schemas, as they are published.
 *
 * The zod schemas in this folder are the only definition of the format: the
 * writer checks what it writes against them, the reader checks what it reads,
 * and the JSON Schemas under `docs/data/archive-format/` are made from them
 * here. `scripts/check-archive-schemas.mjs` makes them again and fails when a
 * published file differs, so a change to the format cannot reach the code
 * without reaching the published schema too.
 *
 * Each schema is published under its own file and `$id`, versioned with the
 * format: a format version that changes a schema publishes it under the new
 * version's `$id`.
 *
 * @module domains/data/archive/schemas/published
 */
import { z } from "zod";

import { ARCHIVE_FORMAT_VERSION } from "../format";

import { archiveManifestSchema } from "./manifest";
import {
  entryLineSchema,
  mediaFolderLineSchema,
  mediaRecordLineSchema,
  pluginRowLineSchema,
  schemaPartSchema,
  settingsPartSchema,
  singlePartSchema,
  versionLineSchema,
} from "./parts";

/** One published schema: what it describes, and the zod schema it is made from. */
interface PublishedSchema {
  readonly title: string;
  readonly description: string;
  readonly schema: z.ZodType;
}

/** Every published schema, by the name its file takes (`<name>.schema.json`). */
export const PUBLISHED_ARCHIVE_SCHEMAS: Readonly<
  Record<string, PublishedSchema>
> = {
  manifest: {
    title: "Nextly archive manifest",
    description:
      "manifest.json, the first entry of a .nextly file: what it holds, and the SHA-256 of every part.",
    schema: archiveManifestSchema,
  },
  schema: {
    title: "Nextly archive schema part",
    description:
      "schema/schema.json: the collections, Singles and field groups of the site the file came from.",
    schema: schemaPartSchema,
  },
  entry: {
    title: "Nextly archive entry line",
    description:
      "One line of content/<collection>/<n>.ndjson: one entry, with every language.",
    schema: entryLineSchema,
  },
  single: {
    title: "Nextly archive Single",
    description: "singles/<slug>.json: one Single, with every language.",
    schema: singlePartSchema,
  },
  version: {
    title: "Nextly archive version line",
    description:
      "One line of versions/collections/<slug>/<n>.ndjson or versions/singles/<slug>/<n>.ndjson: one version of an entry or a Single.",
    schema: versionLineSchema,
  },
  "media-folder": {
    title: "Nextly archive media folder line",
    description: "One line of media/folders.ndjson: one media folder.",
    schema: mediaFolderLineSchema,
  },
  "media-record": {
    title: "Nextly archive media record line",
    description:
      "One line of media/index.ndjson: one media record, naming its file by SHA-256.",
    schema: mediaRecordLineSchema,
  },
  settings: {
    title: "Nextly archive settings part",
    description:
      "settings/content.json and settings/site.json: settings rows by table, by column name.",
    schema: settingsPartSchema,
  },
  "plugin-row": {
    title: "Nextly archive plugin row line",
    description:
      "One line of plugins/<plugin>/<table>/<n>.ndjson: one row of a plugin's own table, by column name.",
    schema: pluginRowLineSchema,
  },
};

/** The `$id` a published schema has in this format version. */
function publishedSchemaId(name: string): string {
  return `https://nextlyhq.com/schemas/archive/v${ARCHIVE_FORMAT_VERSION}/${name}.schema.json`;
}

/**
 * Each published schema as JSON Schema (draft 2020-12), by its file name,
 * ready to be written as the published file is: the same object, in the same
 * key order, every time.
 */
export function archiveJsonSchemas(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, published] of Object.entries(PUBLISHED_ARCHIVE_SCHEMAS)) {
    const { $schema, ...body } = z.toJSONSchema(published.schema, {
      target: "draft-2020-12",
      io: "output",
    });
    out[`${name}.schema.json`] = {
      $schema,
      $id: publishedSchemaId(name),
      title: published.title,
      description: published.description,
      ...body,
    };
  }
  return out;
}
