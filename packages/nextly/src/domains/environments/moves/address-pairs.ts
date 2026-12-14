/**
 * The addresses a copy moves from the source's files to the target's.
 *
 * Content and settings name media files by address: rich text and block
 * documents by `src` or `url`, the site's logo by a full address. A copy
 * stores each file again in the target's own storage, so every such address
 * must be moved to where the target keeps the file, or the target would show
 * the source's files and break when the source moves or deletes them.
 *
 * The pairs are exact: each address the source's media record holds for a
 * file (its own, and each of its thumbnails) beside the one the target's
 * record holds for the same file. A file the source keeps at a path on its
 * own site (`/uploads/logo.png`, local storage) is also named by full
 * address, on the source's origin, wherever a person pasted or picked one
 * (the logo's field takes only a full address), and the item's own route
 * address (`/api/media/<id>/raw`) is too; those full forms are paired with
 * the target's, on the target's origin. A path is answered with the
 * target's address as its record holds it; a full address is answered with
 * a full one.
 *
 * Content is rewritten through the reference walker with these pairs as its
 * address map (`rewriteStoredReferences`), with the media ids an import gives
 * as its id map; settings are rewritten here by the same walk.
 *
 * @module domains/environments/moves/address-pairs
 * @experimental
 */

import { json } from "../../../collections/fields/helpers";
import { NextlyError } from "../../../errors/nextly-error";
import { rewriteContentReferences } from "../../data/references/content-references";
import type { OutgoingRow } from "../../data/secrets/outgoing-filter";

/**
 * A media item's addresses on one site, as its record holds them (the
 * archive's media index holds the source's in this shape).
 */
export interface MediaAddresses {
  /** Its id on that site, which its own route address names. */
  readonly id?: string;
  readonly url: string;
  readonly thumbnailUrl?: string | null;
  readonly thumbnail96Url?: string | null;
  readonly thumbnail320Url?: string | null;
}

/** One file a copy carried: its addresses on the source and on the target. */
export interface CopiedMedia {
  readonly source: MediaAddresses;
  readonly target: MediaAddresses;
}

/**
 * Where each site answers, as the copy reaches it (`https://harborcafe.com`),
 * for the files it serves at a path on itself. `null` where a site's address
 * is not known: then only the addresses its records hold are paired.
 */
export interface CopyOrigins {
  readonly source: string | null;
  readonly target: string | null;
}

/** The record's addresses, by the thumbnail sizes every record may hold. */
const SIZES = ["thumbnailUrl", "thumbnail96Url", "thumbnail320Url"] as const;

/** Whether an address is a path on its own site, not a full address. */
function isSitePath(address: string): boolean {
  return address.startsWith("/") && !address.startsWith("//");
}

/** A site's origin (`scheme://host[:port]`), or `null` where it is not known. */
function originOf(address: string | null, which: string): string | null {
  if (address === null) return null;
  try {
    const url = new URL(address);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.origin;
    }
  } catch {
    // Refused below, with the same message as any other address.
  }
  throw NextlyError.invalidInput({
    message: `The ${which} site's address must be a full web address, such as https://example.com.`,
    logContext: { which },
  });
}

/**
 * The addresses each copied file moves by, from the source's to the target's.
 * An address that stays the same is left out, since nothing moves it.
 *
 * @experimental
 */
export function copyAddressPairs(
  media: Iterable<CopiedMedia>,
  origins: CopyOrigins
): Map<string, string> {
  const from = originOf(origins.source, "source");
  const to = originOf(origins.target, "target");
  const pairs = new Map<string, string>();

  /** A target address as a full address, where it can be made one. */
  const full = (address: string): string =>
    isSitePath(address) && to !== null ? `${to}${address}` : address;

  const add = (source: string, target: string): void => {
    // Two records holding one address hold one file, so the first answer
    // stands for both.
    if (source !== target && !pairs.has(source)) pairs.set(source, target);
  };

  /** Pair a source address, and its full form on the source's origin. */
  const pair = (source: string, target: string): void => {
    if (source === "") return;
    add(source, isSitePath(source) ? target : full(target));
    if (isSitePath(source) && from !== null) {
      add(`${from}${source}`, full(target));
    }
  };

  for (const { source, target } of media) {
    pair(source.url, target.url);
    for (const size of SIZES) {
      const own = source[size];
      // A size the target has not made yet is shown from its original, so
      // nothing on the target links to the source's thumbnail meanwhile.
      if (own) pair(own, target[size] ?? target.url);
    }
    if (source.id !== undefined && target.id !== undefined && from !== null) {
      // A path route is moved by the media id map; its full form on the
      // source's origin names the source's item, so it moves here.
      add(
        `${from}/api/media/${source.id}/raw`,
        full(`/api/media/${target.id}/raw`)
      );
    }
  }
  return pairs;
}

/**
 * Content settings with every address `pairs` moves replaced: a value that
 * is exactly one of them, and one inside a JSON value under `src` or `url`
 * (an email template's blocks, links), read by the walk content is rewritten
 * by. Any other value is kept as it is.
 *
 * @experimental
 */
export function rewriteSettingAddresses(
  tables: Readonly<Record<string, readonly OutgoingRow[]>>,
  pairs: ReadonlyMap<string, string>
): Record<string, Record<string, unknown>[]> {
  const map = { addresses: pairs };
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const [table, rows] of Object.entries(tables)) {
    out[table] = rows.map(row =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => {
          if (typeof value === "string" && pairs.has(value)) {
            return [column, pairs.get(value)];
          }
          const walked = rewriteContentReferences(
            [json({ name: column })],
            { [column]: value },
            map
          );
          return [column, walked[column]];
        })
      )
    );
  }
  return out;
}
