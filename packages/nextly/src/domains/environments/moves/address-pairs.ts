/**
 * The addresses a copy moves from the source's files to the target's.
 *
 * Content and settings name media files by address: rich text and block
 * documents by `src` or `url`, the site's logo by a full address. A copy
 * stores each file again in the target's own storage, so every such address
 * must be moved to where the target keeps the file, or the target would show
 * the source's files and break when the source moves or deletes them.
 *
 * The answer is the reference walker's own map (`ReferenceMap`), in three
 * parts:
 *
 * - exact pairs: each address the source's media record holds for a file
 *   (its own, and each of its thumbnails) beside the one the target's record
 *   holds for the same file. A file the source keeps at a path on its own
 *   site (`/uploads/logo.png`, local storage) is also paired by its full
 *   address on the source's origin, as a person pastes or picks one (the
 *   logo's field takes only a full address), and so is the item's own route
 *   address (`/api/media/<id>/raw`), so a link to either is read as a file's;
 * - the source's origin paired with the target's, so any other address on
 *   the source's site, a route asked with a version (`/raw?v=…`, a copy's
 *   width) among them, is read as the path it names and answered on the
 *   target's;
 * - the media ids, source's to target's, which move a route's id.
 *
 * A path is answered with the target's address as its record holds it; a
 * full address is answered with a full one. Content is rewritten by
 * `rewriteStoredReferences` with this map, merged with the ids the import
 * gave its entries; settings by `rewriteSettingAddresses`, through the same
 * answer the walk gives each address.
 *
 * @module domains/environments/moves/address-pairs
 * @experimental
 */

import { json } from "../../../collections/fields/helpers";
import { NextlyError } from "../../../errors/nextly-error";
import { rewriteContentReferences } from "../../data/references/content-references";
import {
  mappedReference,
  MEDIA_COLLECTION,
  type ReferenceMap,
} from "../../data/references/reference-map";
import type { OutgoingRow } from "../../data/secrets/outgoing-filter";
import { mediaIdOfCopySource } from "../../media/copies/media-copies";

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

/** The map being made: both sites, and the pairs found so far. */
interface MapInProgress {
  readonly from: string | null;
  readonly to: string | null;
  readonly addresses: Map<string, string>;
  readonly ids: Map<string, string>;
}

/** A target address as a full address, where the target's origin is known. */
function fullOnTarget(map: MapInProgress, address: string): string {
  return isSitePath(address) && map.to !== null
    ? `${map.to}${address}`
    : address;
}

/**
 * Add one exact pair. Two records holding one address hold one file, so the
 * first answer stands for both; an address that stays the same is left out.
 */
function addPair(map: MapInProgress, source: string, target: string): void {
  if (source !== target && !map.addresses.has(source)) {
    map.addresses.set(source, target);
  }
}

/**
 * Pair one address of a file: a path with the target's address as its
 * record holds it, and also, in full on the source's origin, with the
 * target's in full; a full address with the target's in full.
 */
function pairAddress(map: MapInProgress, source: string, target: string): void {
  if (source === "") return;
  if (!isSitePath(source)) {
    addPair(map, source, fullOnTarget(map, target));
    return;
  }
  addPair(map, source, target);
  if (map.from !== null) {
    addPair(map, `${map.from}${source}`, fullOnTarget(map, target));
  }
}

/** Pair one copied item: its file, each thumbnail, its id and its route. */
function pairItem(map: MapInProgress, { source, target }: CopiedMedia): void {
  pairAddress(map, source.url, target.url);
  for (const size of SIZES) {
    const own = source[size];
    // A size the target has not made yet is shown from its original, so
    // nothing on the target links to the source's thumbnail meanwhile.
    if (own) pairAddress(map, own, target[size] ?? target.url);
  }
  if (source.id === undefined || target.id === undefined) return;
  if (source.id !== target.id && !map.ids.has(source.id)) {
    map.ids.set(source.id, target.id);
  }
  // The item's own address in full, so a link holding it is read as a
  // file's; any other route on the source's site moves by its origin.
  if (map.from !== null) {
    addPair(
      map,
      `${map.from}/api/media/${source.id}/raw`,
      fullOnTarget(map, `/api/media/${target.id}/raw`)
    );
  }
}

/**
 * What a copy's references to the source's files become on the target: the
 * exact address pairs, the source's origin paired with the target's where
 * both are known, and each copied item's id. An address or id that stays the
 * same is left out, since nothing moves it.
 *
 * @experimental
 */
export function copyReferenceMap(
  media: Iterable<CopiedMedia>,
  origins: CopyOrigins
): ReferenceMap {
  const map: MapInProgress = {
    from: originOf(origins.source, "source"),
    to: originOf(origins.target, "target"),
    addresses: new Map(),
    ids: new Map(),
  };
  for (const item of media) pairItem(map, item);
  const { from, to, addresses, ids } = map;
  return {
    addresses,
    // Kept when both sites answer at one origin too: a route there still
    // moves to the target's item, and an address that stays is kept as is.
    ...(from !== null && to !== null ? { origins: new Map([[from, to]]) } : {}),
    ...(ids.size > 0 ? { ids: new Map([[MEDIA_COLLECTION, ids]]) } : {}),
  };
}

/**
 * Content settings with every address `map` moves replaced: a value that is
 * itself an address, answered as the walk answers an address it visits, and
 * one inside a JSON value under `src` or `url` (an email template's blocks,
 * links), read by the walk content is rewritten by. Any other value is kept
 * as it is.
 *
 * @experimental
 */
export function rewriteSettingAddresses(
  tables: Readonly<Record<string, readonly OutgoingRow[]>>,
  map: ReferenceMap
): Record<string, Record<string, unknown>[]> {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const [table, rows] of Object.entries(tables)) {
    out[table] = rows.map(row =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => {
          if (typeof value === "string") {
            // A path on this site names a media item by its route, as a
            // visited address does; a full address never does by itself.
            const mediaId = mediaIdOfCopySource({ url: value });
            const moved = mappedReference(map, {
              kind: "address",
              fieldPath: column,
              url: value,
              ...(mediaId === undefined ? {} : { mediaId }),
            });
            if (moved !== undefined) return [column, moved];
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
