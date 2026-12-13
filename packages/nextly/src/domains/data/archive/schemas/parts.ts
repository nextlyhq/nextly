/**
 * What each part of a `.nextly` file holds: the schema, an entry line, a
 * Single, a version line, a media folder and record, a settings file and a
 * plugin's row.
 *
 * Content (entries, Singles and their versions) is written as documents by
 * field name, the way the site's own reads return them, never as rows: each
 * database stores a collection in tables of its own shape, so only the
 * documents are the same on all three. Settings and plugin rows are rows of
 * fixed tables, written by their column names as the database names them,
 * which is what their labels are keyed by.
 *
 * @module domains/data/archive/schemas/parts
 */
import { z } from "zod";

import {
  countSchema,
  idSchema,
  instantSchema,
  jsonValueSchema,
  languageCodeSchema,
  nameSchema,
  sha256Schema,
  valuesSchema,
} from "./common";

/** A status as the site stores it: `draft`, `published`, or a workflow's own. */
const statusSchema = z.string().min(1).max(64);

/** One collection, Single or field group as the schema part describes it. */
const describedEntitySchema = z.strictObject({
  slug: nameSchema,
  schemaHash: z
    .string()
    .max(128)
    .nullable()
    .describe("The site's own hash of the entity's fields."),
  localized: z.boolean(),
  status: z.boolean(),
  versions: z.boolean(),
  fields: z
    .array(jsonValueSchema)
    .describe("The fields, as the site's schema registry stores them."),
});

/**
 * `schema/schema.json`: the site's collections, Singles and field groups.
 * An import reads it to check the site it writes to has the same ones, and
 * never applies it: a collection the site lacks is a deploy to make first.
 */
export const schemaPartSchema = z.strictObject({
  collections: z.array(describedEntitySchema),
  singles: z.array(describedEntitySchema),
  fieldGroups: z.array(describedEntitySchema),
});

/** A pending change not yet published: one language's, or the shared one. */
const workingDraftSchema = z.strictObject({
  locale: languageCodeSchema
    .nullable()
    .describe(
      "The language it holds; null for the shared part or a document with no languages."
    ),
  snapshot: jsonValueSchema,
  createdBy: idSchema.nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
  changedLocales: z.array(languageCodeSchema).nullable(),
  sharedChanged: z.boolean().nullable(),
});

/** One language of a translated document. */
const languageSchema = z.strictObject({
  status: statusSchema
    .nullable()
    .describe(
      "The language's own status, where each language is published on its own."
    ),
  values: valuesSchema.describe(
    "The translated fields' values in this language."
  ),
});

/** What an entry and a Single both carry before their values. */
const documentHead = {
  id: idSchema,
  status: statusSchema.nullable(),
  createdAt: instantSchema.nullable(),
  updatedAt: instantSchema.nullable(),
  firstPublishedAt: instantSchema.nullable(),
};

/** What an entry and a Single both carry from their values on. */
const documentValues = {
  values: valuesSchema.describe(
    "The values every language shares: every value, where there are no languages."
  ),
  languages: z
    .record(languageCodeSchema, languageSchema)
    .describe("Each language the document has, by code."),
  workingDrafts: z.array(workingDraftSchema),
};

/** One line of `content/<collection>/<n>.ndjson`: one entry. */
export const entryLineSchema = z.strictObject({
  ...documentHead,
  createdBy: idSchema
    .nullable()
    .describe("The id of the person who made the entry."),
  ...documentValues,
});

/** `singles/<slug>.json`: one Single. */
export const singlePartSchema = z.strictObject({
  ...documentHead,
  ...documentValues,
});

/** One line of `versions/<slug>/<n>.ndjson`: one version of a document. */
export const versionLineSchema = z.strictObject({
  entryId: idSchema,
  versionNo: z.int().min(1),
  status: statusSchema,
  locale: languageCodeSchema.nullable(),
  snapshot: jsonValueSchema,
  label: z.string().nullable(),
  sourceVersionNo: z.int().min(1).nullable(),
  createdBy: idSchema.nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
  fieldSources: z.record(z.string(), z.int()).nullable(),
  changedLocales: z.array(languageCodeSchema).nullable(),
  sharedChanged: z.boolean().nullable(),
});

/** One line of `media/folders.ndjson`: one media folder. */
export const mediaFolderLineSchema = z.strictObject({
  id: idSchema,
  name: z.string().max(255),
  description: z.string().nullable(),
  parentId: idSchema.nullable(),
  createdBy: idSchema.nullable(),
  createdAt: instantSchema.nullable(),
  updatedAt: instantSchema.nullable(),
});

/** One line of `media/index.ndjson`: one media record. */
export const mediaRecordLineSchema = z.strictObject({
  id: idSchema,
  sha256: sha256Schema
    .nullable()
    .describe(
      "The SHA-256 of the file's bytes as read when the archive was made: its path is media/files/<sha256>. Null when the site's storage held no file for the record."
    ),
  filename: z.string().max(255),
  originalFilename: z.string().max(255),
  mimeType: z.string().max(100),
  size: countSchema,
  width: z.int().nullable(),
  height: z.int().nullable(),
  duration: z.int().nullable(),
  url: z
    .string()
    .describe(
      "The address the file had on the site it came from, so references to it can be moved to its new one."
    ),
  thumbnailUrl: z.string().nullable(),
  thumbnail96Url: z.string().nullable(),
  thumbnail320Url: z.string().nullable(),
  focalX: z.int().nullable(),
  focalY: z.int().nullable(),
  altText: z.string().nullable(),
  caption: z.string().nullable(),
  tags: z.array(z.string()).nullable(),
  folderId: idSchema.nullable(),
  uploadedBy: idSchema.nullable(),
  uploadedAt: instantSchema.nullable(),
  updatedAt: instantSchema.nullable(),
  mainColor: z.string().nullable(),
});

/**
 * `settings/content.json` and `settings/site.json`: settings rows by table,
 * each by its column names. Only the columns whose labels let them go are
 * there.
 */
export const settingsPartSchema = z.strictObject({
  tables: z.record(nameSchema, z.array(valuesSchema)),
});

/** One line of `plugins/<plugin>/<table>/<n>.ndjson`: one row, by column name. */
export const pluginRowLineSchema = valuesSchema;
