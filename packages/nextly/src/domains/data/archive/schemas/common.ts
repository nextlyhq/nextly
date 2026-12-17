/**
 * The pieces every schema of the archive format is built from.
 *
 * The format's schemas are written in zod and published as JSON Schema
 * (`published.ts`, `z.toJSONSchema`), so the files under
 * `docs/data/archive-format/` are made from these and nothing else. Each piece
 * is declarative (a type, a pattern, a range) and never a refinement, because
 * a refinement is code JSON Schema cannot carry: the published schema would
 * then accept what the code refuses.
 *
 * @module domains/data/archive/schemas/common
 */
import { z } from "zod";

/** A SHA-256 as 64 lowercase hex characters, as a media fingerprint is written. */
export const sha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe("A SHA-256, as 64 lowercase hexadecimal characters.");

/** An instant, as `Date.prototype.toISOString` writes one. */
export const instantSchema = z.iso
  .datetime({ offset: true })
  .describe("An instant in ISO 8601, in UTC or with an offset.");

/** A count of things. */
export const countSchema = z.int().min(0);

/**
 * A name a site gives something: a collection's or a Single's slug, a table,
 * a plugin, a language code. Bounded, so a line cannot carry a name no
 * database column holds.
 */
export const nameSchema = z.string().min(1).max(255);

/** An id as the site stores it: a UUID for entries, media and folders. */
export const idSchema = z.string().min(1).max(255);

/** A language code, as the site's localization names it (`en`, `pt-BR`). */
export const languageCodeSchema = z.string().min(1).max(35);

/**
 * Where a part sits inside the archive: segments of letters, digits and
 * `.`, `_`, `~`, `%`, `@`, `-`, joined by `/`, never `.` or `..`, never
 * starting with `/`. A reader extracting the archive to disk therefore cannot
 * be led outside the folder it extracts into.
 */
export const partPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(
    /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._~%@-]+(?:\/[A-Za-z0-9._~%@-]+)*$/
  );

/** Any value JSON can carry: a field's stored value, a row's column. */
export const jsonValueSchema = z.json();

/** Values by field name, or by column name. */
export const valuesSchema = z.record(z.string(), jsonValueSchema);
