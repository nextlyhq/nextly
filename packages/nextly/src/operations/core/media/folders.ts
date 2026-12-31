/**
 * The library's folders as `nextly media list` uses them: the one its `folder` option names, by ID
 * or by name, and the names of the folders a page's items are in. Read as the person the run acts
 * as, with the permission the items themselves need.
 *
 * @module operations/core/media/folders
 * @experimental
 */
import type { MediaFile, MediaFolder } from "../../../domains/media/types";
import { NextlyError } from "../../../errors/nextly-error";

import { printable, type mediaOf } from "./item";

type Media = ReturnType<typeof mediaOf>;

/** The most folders of one name a refusal lists. */
const NAMED_MOST = 10;

/**
 * The folder `given` names: the one with this ID, or else the only one with this name, in any case.
 * @throws NextlyError (`INVALID_INPUT`) where there is none, and where several have the name, since
 * which one was meant is not for the command to choose: the path and ID of each are its data, and
 * its message, which an agent acts on, holds none of the names people gave.
 */
export async function folderGiven(
  media: Media,
  given: string
): Promise<MediaFolder> {
  const found = await media.folders.list({ idOrName: given });
  const folder =
    found.find(({ id }) => id === given) ??
    (found.length === 1 ? found[0] : undefined);
  if (folder !== undefined) return folder;
  if (found.length === 0) {
    throw NextlyError.invalidInput({
      message:
        "No folder of the media library has this ID or name. Give the folderId of an item in it, its name, or root for the items in no folder.",
      logContext: { reason: "media-folder-unknown" },
    });
  }
  const named = found.slice(0, NAMED_MOST);
  const paths = await pathsOf(media, named);
  throw NextlyError.invalidInput({
    message: `${String(found.length)} folders have this name. Give the ID of the one you mean, which stands with its path in this refusal's data.`,
    data: {
      sharedName: {
        kind: "folder",
        count: found.length,
        choices: named.map(({ id }, at) => ({ id, path: paths[at] ?? "" })),
      },
    },
    logContext: { reason: "media-folder-name-shared" },
  });
}

/**
 * Where each of `folders` is: the names from the library's top level down to it, printable, with a
 * slash between two. The folders above are read a level at a time, for all of them at once.
 */
async function pathsOf(
  media: Media,
  folders: readonly MediaFolder[]
): Promise<string[]> {
  const known = new Map(folders.map(folder => [folder.id, folder]));
  const above = (level: readonly MediaFolder[]) => [
    ...new Set(
      level
        .map(({ parentId }) => parentId)
        .filter((id): id is string => id != null && !known.has(id))
    ),
  ];
  let ids = above(folders);
  while (ids.length > 0) {
    const level = await media.folders.list({ ids });
    for (const folder of level) known.set(folder.id, folder);
    ids = above(level);
  }
  return folders.map(folder => {
    const names: string[] = [];
    const passed = new Set<string>();
    let at: MediaFolder | undefined = folder;
    // A folder moved while they were read could stand above itself: each is named once.
    while (at !== undefined && !passed.has(at.id)) {
      passed.add(at.id);
      names.unshift(printable(at.name));
      at = at.parentId == null ? undefined : known.get(at.parentId);
    }
    return names.join(" / ");
  });
}

/** The names of the folders `files` are in, by the folder's ID: one read, and none where no file is in a folder. */
export async function folderNamesOf(
  media: Media,
  files: readonly MediaFile[]
): Promise<ReadonlyMap<string, string>> {
  const ids = [
    ...new Set(
      files
        .map(({ folderId }) => folderId)
        .filter((id): id is string => id != null)
    ),
  ];
  if (ids.length === 0) return new Map();
  const folders = await media.folders.list({ ids });
  return new Map(folders.map(({ id, name }) => [id, name]));
}
