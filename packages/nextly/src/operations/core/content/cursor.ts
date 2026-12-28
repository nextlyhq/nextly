/**
 * Where a page of `content.list` ended, as `--after` takes it: how many of the list's rows come
 * before the next page, the size of the pages, and a fingerprint of what was listed. The rows are
 * the ones the read passed, not the entries it was handed: a read hook may hand back fewer.
 *
 * An offset alone would answer another list's page as if it were the next one of this list, so a
 * cursor names the collection, filter, order, status and language it was given for, and one used
 * with any other is refused. It grants nothing: a list is read as the person whoever holds it.
 *
 * @module operations/core/content/cursor
 * @experimental
 */
import { createHash } from "node:crypto";

import { z } from "zod";

/** The most entries one page lists, and how many it lists unless told. */
export const PAGE_MOST = 100;
export const PAGE_DEFAULT = 20;

const CURSOR = z
  .object({
    /** How many of the list's rows come before the page. */
    o: z.number().int().min(1),
    /** The size of the next page, unless the run asks for another. */
    l: z.number().int().min(1).max(PAGE_MOST),
    /** The fingerprint of the list it belongs to. */
    f: z.string().min(1).max(64),
  })
  .strict();

/** @experimental */
export type ContentCursor = z.infer<typeof CURSOR>;

/** What a list is of: everything that decides which entries it holds, and in what order. */
export interface ListedOf {
  readonly collection: string;
  readonly where?: string | undefined;
  readonly sort?: string | undefined;
  readonly status?: string | undefined;
  readonly locale?: string | undefined;
}

/** `where` with its spacing left out, so the same filter typed again is the same list. */
function filterText(where: string): string {
  try {
    return JSON.stringify(JSON.parse(where));
  } catch {
    // Not JSON: the run refuses it in its own words.
    return where;
  }
}

/** The fingerprint of the list `of` describes. */
export function listFingerprint(of: ListedOf): string {
  const parts = [
    of.collection,
    of.where === undefined ? null : filterText(of.where),
    of.sort ?? null,
    of.status ?? "published",
    of.locale ?? null,
  ];
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("base64url")
    .slice(0, 16);
}

/** `cursor` as `--after` takes it. */
export function cursorOf(cursor: ContentCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** The place a cursor names, or undefined where it is not one this list gave. */
export function cursorRead(cursor: string): ContentCursor | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
