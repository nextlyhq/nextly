/**
 * `ctx.files`: a plugin storing, reading and deleting files in its own
 * collections of private files, as trusted server code.
 *
 * Only the calling plugin's own collections (`ctx.self.collections`): a slug
 * another plugin or the app declared is refused before anything is read or
 * written, as is one of its own that holds no files. The work itself is the
 * one implementation in `domains/files/stored-files`; this is the door to
 * it, and records the plugin as who stored each file.
 *
 * @module plugins/plugin-files
 * @experimental
 */
import {
  deleteStoredFile,
  readStoredFile,
  storeFile,
  type StoredFileContent,
  type StoredFileInfo,
  type StoreFileInput,
} from "../domains/files/stored-files";
import { NextlyError } from "../errors/nextly-error";
import {
  getMediaStorage,
  type PrivateFileStorageInfo,
} from "../storage/storage";

import type { PluginDefinition } from "./plugin-context";
import type { PluginSelf } from "./self";

export type {
  StoredFileContent,
  StoredFileInfo,
  StoreFileInput,
} from "../domains/files/stored-files";
export type { PrivateFileStorageInfo } from "../storage/storage";

/**
 * @experimental Files in the plugin's own collections of private files
 * (`files: { visibility: "private", ... }`), stored and read by the plugin's
 * server code. `collection` is the collection's slug as `ctx.self.collections`
 * resolves it. A file stored here is judged by the collection's `accept` and
 * `maxSize` by what its bytes are, and is opened by people only through
 * Nextly's checked download, under the collection's `access`.
 */
export interface PluginFilesApi {
  /**
   * Store `input.bytes` as a new, ready file of `collection` and answer its
   * entry. Refused, with nothing written, for bytes the collection does not
   * accept or that are larger than it takes.
   */
  store(collection: string, input: StoreFileInput): Promise<StoredFileInfo>;
  /** The ready file `id` of `collection` with its bytes, or `null`. */
  read(collection: string, id: string): Promise<StoredFileContent | null>;
  /** Delete file `id` of `collection`, its stored bytes with it. */
  delete(collection: string, id: string): Promise<void>;
  /**
   * Where `collection`'s files are kept: the storage's type and whether it
   * is this server's own disk, so a plugin can tell its people when that
   * disk will not keep them (a serverless host). Refused, as `store` is,
   * when the collection's storage cannot keep files private.
   */
  storageOf(collection: string): PrivateFileStorageInfo;
}

/**
 * Whether `plugin` declares a collection of files, so it has a `ctx.files`.
 */
export function declaresFiles(plugin: PluginDefinition | undefined): boolean {
  return (plugin?.contributes?.collections ?? []).some(
    collection => collection.files !== undefined
  );
}

/**
 * `ctx.files` for the plugin `owner`, bound to its own collections as its
 * context's `self` names them (the same map, so the two cannot disagree),
 * and recording it as who stored each file.
 */
export function createPluginFiles(
  self: PluginSelf,
  owner: string
): PluginFilesApi {
  const own = new Set(Object.values(self.collections));
  /** `collection`, when it is the plugin's own; refused otherwise. */
  const owned = (collection: string): string => {
    if (own.has(collection)) return collection;
    throw NextlyError.forbidden({
      logContext: {
        reason: "plugin-files-not-own-collection",
        plugin: owner,
        collection,
      },
    });
  };
  return {
    store: async (collection, input) =>
      storeFile(owned(collection), input, { kind: "plugin", id: owner }),
    read: async (collection, id) => readStoredFile(owned(collection), id),
    delete: async (collection, id) => deleteStoredFile(owned(collection), id),
    storageOf: collection =>
      getMediaStorage().privateStorageOf(owned(collection)),
  };
}
