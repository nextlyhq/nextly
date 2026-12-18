/**
 * Media storage at boot: registering the configured storage and noticing
 * uploads that still wait to move.
 */

import { join } from "node:path";

import type { Logger } from "../../services/shared";
import { asLocalStorageAdapter } from "../../storage/adapters/local-adapter";
import { uploadsAwaitingMove } from "../../storage/adapters/local-uploads-location";
import {
  initializeMediaStorage,
  type MediaStorage,
} from "../../storage/storage";
import type { IStorageAdapter, StoragePlugin } from "../../storage/types";
import { container } from "../container";

import type { NextlyServiceConfig } from "./service-config";

/**
 * Say, once per start, that a site's media is still in `public/uploads`,
 * served there as static files, and name the command that moves it. Asked in
 * the background: the start does not wait on reading a folder for it, and a
 * folder that cannot be read says nothing.
 */
function noticeUploadsAwaitingMove(
  mediaStorage: MediaStorage,
  logger: Logger
): void {
  const folders = asLocalStorageAdapter(
    mediaStorage.getAdapterOrNull("media")
  )?.getFolders();
  if (folders?.previous === undefined) return;
  const { current, previous } = folders;
  void uploadsAwaitingMove(current, previous)
    .then(awaiting => {
      if (!awaiting) return;
      logger.info?.(
        `[Nextly] Media uploads are still in ${previous}, where Next.js serves them as static files without checking who may read them. Run \`nextly media move-uploads --dry-run\`, then \`nextly media move-uploads\`, to move them to ${current}; their addresses don't change.`
      );
    })
    .catch(() => undefined);
}

/**
 * Layer 2.5: Initialize Media Storage, and its default adapter if any. The
 * local disk a collection with no storage plugin uploads to is
 * `.nextly/uploads` below `basePath`: the app's root, the working directory
 * unless one is given. It is outside `public/`, so Nextly's uploads route
 * serves every file; `public/uploads`, where uploads were kept before, is
 * read until its files are moved. A collection of private files with no
 * storage plugin is kept in `.nextly/private` beside it.
 */
export function registerBootMediaStorage(
  storagePlugins: NextlyServiceConfig["storagePlugins"],
  logger: Logger,
  basePath: string,
  collections: ReadonlyArray<{ slug: string; files?: unknown }>
): { mediaStorage: MediaStorage; storage: IStorageAdapter | null } {
  // A collection with `files` keeps private files: its storage is routed fail
  // closed, and the start is refused here, before anything is served, when
  // the storage plugin that takes it cannot keep files private (a public URL
  // in front of its bucket). One no plugin takes goes to the private folder.
  const privateCollections = collections
    .filter(collection => collection.files !== undefined)
    .map(collection => collection.slug);
  const mediaStorage = initializeMediaStorage({
    plugins: storagePlugins,
    local: {
      uploadDir: join(basePath, ".nextly", "uploads"),
      previousUploadDir: join(basePath, "public", "uploads"),
      privateDir: join(basePath, ".nextly", "private"),
    },
    privateCollections,
  });
  for (const slug of privateCollections) mediaStorage.getPrivateFiles(slug);
  logStorageConfiguration(mediaStorage, storagePlugins, logger);
  noticeUploadsAwaitingMove(mediaStorage, logger);
  container.registerSingleton<MediaStorage>("mediaStorage", () => mediaStorage);

  // Storage adapter resolves from MediaStorage's default adapter.
  // Storage is optional; app can run without it for non-media operations.
  let storage: IStorageAdapter | null = null;
  try {
    storage = mediaStorage.getDefaultAdapter();
  } catch {
    logger.warn?.(
      "No storage plugin configured. Media operations will not be available."
    );
  }
  return { mediaStorage, storage };
}

function logStorageConfiguration(
  mediaStorage: MediaStorage,
  storagePlugins: StoragePlugin[] | undefined,
  logger: Logger
): void {
  const configuredCollections = mediaStorage.getConfiguredCollections();
  if (configuredCollections.length > 0) {
    logger.info?.(
      `Storage plugins configured for collections: ${configuredCollections.join(", ")}`
    );
    return;
  }
  if (storagePlugins && storagePlugins.length > 0) {
    logger.info?.("Storage plugins registered (no collections configured)");
    return;
  }
  logger.info?.("Using default local storage");
}
