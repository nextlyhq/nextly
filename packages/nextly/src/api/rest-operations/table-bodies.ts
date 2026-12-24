/**
 * The request bodies of the REST operations whose handlers read a body that no schema of their
 * own describes: an entry's or a Single's data, which stays a generic object until each
 * collection's fields describe it, and the few bodies their handlers check by hand. The bodies a
 * handler parses with a schema of its own are that schema, imported where the table's rows name
 * them, so the document and the handler read one declaration.
 *
 * @module api/rest-operations/table-bodies
 * @experimental
 */
import { z } from "zod";

import {
  RestoreFieldsInput,
  VersionInput,
} from "../../dispatcher/helpers/version-input";

/** A document's data: its field values by name, generic until its fields describe it. */
export const DOCUMENT_DATA = z
  .record(z.string(), z.unknown())
  .describe("The entry's or Single's data: its field values by name.");

/** What an autosave keeps: the editor's form values as they are, unvalidated. */
export const AUTOSAVE_SNAPSHOT = z
  .record(z.string(), z.unknown())
  .describe("The editor's unsaved form values, kept as they are.");

/**
 * The version a lifecycle or history request was made from (`_rev`, `_overwrite`), the body
 * `versionInputOf` reads. No body is the same as an empty one.
 */
export const VERSION_BODY = VersionInput.optional();

/** A restore's body: the version it was made from, and the fields it restores (all, if none). */
export const RESTORE_BODY = VersionInput.extend(
  RestoreFieldsInput.shape
).optional();

/** A duplicate's body: values the copy takes in place of the original's. */
export const DUPLICATE_BODY = z
  .object({ overrides: DOCUMENT_DATA.optional() })
  .optional();

/** A bulk update by id: the entries, the values each takes, and each one's version where given. */
export const BULK_UPDATE_BODY = z.object({
  ids: z.array(z.string()).min(1),
  data: DOCUMENT_DATA,
  revs: z.unknown().optional().describe("Each entry's version, by id."),
});

/** An update of every entry a query finds: the query, the values, at most how many, versions. */
export const UPDATE_BY_QUERY_BODY = z.object({
  where: z.record(z.string(), z.unknown()),
  data: DOCUMENT_DATA,
  limit: z
    .number()
    .int()
    .optional()
    .describe("At most this many (1000 if none)."),
  revs: z.unknown().optional().describe("Each entry's version, by id."),
});

/** A bulk delete by id. */
export const BULK_DELETE_BODY = z.object({ ids: z.array(z.string()).min(1) });

/**
 * A version's name: a string, null to clear it, or left out to leave it as it is (a PATCH changes
 * only what it names).
 */
export const VERSION_LABEL_BODY = z.object({
  label: z.string().nullable().optional(),
});

/** The person's own profile fields a profile update may change (`updateCurrentUser`). */
export const PROFILE_BODY = z.object({
  name: z.string().optional(),
  image: z.string().optional(),
  interfaceLanguage: z.string().nullable().optional(),
});
