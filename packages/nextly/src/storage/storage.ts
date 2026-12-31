/**
 * Unified Media Storage Manager
 *
 * Manages storage adapters and routes uploads to appropriate backends
 * based on collection configuration. Supports:
 * - AWS S3 and S3-compatible services (via @nextlyhq/storage-s3)
 * - Vercel Blob (via @nextlyhq/storage-vercel-blob)
 * - Collection-specific storage routing
 *
 * @example With Vercel Blob storage (configured in nextly.config.ts)
 * ```typescript
 * import { vercelBlobStorage } from '@nextlyhq/storage-vercel-blob';
 *
 * export default defineConfig({
 *   storage: [
 *     vercelBlobStorage({
 *       collections: { media: true }
 *     })
 *   ]
 * });
 * ```
 *
 * @example With S3 storage (configured in nextly.config.ts)
 * ```typescript
 * import { s3Storage } from '@nextlyhq/storage-s3';
 *
 * export default defineConfig({
 *   storage: [
 *     s3Storage({
 *       bucket: process.env.S3_BUCKET!,
 *       region: process.env.AWS_REGION!,
 *       collections: {
 *         media: true,
 *         'private-docs': {
 *           prefix: 'private/',
 *           signedDownloads: true,
 *           clientUploads: true
 *         }
 *       }
 *     })
 *   ]
 * });
 * ```
 */

import { resolve } from "node:path";

import { isServicesRegistered } from "../di/service-access";
import { NextlyError } from "../errors/nextly-error";
import { env } from "../lib/env";
import { consoleLogger } from "../shared/types";

import { LocalStorageAdapter } from "./adapters/local-adapter";
import { LocalPrivateStore } from "./adapters/local-private-store";
import {
  DEFAULT_LOCAL_UPLOADS_DIR,
  LEGACY_LOCAL_UPLOADS_DIR,
} from "./adapters/local-types";
import { assertClientUploadClaim } from "./client-upload-claim";
import { keepsCopies } from "./keeps-copies";
import {
  recordStorageWriteFailure,
  recordStorageWriteSuccess,
} from "./last-write-failure";
import {
  keepsFilesPrivate,
  privateFileStore,
  type PrivateFileStorage,
  type PrivateFileStore,
} from "./private-files";
import type {
  BulkDeleteResult,
  ClientUploadData,
  ClientUploadOptions,
  CollectionStorageConfig,
  IStorageAdapter,
  StoragePlugin,
  UploadOptions,
  UploadResult,
} from "./types";

// ============================================================
// Configuration Interface
// ============================================================

/**
 * Configuration for MediaStorage initialization.
 */
export interface MediaStorageConfig {
  /**
   * Storage plugins from config.
   * Each plugin provides an adapter for specific collections.
   *
   * @example
   * ```typescript
   * plugins: [
   *   s3Storage({ bucket: '...', collections: { media: true } }),
   *   vercelBlobStorage({ collections: { videos: true } })
   * ]
   * ```
   */
  plugins?: StoragePlugin[];

  /**
   * Local storage configuration.
   * Used as the default fallback when no cloud plugins are configured.
   *
   * @example
   * ```typescript
   * local: {
   *   uploadDir: './.nextly/uploads',
   *   publicPath: '/uploads',
   * }
   * ```
   */
  local?: {
    /**
     * Directory to store uploaded files (default: ./.nextly/uploads, with
     * ./public/uploads as `previousUploadDir`). Outside `public/`, so every
     * request for a file reaches Nextly's uploads route.
     */
    uploadDir?: string;
    /**
     * The folder uploads were kept in before `uploadDir`, read from until its
     * files are moved (`nextly media move-uploads`). Defaults to
     * ./public/uploads when `uploadDir` is not given, and to none when it is.
     *
     * @experimental
     */
    previousUploadDir?: string;
    /** URL path prefix for serving files (default: /uploads) */
    publicPath?: string;
    /**
     * Directory a private collection's files are kept in when no storage
     * plugin lists the collection (default: ./.nextly/private). Never below
     * `uploadDir` or `public/`: nothing serves it but Nextly's checked routes.
     *
     * @experimental
     */
    privateDir?: string;
  };

  /**
   * Collections whose files are private: no public address ever serves them.
   * Routing for these fails closed. A private collection no storage plugin
   * lists goes to the plugin declared `defaultForPrivateFiles`, else to the
   * local private folder (`local.privateDir`), never the public uploads
   * folder; one whose storage cannot keep files private is
   * refused; and every call that would give a file a public address
   * (`upload`, `getPublicUrl`, client uploads, signed downloads) is refused
   * for it. Their files are stored through `getPrivateFiles`.
   *
   * @experimental
   */
  privateCollections?: readonly string[];
}

/**
 * The local disk adapter a collection no storage plugin lists uploads to. An
 * upload directory given is used as given; the default is outside `public/`,
 * reading the folder a site used before it until its files are moved.
 */
function defaultLocalAdapter(
  local: MediaStorageConfig["local"]
): LocalStorageAdapter {
  const uploadDir = local?.uploadDir;
  const previousUploadDir =
    local?.previousUploadDir ??
    (uploadDir === undefined ? LEGACY_LOCAL_UPLOADS_DIR : undefined);
  return new LocalStorageAdapter({
    basePath: localUploadsDir(local),
    baseUrl: local?.publicPath ?? "/uploads",
    ...(previousUploadDir !== undefined
      ? { previousBasePath: previousUploadDir }
      : {}),
  });
}

/**
 * The folder the local adapter keeps public uploads in: the upload directory
 * given, else the default. The one reading, for the adapter's `basePath` and
 * for where the site keeps its media (`locationDescription`).
 */
function localUploadsDir(local: MediaStorageConfig["local"]): string {
  return local?.uploadDir ?? DEFAULT_LOCAL_UPLOADS_DIR;
}

/**
 * The adapter's type ("local", "s3"), naming it in the last-failed-write
 * record; "unknown" when the adapter cannot say, so recording a failure never
 * throws in place of the write's own error.
 */
function adapterType(adapter: IStorageAdapter): string {
  try {
    const type = adapter.getType();
    return typeof type === "string" && type !== "" ? type : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Where a collection's private files are kept.
 *
 * @experimental
 */
export interface PrivateFileStorageInfo {
  /**
   * The storage's type as its adapter names it: `"local"` for the local
   * disk's private folder, `"s3"` for `@nextlyhq/storage-s3`, and so on.
   */
  type: string;
  /**
   * Whether the files are on this server's own disk (`.nextly/private`),
   * which lasts only as long as the disk does: not on a serverless host.
   */
  local: boolean;
}

/** A write that answered but did not fully succeed: the error to record. */
type PartialFailure = { error: unknown } | undefined;

/**
 * Run one server-side write through `adapter` and record it for System
 * health: a throw, or an answer `partialFailure` reads as failed, as the
 * adapter's last failed write; full success as clearing it. The record is
 * kept per process (`last-write-failure`), and the write's own answer or
 * error reaches the caller as it always did.
 */
async function recordedWrite<T>(
  adapter: IStorageAdapter,
  write: () => Promise<T>,
  partialFailure: (result: T) => PartialFailure = () => undefined
): Promise<T> {
  let result: T;
  try {
    result = await write();
  } catch (error) {
    recordStorageWriteFailure(adapterType(adapter), error);
    throw error;
  }
  const failure = partialFailure(result);
  if (failure === undefined) recordStorageWriteSuccess();
  else recordStorageWriteFailure(adapterType(adapter), failure.error);
  return result;
}

/**
 * Refuse a call that would give a private collection's file a public address,
 * or would put it where it may be public. The public message is generic; what
 * to change goes to the operator.
 */
function refusePrivate(collection: string, why: string): never {
  throw NextlyError.configuration({
    logMessage: `The collection "${collection}" keeps private files: ${why}`,
    logContext: { collection, reason: "private-collection" },
  });
}

/**
 * A private collection's storage as `getAdapterForCollection` hands it out:
 * reading, checking and deleting pass through, and the calls that form a
 * public address or write under a key of the storage's choosing are refused.
 * Signed links and direct uploads are absent, so nothing reaches them by
 * feature detection either; the private-file store is the way to both.
 */
function privateAdapterView(
  collection: string,
  adapter: PrivateFileStorage
): IStorageAdapter {
  const view: IStorageAdapter = {
    upload: () =>
      refusePrivate(
        collection,
        "upload() gives a file a public address; store it through getPrivateFiles()."
      ),
    getPublicUrl: () =>
      refusePrivate(collection, "its files have no public address."),
    delete: filePath => adapter.delete(filePath),
    exists: filePath => adapter.exists(filePath),
    getType: () => adapter.getType(),
    getInfo: () => ({
      ...adapter.getInfo(),
      supportsSignedUrls: false,
      supportsClientUploads: false,
    }),
    read: (filePath, options) => adapter.read(filePath, options),
    head: filePath => adapter.head(filePath),
    readStream: (filePath, options) => adapter.readStream(filePath, options),
  };
  if (adapter.bulkDelete) {
    const bulkDelete = adapter.bulkDelete.bind(adapter);
    view.bulkDelete = filePaths => bulkDelete(filePaths);
  }
  return view;
}

/** How many of the fallback's deletes run at once. */
const FALLBACK_DELETES_AT_ONCE = 10;

/**
 * Delete each file through the adapter's single delete, for an adapter with
 * no bulk delete of its own: every file is tried, and each that is refused is
 * named with why, none stopping the rest. Also answers the first refusal
 * itself, which a bulk result keeps only as text.
 */
async function deleteEach(
  adapter: IStorageAdapter,
  filePaths: readonly string[]
): Promise<{ result: BulkDeleteResult; firstRejection: PartialFailure }> {
  const result: BulkDeleteResult = { successful: [], failed: [] };
  let firstRejection: PartialFailure;
  for (let at = 0; at < filePaths.length; at += FALLBACK_DELETES_AT_ONCE) {
    const batch = filePaths.slice(at, at + FALLBACK_DELETES_AT_ONCE);
    const outcomes = await Promise.allSettled(
      batch.map(path => adapter.delete(path))
    );
    for (const [index, outcome] of outcomes.entries()) {
      const filePath = batch[index];
      if (outcome.status === "fulfilled") {
        result.successful.push(filePath);
        continue;
      }
      const reason: unknown = outcome.reason;
      firstRejection ??= { error: reason };
      result.failed.push({
        filePath,
        error: reason instanceof Error ? reason.message : String(reason),
      });
    }
  }
  return { result, firstRejection };
}

// ============================================================
// MediaStorage Class
// ============================================================

/**
 * Unified Media Storage Manager.
 *
 * Routes uploads to appropriate storage backends based on collection
 * configuration. Supports plugin-based storage adapters for cloud
 * providers (S3, Vercel Blob) with collection-specific routing.
 *
 * Features:
 * - Plugin-based cloud storage (S3, Vercel Blob)
 * - Collection-specific routing
 * - Client-side upload URL generation
 * - Signed download URLs
 */
export class MediaStorage {
  /**
   * Registered storage plugins, each instance kept. Not keyed by name: two
   * plugins of one kind share a name (a public and a private store), and a
   * map by name would keep only the last, losing the first one's client
   * uploads and signed downloads.
   */
  private plugins: StoragePlugin[] = [];

  /**
   * The plugin whose storage takes every private collection no plugin lists
   * (`defaultForPrivateFiles`), if one says so.
   */
  private privateFilesHome: StoragePlugin | undefined;

  /**
   * The plugin that holds each collection: the last one to list it. Its
   * adapter stores the files and its signers make the links, both read from
   * this one entry so they cannot point at different storages.
   */
  private collectionPlugins: Map<string, StoragePlugin> = new Map();

  /** Storage configuration per collection */
  private collectionConfigs: Map<string, CollectionStorageConfig> = new Map();

  /** Local storage adapter (always available as fallback) */
  private localAdapter: IStorageAdapter;

  /**
   * The folder the local adapter keeps public uploads in, resolved against
   * the process's folder as the adapter resolves it: part of where this site
   * keeps its media (`locationDescription`).
   */
  private localFolder: string;

  /** Collections whose files are private, routed fail-closed. */
  private privateCollections: ReadonlySet<string>;

  /**
   * The local disk's private store, for a private collection no storage
   * plugin lists: a folder outside `public/`, reached through signed links.
   */
  private localPrivate: LocalPrivateStore;

  /**
   * Create a new MediaStorage instance.
   *
   * @param config - Optional configuration for storage initialization
   */
  constructor(config?: MediaStorageConfig) {
    // Always create local adapter as the fallback
    this.localAdapter = defaultLocalAdapter(config?.local);
    // Resolved against the process's folder, as the adapter resolves it.
    this.localFolder = resolve(localUploadsDir(config?.local));
    this.privateCollections = new Set(config?.privateCollections);
    // Links are signed with the install's secret, read on each use, as the
    // session handlers read it, so a rotation applies at once.
    this.localPrivate = new LocalPrivateStore({
      root: config?.local?.privateDir ?? "./.nextly/private",
      secret: () => env.NEXTLY_SECRET ?? "",
    });

    // Register plugins if provided
    if (config?.plugins) {
      for (const plugin of config.plugins) {
        this.registerPlugin(plugin);
      }
    }
  }

  // ============================================================
  // Plugin Registration
  // ============================================================

  /**
   * Register a storage plugin.
   *
   * Plugins provide storage adapters for specific collections.
   * When a collection is registered with a plugin, uploads for that
   * collection will be routed to the plugin's adapter.
   *
   * @param plugin - The storage plugin to register
   *
   * @example
   * ```typescript
   * const storage = new MediaStorage();
   *
   * storage.registerPlugin(s3Storage({
   *   bucket: 'my-bucket',
   *   region: 'us-east-1',
   *   collections: {
   *     media: true,
   *     'private-docs': { prefix: 'private/' }
   *   }
   * }));
   * ```
   */
  registerPlugin(plugin: StoragePlugin): void {
    // Skip disabled plugins (adapter will be null)
    if (!plugin.adapter) {
      return;
    }

    this.plugins.push(plugin);
    if (plugin.defaultForPrivateFiles === true) {
      // One home only: with two, which one a collection lands in would hang
      // on the order of the storage array, so the start is refused instead.
      if (this.privateFilesHome !== undefined) {
        throw NextlyError.configuration({
          logMessage: `Two storage plugins, "${this.privateFilesHome.name}" and "${plugin.name}", both declare defaultForPrivateFiles. Keep it on one, and list the private collections the other should hold in its collections.`,
          logContext: { reason: "two-private-files-homes" },
        });
      }
      this.privateFilesHome = plugin;
    }

    // Map collections to their adapters and configs
    for (const [collectionSlug, config] of Object.entries(plugin.collections)) {
      const collectionConfig: CollectionStorageConfig =
        typeof config === "boolean" ? {} : config;

      this.collectionPlugins.set(collectionSlug, plugin);
      this.collectionConfigs.set(collectionSlug, collectionConfig);
    }
  }

  // ============================================================
  // Adapter Resolution
  // ============================================================

  /**
   * Check if any storage adapter is configured.
   *
   * @returns True if at least one storage plugin is registered
   */
  hasAdapter(): boolean {
    // Always true — local adapter is always available
    return true;
  }

  /**
   * Where this site keeps its media, as text that is the same for the same
   * place and differs between places, for a fingerprint of it (the database's
   * stamp keeps a hash, never this text). Reads only; changes nothing.
   *
   * Each storage plugin is described by its type, its name, the collections it
   * holds and the address it forms for a file, which names the bucket or the
   * public URL in front of it where the adapter forms one; the local folder by
   * its resolved path. An adapter that forms no address (a private store) is
   * described without one. Sorted, so the order of the storage array does not
   * change it.
   *
   * @internal
   */
  locationDescription(): string {
    const lines = this.plugins.map(plugin => {
      let address: string;
      try {
        address = plugin.adapter.getPublicUrl("");
      } catch {
        address = "(no public address)";
      }
      const collections = Object.keys(plugin.collections).sort().join(",");
      return `${plugin.type}|${plugin.name}|${collections}|${address}`;
    });
    lines.push(`local|${this.localFolder}`);
    return lines.sort().join("\n");
  }

  /**
   * Get the storage adapter if available, or null if not configured.
   *
   * Unlike getAdapter(), this method does not throw an error if no storage
   * is configured. Useful for optional storage scenarios.
   *
   * @param collection - The collection slug (optional)
   * @returns The storage adapter instance, or null if not configured
   */
  getAdapterOrNull(collection?: string): IStorageAdapter | null {
    // A private collection never falls back to the public uploads folder:
    // its plugin's storage, or the local private folder when none lists it.
    if (collection && this.isPrivateCollection(collection)) {
      const adapter = this.privateHomeOf(collection);
      return keepsFilesPrivate(adapter)
        ? privateAdapterView(collection, adapter)
        : null;
    }
    const plugin = collection
      ? this.collectionPlugins.get(collection)
      : undefined;
    return plugin ? plugin.adapter : this.localAdapter;
  }

  /**
   * Get the storage adapter for a specific collection.
   *
   * If a plugin is configured for the collection, returns the plugin's adapter.
   * Otherwise, returns the default adapter (first registered plugin).
   *
   * @param collection - The collection slug (optional)
   * @returns The appropriate storage adapter
   * @throws Error if no storage plugin is configured
   */
  getAdapterForCollection(collection?: string): IStorageAdapter {
    // A private collection fails closed: its own storage, seen through a view
    // that forms no public address, or a refusal. Never the public uploads
    // folder, which serves every file it holds.
    if (collection && this.isPrivateCollection(collection)) {
      return privateAdapterView(collection, this.privateStorageFor(collection));
    }
    const plugin = collection
      ? this.collectionPlugins.get(collection)
      : undefined;
    // Fall back to local storage adapter (always available)
    return plugin ? plugin.adapter : this.localAdapter;
  }

  /**
   * Whether `collection`'s files are private.
   *
   * @experimental
   */
  isPrivateCollection(collection: string): boolean {
    return this.privateCollections.has(collection);
  }

  /**
   * The storage a private collection's files go to, or a refusal: when the
   * collection is not private, or when the storage plugin that takes it
   * cannot keep files private. A collection no storage plugin lists goes to
   * the home of private files ({@link privateHomeOf}). The one answer routing
   * and the private-file store share.
   */
  private privateStorageFor(collection: string): PrivateFileStorage {
    if (!this.isPrivateCollection(collection)) {
      return refusePrivate(collection, "it is not declared private.");
    }
    const adapter = this.privateHomeOf(collection);
    if (!keepsFilesPrivate(adapter)) {
      // The storage's own fix where it gives one, since only it knows which
      // of its options makes its files public.
      const hint =
        adapter.getInfo?.().privateFilesHint ??
        "Use a storage plugin that can keep files private.";
      return refusePrivate(
        collection,
        `its storage (${adapterType(adapter)}) cannot keep files private as configured. ${hint}`
      );
    }
    return adapter;
  }

  /**
   * Where a private collection's files go, before asking whether that storage
   * can keep them private: the plugin that lists the collection, else the
   * plugin declared the home of private files, else the local private folder.
   * Never the public uploads folder.
   */
  private privateHomeOf(collection: string): IStorageAdapter {
    return (
      this.collectionPlugins.get(collection)?.adapter ??
      this.privateFilesHome?.adapter ??
      this.localPrivate
    );
  }

  /**
   * A private collection's files: opaque keys, short links, no public
   * address. Refused when the collection is not private or its storage
   * cannot keep files private.
   *
   * @experimental
   */
  getPrivateFiles(collection: string): PrivateFileStore {
    const adapter = this.privateStorageFor(collection);
    const prefix = this.getCollectionConfig(collection)?.prefix;
    return privateFileStore(collection, adapter, {
      ...(prefix !== undefined ? { prefix } : {}),
      recordWrite: write => recordedWrite(adapter, write),
    });
  }

  /**
   * Where a private collection's files are kept: the storage's type, as the
   * start's storage log names it, and whether it is the local disk's private
   * folder. Derived from the one routing answer (`privateStorageFor`), so
   * what it says is where `getPrivateFiles` writes; refused as that is.
   *
   * @experimental
   */
  privateStorageOf(collection: string): PrivateFileStorageInfo {
    const adapter = this.privateStorageFor(collection);
    return {
      type: adapterType(adapter),
      local: adapter === this.localPrivate,
    };
  }

  /**
   * The local disk's private store, which answers the signed links of the
   * collections it holds (`/admin/api/files/local/<token>`).
   *
   * @experimental
   */
  getLocalPrivateStore(): LocalPrivateStore {
    return this.localPrivate;
  }

  /**
   * Whether the storage a collection's files go to can keep resized copies
   * beside them. A delete removes copies only from a storage that can have
   * them, so one that cannot is asked to remove nothing it never held.
   */
  keepsCopies(collection?: string): boolean {
    return keepsCopies(this.getAdapterForCollection(collection));
  }

  /**
   * Get configuration for a specific collection.
   *
   * @param collection - The collection slug
   * @returns The collection's storage configuration, or undefined
   */
  getCollectionConfig(collection: string): CollectionStorageConfig | undefined {
    return this.collectionConfigs.get(collection);
  }

  // ============================================================
  // Core Storage Operations
  // ============================================================

  /**
   * Upload file to appropriate storage based on collection.
   *
   * Routes the upload to the correct adapter based on collection
   * configuration. Applies collection-specific prefix if configured.
   *
   * @param buffer - The file buffer to upload
   * @param options - Upload options including filename, mimeType, collection
   * @returns Upload result with URL and path
   *
   * @example
   * ```typescript
   * const result = await storage.upload(buffer, {
   *   filename: 'photo.jpg',
   *   mimeType: 'image/jpeg',
   *   collection: 'media'
   * });
   * console.log(result.url); // Public URL
   * console.log(result.path); // Storage path for deletion
   * ```
   */
  async upload(buffer: Buffer, options: UploadOptions): Promise<UploadResult> {
    // Refused before anything is written, since an upload's answer is a
    // public URL, and outside the write record: a refused call is not a
    // storage failure. Client uploads and signed downloads are refused by the
    // private view's own info, which says it supports neither.
    if (options.collection && this.isPrivateCollection(options.collection)) {
      return refusePrivate(
        options.collection,
        "upload() gives a file a public address; store it through getPrivateFiles()."
      );
    }
    const adapter = this.getAdapterForCollection(options.collection);
    const config = options.collection
      ? this.getCollectionConfig(options.collection)
      : undefined;

    // Apply collection prefix if configured
    const uploadOptions = { ...options };
    if (config?.prefix) {
      uploadOptions.folder = config.prefix + (options.folder || "");
    }

    return recordedWrite(adapter, () => adapter.upload(buffer, uploadOptions));
  }

  /**
   * Delete file from storage.
   *
   * Determines correct adapter based on collection.
   *
   * @param filePath - The storage path/key of the file
   * @param collection - The collection slug (optional, for routing)
   */
  async delete(filePath: string, collection?: string): Promise<void> {
    const adapter = this.getAdapterForCollection(collection);
    // A delete is a write too, recorded as an upload is.
    return recordedWrite(adapter, () => adapter.delete(filePath));
  }

  /**
   * Bulk delete files from storage.
   * Uses adapter's native bulkDelete if available, otherwise falls back to
   * sequential individual deletes in chunks of 10.
   */
  async bulkDelete(
    filePaths: string[],
    collection?: string
  ): Promise<BulkDeleteResult> {
    const adapter = this.getAdapterForCollection(collection);
    // Asked to delete nothing, nothing was written: a past failure stands.
    if (filePaths.length === 0) return { successful: [], failed: [] };

    // Recorded as an upload is; a file the adapter answered as not deleted
    // is a failed write, though the call itself returned.
    if (adapter.bulkDelete) {
      const bulkDelete = adapter.bulkDelete.bind(adapter);
      return recordedWrite(
        adapter,
        () => bulkDelete(filePaths),
        result => (result.failed.length > 0 ? { error: undefined } : undefined)
      );
    }

    // Fallback: the adapter's own deletes, ten at a time. The first
    // rejection is kept so the record's reason is chosen from its code.
    let firstRejection: PartialFailure;
    return recordedWrite(
      adapter,
      async () => {
        const run = await deleteEach(adapter, filePaths);
        firstRejection = run.firstRejection;
        return run.result;
      },
      () => firstRejection
    );
  }

  /**
   * Check if file exists in storage.
   *
   * @param filePath - The storage path/key to check
   * @param collection - The collection slug (optional, for routing)
   * @returns True if file exists
   */
  async exists(filePath: string, collection?: string): Promise<boolean> {
    const adapter = this.getAdapterForCollection(collection);
    return adapter.exists(filePath);
  }

  /**
   * Get public URL for file.
   *
   * @param filePath - The storage path/key
   * @param collection - The collection slug (optional, for routing)
   * @returns Public URL to access the file
   */
  getPublicUrl(filePath: string, collection?: string): string {
    const adapter = this.getAdapterForCollection(collection);
    return adapter.getPublicUrl(filePath);
  }

  /**
   * Get storage type for a collection.
   *
   * @param collection - The collection slug (optional)
   * @returns Storage type identifier ('s3', 'vercel-blob')
   */
  getStorageType(collection?: string): string {
    const adapter = this.getAdapterForCollection(collection);
    return adapter.getType();
  }

  // ============================================================
  // Client Upload Support
  // ============================================================

  /**
   * Check if collection supports client-side uploads.
   *
   * Client-side uploads allow direct-to-storage uploads, bypassing
   * the server. This is essential for serverless platforms with
   * request body size limits (e.g., Vercel's 4.5MB limit).
   *
   * @param collection - The collection slug
   * @returns True if client uploads are enabled and supported
   */
  supportsClientUploads(collection: string): boolean {
    const config = this.getCollectionConfig(collection);
    if (!config?.clientUploads) return false;

    const adapter = this.getAdapterForCollection(collection);
    const info = adapter.getInfo?.();
    return info?.supportsClientUploads ?? false;
  }

  /**
   * Get client upload URL for direct-to-storage uploads.
   *
   * Generates a pre-signed URL that allows the client to upload
   * directly to the storage backend, bypassing the server.
   *
   * Only available if:
   * 1. Collection is configured with `clientUploads: true`
   * 2. The storage adapter supports client uploads
   *
   * @param filename - Original filename
   * @param mimeType - File MIME type
   * @param collection - Collection slug
   * @param options - The file's exact size, and the URL's lifetime
   * @returns Client upload data, or null if not supported
   * @throws NextlyError(VALIDATION_ERROR) when the claim fails the upload
   *   checks, is an SVG, or its extension does not name its type
   *
   * @example
   * ```typescript
   * // Server-side: generate upload URL
   * const uploadData = await storage.getClientUploadUrl(
   *   'photo.jpg',
   *   'image/jpeg',
   *   'media',
   *   { size: file.size }
   * );
   *
   * // Client-side: upload directly to storage
   * await fetch(uploadData.uploadUrl, {
   *   method: uploadData.method,
   *   headers: uploadData.headers,
   *   body: file
   * });
   * ```
   */
  async getClientUploadUrl(
    filename: string,
    mimeType: string,
    collection: string,
    options: ClientUploadOptions
  ): Promise<ClientUploadData | null> {
    if (!this.supportsClientUploads(collection)) {
      return null;
    }
    // Judged before anything is signed, here rather than in a route, so every
    // way of asking for a direct upload is held to it. The type signed is the
    // judged one, in its canonical spelling.
    const judged = assertClientUploadClaim({
      filename,
      mimeType,
      size: options.size,
    });

    // The plugin that holds the collection signs it, so the upload lands
    // where the collection's reads and deletes will look for it.
    const plugin = this.collectionPlugins.get(collection);
    if (!plugin?.getClientUploadUrl) return null;
    return plugin.getClientUploadUrl(
      filename,
      judged.mimeType,
      collection,
      options
    );
  }

  // ============================================================
  // Signed Download Support
  // ============================================================

  /**
   * Check if collection supports signed download URLs.
   *
   * @param collection - The collection slug
   * @returns True if signed downloads are enabled and supported
   */
  supportsSignedDownloads(collection: string): boolean {
    const config = this.getCollectionConfig(collection);
    if (!config?.signedDownloads) return false;

    const adapter = this.getAdapterForCollection(collection);
    const info = adapter.getInfo?.();
    return info?.supportsSignedUrls ?? false;
  }

  /**
   * Get signed download URL for secure file access.
   *
   * Generates a time-limited signed URL for accessing files in
   * private storage buckets. Only works if:
   * 1. Collection is configured with `signedDownloads: true`
   * 2. The storage adapter supports signed URLs
   *
   * @param filePath - Storage path/key of the file
   * @param collection - Collection slug
   * @param expiresIn - URL expiry time in seconds (optional)
   * @returns Signed URL, or null if not supported
   *
   * @example
   * ```typescript
   * const signedUrl = await storage.getSignedDownloadUrl(
   *   'private/doc.pdf',
   *   'private-docs',
   *   3600 // 1 hour
   * );
   * ```
   */
  async getSignedDownloadUrl(
    filePath: string,
    collection: string,
    expiresIn?: number
  ): Promise<string | null> {
    if (!this.supportsSignedDownloads(collection)) {
      return null;
    }

    const config = this.getCollectionConfig(collection);

    // The plugin that holds the collection signs the link, so it points at
    // the storage the file was written to.
    const plugin = this.collectionPlugins.get(collection);
    if (!plugin?.getSignedDownloadUrl) return null;
    return plugin.getSignedDownloadUrl(
      filePath,
      expiresIn ?? config?.signedUrlExpiresIn ?? 3600
    );
  }

  // ============================================================
  // Accessor Methods
  // ============================================================

  /**
   * Get the default storage adapter.
   *
   * @returns The default storage adapter (first registered plugin)
   * @throws Error if no storage plugin is configured
   */
  getDefaultAdapter(): IStorageAdapter {
    return this.localAdapter;
  }

  /**
   * Get list of registered plugins.
   *
   * @returns Array of registered storage plugins
   */
  getPlugins(): StoragePlugin[] {
    return [...this.plugins];
  }

  /**
   * Get the underlying storage adapter for a collection.
   *
   * Useful for passing to registerServices() which requires IStorageAdapter.
   *
   * @param collection - The collection slug (optional)
   * @returns The storage adapter instance
   */
  getAdapter(collection?: string): IStorageAdapter {
    return this.getAdapterForCollection(collection);
  }

  /**
   * Check if a collection has a configured storage adapter.
   *
   * @param collection - The collection slug
   * @returns True if a plugin is configured for this collection
   */
  hasCollectionAdapter(collection: string): boolean {
    return this.collectionPlugins.has(collection);
  }

  /**
   * Get list of collections with configured storage.
   *
   * @returns Array of collection slugs that have plugin storage
   */
  getConfiguredCollections(): string[] {
    return Array.from(this.collectionPlugins.keys());
  }

  /**
   * Check if any storage plugin is configured.
   *
   * @returns True if at least one storage plugin is registered
   */
  hasPlugins(): boolean {
    return this.plugins.length > 0;
  }
}

// ============================================================
// Singleton Management
// ============================================================

/**
 * The storage, held on `globalThis` under a registry symbol rather than in this
 * module, so every copy of the module in one process reads the same one. A
 * bundler can load this file more than once: an app's instrumentation and its
 * routes are separate entries, and a workspace that compiles Nextly's source
 * beside its built output holds a copy of each. The boot initializes storage
 * in one copy, and a route served by another must reach that storage, not
 * build an empty one that knows no private collection.
 *
 * It is the one answer: the boot registers this same instance as the
 * services' `mediaStorage`, which plugins reach, and a later
 * `initializeMediaStorage` or `resetMediaStorage` changes it for every copy.
 */
const MEDIA_STORAGE = Symbol.for("nextly.mediaStorage");
const held = globalThis as { [MEDIA_STORAGE]?: MediaStorage };

/**
 * Initialize the global MediaStorage instance with plugins.
 *
 * Called during Nextly initialization to set up storage with
 * configured plugins from nextly.config.ts.
 *
 * @param config - Storage configuration with plugins
 * @returns The initialized MediaStorage instance
 *
 * @example
 * ```typescript
 * // In Nextly initialization
 * import { initializeMediaStorage } from 'nextly/storage';
 *
 * const storage = initializeMediaStorage({
 *   plugins: config.storage, // From nextly.config.ts
 * });
 * ```
 */
export function initializeMediaStorage(
  config?: MediaStorageConfig
): MediaStorage {
  const storage = new MediaStorage(config);
  held[MEDIA_STORAGE] = storage;
  return storage;
}

/**
 * Get the global MediaStorage instance.
 *
 * Returns the storage `initializeMediaStorage` set up, from whichever copy of
 * this module set it: at the boot, the same instance the services register
 * and plugins' private files go through. Before anything is set up (a script,
 * or code that runs ahead of the boot) it creates one without plugins. After
 * the boot that is never right, as such a storage knows no private
 * collection, so it is still answered but the log says so.
 *
 * @returns The MediaStorage instance
 *
 * @example
 * ```typescript
 * import { getMediaStorage } from 'nextly/storage';
 *
 * const storage = getMediaStorage();
 * const result = await storage.upload(buffer, {
 *   filename: 'photo.jpg',
 *   mimeType: 'image/jpeg',
 *   collection: 'media'
 * });
 * ```
 */
export function getMediaStorage(): MediaStorage {
  const storage = held[MEDIA_STORAGE];
  if (storage) return storage;
  if (isServicesRegistered()) {
    consoleLogger.error(
      "[Nextly] Services are registered but no media storage was set up, so an empty one without storage plugins or private collections is used. Private file routes will refuse."
    );
  }
  const empty = new MediaStorage();
  held[MEDIA_STORAGE] = empty;
  return empty;
}

/**
 * Reset storage singleton.
 *
 * Clears the cached MediaStorage instance. Useful for testing
 * or when re-initializing with different configuration.
 *
 * @example
 * ```typescript
 * // In tests
 * beforeEach(() => {
 *   resetMediaStorage();
 * });
 * ```
 */
export function resetMediaStorage(): void {
  delete held[MEDIA_STORAGE];
}
