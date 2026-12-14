/**
 * Storage Environment Configuration
 *
 * Auto-detects and configures storage plugins based on environment variables.
 * This simplifies the user's nextly.config.ts by handling the storage setup internally.
 *
 * @example
 * ```typescript
 * // In nextly.config.ts
 * import { defineConfig } from "nextly/config";
 * import { getStorageFromEnv } from "nextly/storage";
 *
 * export default defineConfig({
 *   storage: getStorageFromEnv(),
 * });
 * ```
 */

import { consoleLogger } from "../shared/types";

import type { StoragePlugin } from "./types";

/**
 * Imports an optional storage adapter by name, at run time only.
 *
 * The name arrives as a parameter so no build step can fold it into a literal
 * `import("@nextlyhq/storage-s3")`: a host app's bundler would then try to
 * resolve a package the app may not have installed. `webpackIgnore` says the
 * same to webpack and Turbopack, for a host that bundles this module.
 */
function importOptionalPackage(specifier: string) {
  return import(/* webpackIgnore: true */ specifier);
}

// Try to load dotenv for config file execution context
async function ensureEnvLoaded(): Promise<void> {
  // Only load dotenv in Node.js environment (not edge runtime)
  // eslint-disable-next-line turbo/no-undeclared-env-vars
  if (typeof process !== "undefined" && !process.env._NEXTLY_ENV_LOADED) {
    try {
      const dotenv = await import("dotenv");
      dotenv.config();
      // eslint-disable-next-line turbo/no-undeclared-env-vars
      process.env._NEXTLY_ENV_LOADED = "true";
    } catch {
      // dotenv not available, environment should be loaded by the runtime
    }
  }
}

/**
 * Get storage plugins based on environment variables.
 *
 * Uses a cascade detection approach (first match wins):
 * 1. BLOB_READ_WRITE_TOKEN → Vercel Blob
 * 2. S3_BUCKET → S3 (also covers S3-compatible services: R2, Supabase, self-hosted)
 * 3. UPLOADTHING_TOKEN → Uploadthing
 * 4. Nothing detected → Local disk (zero-config default)
 *
 * For Vercel Blob:
 * - `BLOB_READ_WRITE_TOKEN`: Required token
 *
 * For S3 and S3-compatible services:
 * - `S3_BUCKET`: Required bucket name
 * - `S3_REGION`: Required region
 * - `AWS_ACCESS_KEY_ID`: Required access key
 * - `AWS_SECRET_ACCESS_KEY`: Required secret key
 * - `S3_ENDPOINT`: Optional custom endpoint (for R2 and self-hosted servers)
 * - `S3_PUBLIC_URL`: Optional public URL prefix
 * - `S3_FORCE_PATH_STYLE`: Optional "true" for path-style URLs (most self-hosted servers)
 *
 * For Uploadthing:
 * - `UPLOADTHING_TOKEN`: Required API token
 *
 * @returns Array of configured storage plugins (always returns at least local storage)
 */
export async function getStorageFromEnv(): Promise<StoragePlugin[]> {
  // Ensure environment variables are loaded
  await ensureEnvLoaded();

  // --- Cascade 1: Vercel Blob ---
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  if (blobToken) {
    try {
      const { vercelBlobStorage } = await importOptionalPackage(
        "@nextlyhq/storage-vercel-blob"
      );
      consoleLogger.info(
        "[Nextly] Storage: Vercel Blob (auto-detected from BLOB_READ_WRITE_TOKEN)"
      );
      return [
        vercelBlobStorage({ token: blobToken, collections: { media: true } }),
      ];
    } catch {
      consoleLogger.warn(
        "[Nextly] BLOB_READ_WRITE_TOKEN set but @nextlyhq/storage-vercel-blob not installed. Run: pnpm add @nextlyhq/storage-vercel-blob"
      );
    }
  }

  // --- Cascade 2: S3 (also R2, Supabase, DigitalOcean Spaces, self-hosted servers) ---
  const s3Bucket = process.env.S3_BUCKET;
  if (s3Bucket) {
    const region = process.env.S3_REGION;
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

    if (!region || !accessKeyId || !secretAccessKey) {
      const missing = [];
      if (!region) missing.push("S3_REGION");
      if (!accessKeyId) missing.push("AWS_ACCESS_KEY_ID");
      if (!secretAccessKey) missing.push("AWS_SECRET_ACCESS_KEY");
      consoleLogger.warn(
        `[Nextly] S3_BUCKET set but missing: ${missing.join(", ")}. Falling back to local storage.`
      );
    } else {
      try {
        const { s3Storage } = await importOptionalPackage(
          "@nextlyhq/storage-s3"
        );
        consoleLogger.info(
          "[Nextly] Storage: S3 (auto-detected from S3_BUCKET)"
        );
        return [
          s3Storage({
            bucket: s3Bucket,
            region,
            accessKeyId,
            secretAccessKey,
            endpoint: process.env.S3_ENDPOINT,
            // eslint-disable-next-line turbo/no-undeclared-env-vars
            publicUrl: process.env.S3_PUBLIC_URL,
            // eslint-disable-next-line turbo/no-undeclared-env-vars
            forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
            collections: { media: true },
          }),
        ];
      } catch {
        consoleLogger.warn(
          "[Nextly] S3_BUCKET set but @nextlyhq/storage-s3 not installed. Run: pnpm add @nextlyhq/storage-s3"
        );
      }
    }
  }

  // --- Cascade 3: Uploadthing ---
  const uploadthingToken = process.env.UPLOADTHING_TOKEN;
  if (uploadthingToken) {
    try {
      const { uploadthingStorage } = await importOptionalPackage(
        "@nextlyhq/storage-uploadthing"
      );
      consoleLogger.info(
        "[Nextly] Storage: Uploadthing (auto-detected from UPLOADTHING_TOKEN)"
      );
      return [
        uploadthingStorage({
          token: uploadthingToken,
          collections: { media: true },
        }),
      ];
    } catch {
      consoleLogger.warn(
        "[Nextly] UPLOADTHING_TOKEN set but @nextlyhq/storage-uploadthing not installed. Run: pnpm add @nextlyhq/storage-uploadthing"
      );
    }
  }

  // --- Cascade 4: Local disk (default fallback) ---
  // No cloud storage env vars detected — use local filesystem.
  // This enables zero-config development: just run `pnpm dev` and uploads work.
  const { localStorage } = await import("./adapters/local-plugin");
  consoleLogger.info(
    "[Nextly] Storage: Local disk (no cloud env vars detected, using ./.nextly/uploads)"
  );
  return [localStorage({ collections: { media: true } })];
}
