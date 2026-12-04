/**
 * Local Disk Storage Plugin
 *
 * Factory function that creates a storage plugin for local filesystem storage.
 * Used as the default storage for development when no cloud env vars are set.
 *
 * @example Zero-config (auto-detected, no explicit config needed)
 * ```typescript
 * // In nextly.config.ts — local storage is used automatically when
 * // no cloud env vars (BLOB_READ_WRITE_TOKEN, S3_BUCKET, etc.) are set.
 * export default defineConfig({
 *   storage: await getStorageFromEnv()
 * })
 * ```
 *
 * @example Explicit configuration
 * ```typescript
 * import { localStorage } from 'nextly/storage'
 *
 * export default defineConfig({
 *   storage: [
 *     localStorage({
 *       basePath: './.nextly/uploads',
 *       baseUrl: '/uploads',
 *       collections: { media: true }
 *     })
 *   ]
 * })
 * ```
 */

import type { StoragePlugin } from "../types";

import { LocalStorageAdapter } from "./local-adapter";
import {
  DEFAULT_LOCAL_UPLOADS_DIR,
  LEGACY_LOCAL_UPLOADS_DIR,
  type LocalStorageConfig,
} from "./local-types";

/**
 * Create a local disk storage plugin for Nextly.
 *
 * Files are stored on the local filesystem, outside `public/`, and served
 * by Nextly's uploads route. For one server with a disk that persists;
 * serverless hosts need cloud storage (S3, Vercel Blob, Uploadthing).
 *
 * @param config - Local storage configuration
 * @returns A StoragePlugin that MediaStorage can register
 */
export function localStorage(config: LocalStorageConfig): StoragePlugin {
  // Handle disabled plugin
  if (config.enabled === false) {
    return {
      name: "local-storage",
      type: "local",
      collections: {},
      adapter: null as unknown as StoragePlugin["adapter"],
    };
  }

  // A folder given is used as given. Left out, the default folder outside
  // `public/`, reading the one a site used before until its files move.
  const adapter = new LocalStorageAdapter(
    config.basePath === undefined
      ? {
          basePath: DEFAULT_LOCAL_UPLOADS_DIR,
          baseUrl: config.baseUrl ?? "/uploads",
          previousBasePath: LEGACY_LOCAL_UPLOADS_DIR,
        }
      : { basePath: config.basePath, baseUrl: config.baseUrl ?? "/uploads" }
  );

  return {
    name: "local-storage",
    type: "local",
    collections: config.collections,
    adapter,
    // Local storage doesn't support presigned URLs or signed downloads
  };
}
