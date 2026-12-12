/**
 * The site's self-hosted fonts as a page draws them: each face stored at a
 * media item's own `/api/media/<id>/raw` address is drawn at the address
 * naming that file's current version (`?v=`), the way an image's copies
 * carry it.
 *
 * Added here, as the page is drawn, rather than stored with the face: a
 * version stored with the face would go on naming the old file after the
 * font is replaced in the media library. The route reads the files' keys in
 * one batch, kept on a public page under the media library's tag and each
 * font's own, so a replace expires the read with the page, and the next
 * render draws the new address. The site style's own read is kept under its
 * Singles alone, which is why the version cannot be added inside it.
 *
 * A font whose file cannot be read keeps the address it was stored with,
 * which the media route revalidates on each use: the page still draws its
 * font, only without the year-long cache.
 *
 * @module next-font-versions
 */
import { mediaIdOfRawAddress, mediaRawAddress } from "nextly/runtime";
import type { NextlyContentReader } from "nextly/runtime";

import { AHEAD_BATCH_SIZE } from "./blocks/list-batch";
import {
  cachedMediaRead,
  mediaNamespaceOf,
  type MediaReadCache,
} from "./next-media";
import type { BlocksPageConfig, SiteStylesInput } from "./next-page-config";

/** Each id's stored key, as pairs: the cache keeps values as JSON. */
type StoredKeys = ReadonlyArray<readonly [string, string]>;

/**
 * The site style with each media-stored font face drawn at its file's
 * current version. Unchanged where no face names a media item's own file.
 */
export async function withFontVersions(
  site: SiteStylesInput | undefined,
  config: BlocksPageConfig,
  reader: NextlyContentReader,
  cache: MediaReadCache | undefined
): Promise<SiteStylesInput | undefined> {
  const fonts = site?.fonts;
  if (site === undefined || fonts === undefined || fonts.length === 0) {
    return site;
  }
  const ids = [
    ...new Set(
      fonts.flatMap(face =>
        face.src.flatMap(source => {
          const id = mediaIdOfRawAddress(source.url);
          return id === undefined ? [] : [id];
        })
      )
    ),
  ].slice(0, AHEAD_BATCH_SIZE);
  if (ids.length === 0) return site;
  const keys = await storedKeysOf(ids, config, reader, cache);
  if (keys.size === 0) return site;
  return {
    ...site,
    fonts: fonts.map(face => ({
      ...face,
      src: face.src.map(source => {
        const id = mediaIdOfRawAddress(source.url);
        const filename = id === undefined ? undefined : keys.get(id);
        return id === undefined || filename === undefined
          ? source
          : { ...source, url: mediaRawAddress({ id, filename }) };
      }),
    })),
  };
}

/**
 * The stored key of each font file, by id, from the media library: the one
 * store `/raw` serves, whatever collection the route draws its images from,
 * so the read is tagged as the library's (the route's own media collection
 * is set aside). Read as the route reads its images; a refusal, a miss or a
 * failure leaves the font out, never the page.
 */
async function storedKeysOf(
  ids: readonly string[],
  config: BlocksPageConfig,
  reader: NextlyContentReader,
  cache: MediaReadCache | undefined
): Promise<ReadonlyMap<string, string>> {
  const library = mediaNamespaceOf(reader);
  if (library === undefined) return new Map();
  const read = async (): Promise<StoredKeys | null> => {
    // Trusted, as the renderer's image reads are: the instance's reads are
    // checked unless they ask, and a font the page draws is the library's
    // own, whoever opens the page.
    const rows = library.findByIDs
      ? await library.findByIDs({ overrideAccess: true, ids })
      : await Promise.all(
          ids.map(id =>
            library.findByID({ overrideAccess: true, id, disableErrors: true })
          )
        );
    return rows.flatMap(row =>
      row !== null &&
      typeof row.id === "string" &&
      typeof row.filename === "string" &&
      row.filename !== ""
        ? [[row.id, row.filename] as const]
        : []
    );
  };
  // The route's own media collection set aside: fonts are the library's.
  const { mediaCollection: _ownCollection, ...libraryConfig } = config;
  try {
    const kept = await cachedMediaRead(
      libraryConfig,
      cache,
      "nextly-font-versions",
      ids,
      read,
      null
    );
    return new Map(kept ?? []);
  } catch {
    // A version only lets the font be cached longer; a failed read draws the
    // page with the address the face was stored with.
    return new Map();
  }
}
