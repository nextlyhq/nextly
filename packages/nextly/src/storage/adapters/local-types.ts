/**
 * Local Disk Storage Types
 *
 * Configuration for the local filesystem storage adapter.
 * Used as the default storage for development when no cloud env vars are set.
 */

import type { StoragePluginConfig } from "../types";

/**
 * Where local storage keeps uploads by default: below the app's root and
 * outside `public/`, so Next.js never serves them as static files and every
 * request for one reaches Nextly's uploads route, beside the private store
 * (`.nextly/private`). Persist and back up `.nextly/`.
 */
export const DEFAULT_LOCAL_UPLOADS_DIR = "./.nextly/uploads";

/**
 * Where local storage kept uploads before, inside `public/`: read from until
 * a site's files are moved (`nextly media move-uploads`).
 */
export const LEGACY_LOCAL_UPLOADS_DIR = "./public/uploads";

/**
 * Local disk storage adapter configuration.
 *
 * @example Default (zero-config)
 * ```typescript
 * localStorage({ collections: { media: true } })
 * ```
 *
 * @example Custom paths
 * ```typescript
 * localStorage({
 *   basePath: './.nextly/media',
 *   baseUrl: '/media',
 *   collections: { media: true }
 * })
 * ```
 */
export interface LocalStorageConfig extends StoragePluginConfig {
  /**
   * Directory to store uploaded files.
   * Relative to the project root or absolute path.
   *
   * Left out, files go to `./.nextly/uploads`, and a site that kept them in
   * `./public/uploads` before reads them from there until it moves them
   * (`nextly media move-uploads`). Given, it is used as given and nothing
   * else is read: `basePath: './public/uploads'` keeps the earlier place.
   *
   * @default './.nextly/uploads'
   */
  basePath?: string;

  /**
   * Base URL prefix the files are served at, by Nextly's uploads route
   * (`app/uploads/[...path]/route.ts` for the default).
   *
   * @default '/uploads'
   */
  baseUrl?: string;
}
