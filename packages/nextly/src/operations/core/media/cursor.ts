/**
 * Where a page of `media.list` ended, as `--after` takes it: how many of the list's items come
 * before the next page, the size of the pages, and a fingerprint of what was listed.
 *
 * A place alone would answer another list's page as if it were the next one of this list, so a
 * cursor names the folder, words and kind it was given for, and one used with any other is
 * refused. It grants nothing: a list is read as the person whoever holds it.
 *
 * @module operations/core/media/cursor
 * @experimental
 */
import { createHash } from "node:crypto";

import { z } from "zod";

/** The most items one page lists, and how many it lists unless told. */
export const PAGE_MOST = 100;
export const PAGE_DEFAULT = 20;

const CURSOR = z
  .object({
    /** How many of the list's items come before the page. */
    o: z.number().int().min(1),
    /** The size of the next page, unless the run asks for another. */
    l: z.number().int().min(1).max(PAGE_MOST),
    /** The fingerprint of the list it belongs to. */
    f: z.string().min(1).max(64),
  })
  .strict();

type Cursor = z.infer<typeof CURSOR>;

/** What a list is of: everything that decides which items it holds. */
interface ListedOf {
  readonly folder?: string | undefined;
  readonly search?: string | undefined;
  readonly type?: string | undefined;
}

/** The fingerprint of the list `of` describes. */
export function listFingerprint(of: ListedOf): string {
  return createHash("sha256")
    .update(
      JSON.stringify([of.folder ?? null, of.search ?? null, of.type ?? null])
    )
    .digest("base64url")
    .slice(0, 16);
}

/** `cursor` as `--after` takes it. */
export function cursorOf(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** The place a cursor names, or undefined where it is not one this list gave. */
export function cursorRead(cursor: string): Cursor | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
