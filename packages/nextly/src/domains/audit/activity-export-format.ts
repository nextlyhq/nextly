/**
 * The Activity log's export format, `nextly-activity/1`: the JSON file an
 * export writes, and the columns of the CSV one.
 *
 * The JSON file is one object, written as the export walks the log:
 *
 * ```
 * {"format":"nextly-activity/1","exportedAt":"…","filters":{…},"owner":false,"rows":[
 * {…one row…},
 * {…one row…}
 * ],"incomplete":false,"complete":true}
 * ```
 *
 * - `format` comes first, so a reader can check the version before parsing
 *   the rest.
 * - `exportedAt` is when the export began, in the site's time zone.
 * - `filters` are the filters the export was made under, as the read parsed
 *   them: ids, never names.
 * - `owner` says whether rows may carry an IP address and a browser.
 * - Each row is the read's own item, exactly as `GET /api/activity-log`
 *   answers it, one to a line.
 * - `incomplete` says some rows were left out, or name no document, because a check could not be
 *   answered. `complete` is written only after the last row, so a file
 *   without it was cut short.
 *
 * Versioning: adding an optional field keeps `/1`. Removing or renaming a
 * field, or changing what one holds or means, makes `/2`. The schema below
 * is the format, and a snapshot of it makes any change visible in review.
 *
 * @module domains/audit/activity-export-format
 * @experimental
 */
import { z } from "zod";

import { ACTIVITY_TYPES } from "./activity-types";
import { ACTIVITY_SOURCES, ACTOR_KINDS } from "./actor-kinds";

/** The format's name and version, the first thing a JSON export says. */
export const ACTIVITY_EXPORT_FORMAT = "nextly-activity/1";

/** The two formats an export is written in. */
export const ACTIVITY_EXPORT_FORMATS = ["csv", "json"] as const;

/** One of the formats an export is written in. */
export type ActivityExportFormat = (typeof ACTIVITY_EXPORT_FORMATS)[number];

const text = z.string();
const maybeText = z.string().nullable();

/** Who stood behind an agent's row. */
const agentSchema = z
  .object({
    name: maybeText,
    door: maybeText,
    session: maybeText,
    approvedVia: maybeText,
    decision: maybeText,
  })
  .strict();

/** The actor of a row. */
const actorSchema = z
  .object({
    kind: z.enum(ACTOR_KINDS),
    variant: z.enum(["named", "anonymous", "unrecorded"]),
    source: z.enum(ACTIVITY_SOURCES),
    words: z.string().min(1),
    person: z.object({ id: maybeText, name: text }).strict().optional(),
    key: z
      .object({ id: text, name: maybeText, madeBy: maybeText })
      .strict()
      .optional(),
    agent: agentSchema.optional(),
    deployment: z
      .object({ host: maybeText, commit: maybeText })
      .strict()
      .optional(),
  })
  .strict();

/**
 * What a row is about: an entry that exists, an entry found deleted (no id,
 * no title), a Single, a collection or settings area, or a person or key.
 */
const targetSchema = z.union([
  z
    .object({
      kind: z.literal("entry"),
      slug: text,
      id: text,
      label: maybeText.optional(),
      exists: z.literal(true),
    })
    .strict(),
  z
    .object({ kind: z.literal("entry"), slug: text, exists: z.literal(false) })
    .strict(),
  z
    .object({
      kind: z.literal("single"),
      slug: text,
      label: maybeText.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("collection"), slug: text }).strict(),
  // A settings area, with the name its row stored for what it is about.
  z
    .object({
      kind: z.literal("settings"),
      slug: text,
      label: text.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(["user", "key"]),
      id: text,
      label: maybeText,
      exists: z.boolean(),
    })
    .strict(),
]);

/**
 * One row of the log, as the read answers it. Strict: a field the read adds
 * that this does not name fails the schema test, so the format changes only
 * on purpose.
 */
export const activityExportRowSchema = z
  .object({
    id: z.string().regex(/^(activity|security):./),
    record: z.enum(["activity", "security"]),
    at: z.string().datetime({ offset: true }),
    type: z.object({ id: z.enum(ACTIVITY_TYPES), label: text }).strict(),
    kind: z.object({ id: text, label: text }).strict(),
    what: z.object({ action: text, event: text.optional() }).strict(),
    actor: actorSchema,
    target: targetSchema.nullable(),
    changedFields: z.array(text).optional(),
    facts: z.record(z.string(), z.unknown()).optional(),
    locale: text.optional(),
    closedToOwners: z.literal(true).optional(),
    ipAddress: maybeText.optional(),
    userAgent: maybeText.optional(),
  })
  .strict();

/** What a target filter names. */
const targetFilterSchema = z.union([
  z.object({ kind: z.literal("collection"), slug: text }).strict(),
  z.object({ kind: z.literal("entry"), slug: text, id: text }).strict(),
  z.object({ kind: z.literal("single"), slug: text }).strict(),
  z.object({ kind: z.literal("settings"), area: text }).strict(),
  z.object({ kind: z.enum(["user", "role", "key"]), id: text }).strict(),
]);

/** The filters an export was made under, as the read parsed them. */
const activityExportFiltersSchema = z
  .object({
    types: z.array(z.enum(ACTIVITY_TYPES)),
    sources: z.array(z.enum(ACTIVITY_SOURCES)),
    from: text.optional(),
    to: text.optional(),
    who: z
      .object({ kind: z.enum(["user", "key"]), id: text })
      .strict()
      .optional(),
    target: targetFilterSchema.optional(),
    action: text.optional(),
    agentName: text.optional(),
    agentSessionId: text.optional(),
    agentsOnly: z.boolean().optional(),
    agentsFor: text.optional(),
    door: text.optional(),
    plugin: z.array(
      z.object({ name: text, column: text, value: text }).strict()
    ),
  })
  .strict();

/** A whole JSON export, `nextly-activity/1`. */
export const activityExportFileSchema = z
  .object({
    format: z.literal(ACTIVITY_EXPORT_FORMAT),
    exportedAt: z.string().datetime({ offset: true }),
    filters: activityExportFiltersSchema,
    owner: z.boolean(),
    rows: z.array(activityExportRowSchema),
    incomplete: z.boolean(),
    complete: z.literal(true),
  })
  .strict();

/** One row of a JSON export. */
export type ActivityExportRow = z.infer<typeof activityExportRowSchema>;

/**
 * The CSV's columns, in the order a row's details show them. The last two
 * are an owner's alone: an export by anyone else has neither, header
 * included.
 */
export const ACTIVITY_EXPORT_COLUMNS = [
  "When",
  "Type",
  "What",
  "Action",
  "Who",
  "Actor kind",
  "Source",
  "Agent",
  "For",
  "Door",
  "Key",
  "Session",
  "Approval",
  "Deployment",
  "Target",
  "Target kind",
  "Target id",
  "Changed fields",
  "Details",
  "Language",
  "Reference",
  "IP address",
  "Browser",
] as const;

/** One of the CSV's columns. */
export type ActivityExportColumn = (typeof ACTIVITY_EXPORT_COLUMNS)[number];

/** The columns an owner's export alone has. */
const OWNER_ONLY_EXPORT_COLUMNS: readonly ActivityExportColumn[] = [
  "IP address",
  "Browser",
];

/** The CSV's columns for an export by an owner or by anyone else. */
export function activityExportColumns(
  owner: boolean
): readonly ActivityExportColumn[] {
  return owner
    ? ACTIVITY_EXPORT_COLUMNS
    : ACTIVITY_EXPORT_COLUMNS.filter(
        column => !OWNER_ONLY_EXPORT_COLUMNS.includes(column)
      );
}
