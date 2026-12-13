/**
 * The shape of the site's record in its own database: the stamp, which says
 * what environment the database belongs to, and the development mark.
 *
 * One `nextly_meta` row holds both, beside the site ID's own row, so a dump
 * and restore of the database carries them with it, which is the point: a
 * copy of production's database still says it is production's.
 *
 * - `stamp` is written once, by the site's first start or a deploy's first
 *   `nextly migrate`, and never relabeled. Only adopting a copy replaces it,
 *   keeping the stamp it replaced as `adoptedFrom`.
 * - `developmentMark` says a person marked the database as a development
 *   copy, with who and when. It may be set on a database with no stamp yet,
 *   which is why the stamp may be null; it is refused on a `staging` or
 *   `production` stamp.
 *
 * A stored value is read through the schema below: a row this release cannot
 * read is never taken for one it can, and never overwritten.
 *
 * @module domains/environments/stamp/shape
 * @experimental
 */

import { z } from "zod";

import { SITE_ENVIRONMENTS } from "../environments";

const hostProjectSchema = z.object({
  host: z.literal("vercel"),
  id: z.string().min(1),
});

/** The stamp's own fields, without the record of an earlier one. */
const stampFieldsSchema = z.object({
  environment: z.enum(SITE_ENVIRONMENTS),
  environmentSource: z.enum(["config", "host", "database-location"]),
  /** The site ID beside it when it was written, or null where none was made. */
  siteId: z.string().nullable(),
  /** When, as an ISO 8601 time. */
  stampedAt: z.string().min(1),
  /** What wrote it: the site's first start, or a deploy's `nextly migrate`. */
  stampedBy: z.enum(["start", "migrate"]),
  /** The host's identity for the project, where the host gives one. */
  hostProject: hostProjectSchema.nullable(),
  /**
   * A fingerprint of where the site keeps its media, never the place itself,
   * or null where it could not be read.
   */
  storageFingerprint: z.string().nullable(),
  /**
   * A fingerprint of the database the stamp was written in (`fingerprint`),
   * never its address, or null where it could not be told. A copy of the
   * database has another, so adopting can tell a copy from the stamped
   * database itself.
   */
  databaseFingerprint: z.string().nullable(),
});

const stampSchema = stampFieldsSchema.extend({
  /**
   * The stamp this one replaced when a copy was adopted, and when; null for
   * a stamp written by a first start or migrate.
   */
  adoptedFrom: z
    .object({ stamp: stampFieldsSchema, adoptedAt: z.string().min(1) })
    .nullable(),
});

const developmentMarkSchema = z.object({
  /** Who marked it, as the command names the person. */
  by: z.string().min(1),
  /** When, as an ISO 8601 time. */
  at: z.string().min(1),
});

/** The row's value. `v` is raised with any change a reader must know of. */
export const siteRecordSchema = z.object({
  v: z.literal(1),
  stamp: stampSchema.nullable(),
  developmentMark: developmentMarkSchema.nullable(),
});

/** The database's stamp. @experimental */
export type SiteStamp = z.infer<typeof stampSchema>;

/** The stamp's fields as `adoptedFrom` keeps them. @experimental */
export type SiteStampFields = z.infer<typeof stampFieldsSchema>;

/** Who marked the database as a development copy, and when. @experimental */
export type DevelopmentMark = z.infer<typeof developmentMarkSchema>;

/** The row: the stamp and the development mark. @experimental */
export type SiteRecord = z.infer<typeof siteRecordSchema>;

/**
 * A stamp's own fields, without its `adoptedFrom`: what an adoption keeps of
 * the stamp it replaces.
 */
export function stampFields(stamp: SiteStampFields): SiteStampFields {
  return stampFieldsSchema.parse(stamp);
}
