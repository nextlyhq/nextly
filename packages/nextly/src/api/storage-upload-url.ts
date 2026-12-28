/**
 * Storage Upload URL API Route Handler
 *
 * Provides an endpoint for generating pre-signed URLs for client-side uploads.
 * This allows direct-to-storage uploads that bypass serverless platform limits
 * (e.g., Vercel's 4.5MB request body limit).
 *
 * Only available when:
 * 1. A storage plugin (S3, etc.) is configured for the collection
 * 2. The collection has `clientUploads: true` in its config
 * 3. The storage adapter supports pre-signed upload URLs
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/nextly/storage/upload-url/route.ts
 * export { POST } from 'nextly/api/storage-upload-url';
 * ```
 *
 * Adapter-specific failures (no plugin, `clientUploads` not enabled,
 * Vercel-Blob `handleUpload` style adapters) collapse to canonical
 * `NextlyError.validation` shapes; per spec §13.8 the public messages
 * carry no collection-slug identifier and the slug lives in `logContext`.
 *
 * @module api/storage-upload-url
 */

import { z } from "zod";

import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { claimedWrite } from "../route-handler/request/session-write-checks";
import { getMediaStorage } from "../storage/storage";
import type { ClientUploadData } from "../storage/types";

import { respondData } from "./response-shapes";
import { requireRoutePermission } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

async function ensureServicesInitialized(): Promise<void> {
  await getCachedNextly();
}

const uploadUrlRequestSchema = z.object({
  filename: z.string().min(1, "filename is required"),
  mimeType: z.string().min(1, "mimeType is required"),
  collection: z.string().min(1, "collection is required"),
  /** The file's exact size in bytes: the signed URL accepts only a body of this length. */
  size: z.number().int().positive(),
  expiresIn: z.number().int().positive().optional(),
});

/**
 * POST handler for generating client upload URLs.
 *
 * Path: /api/nextly/storage/upload-url
 *
 * Request Body (JSON):
 * - filename: string - Original filename
 * - mimeType: string - File MIME type
 * - collection: string - Collection slug
 * - size: number - The file's exact size in bytes
 * - expiresIn?: number - Optional URL expiry in seconds
 *
 * The claim is judged before anything is signed, by the same checks and
 * settings as every upload (name, extension, type allowlist, size caps); an
 * SVG is never signed, and the extension must name the type. The URL binds
 * the type and the exact size, so storage refuses any other file.
 *
 * Requires create-media, matching the media-handlers upload route: a
 * pre-signed URL is a grant to write into the site's storage, so it
 * carries the same permission as a direct media upload.
 *
 * Response Codes:
 * - 200 OK: Upload URL generated successfully
 * - 400 Bad Request: Invalid input or client uploads not enabled
 * - 401 Unauthorized / 403 Forbidden: missing or insufficient credentials
 * - 500 Internal Server Error: URL generation failed
 *
 * Response: bare `ClientUploadData` (respondData); see the
 * `ClientUploadData` type for the field shape (`uploadUrl`, `path`,
 * `method`, `headers`, `expiresAt`).
 */
const handlePost = withErrorHandler(
  async (request: Request): Promise<Response> => {
    await ensureServicesInitialized();

    // Same permission surface as media-handlers' upload route: signing an
    // upload URL IS a media write.
    await requireRoutePermission(request, "create", "media");

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: "Validation failed.",
        publicData: {
          errors: [
            {
              path: "",
              code: "invalid_json",
              message: "Request body is not valid JSON.",
            },
          ],
        },
        logContext: { reason: "invalid-json-body" },
      });
    }

    let validated: z.infer<typeof uploadUrlRequestSchema>;
    try {
      validated = uploadUrlRequestSchema.parse(raw);
    } catch (err) {
      if (err instanceof z.ZodError) throw nextlyValidationFromZod(err);
      throw err;
    }

    const { filename, mimeType, collection, size, expiresIn } = validated;

    const storage = getMediaStorage();

    if (!storage.supportsClientUploads(collection)) {
      // Diagnose why and surface a canonical validation error. Per spec
      // §13.8, public messages avoid the collection slug; the slug rides in
      // logContext for operator triage.
      const config = storage.getCollectionConfig(collection);
      const adapter = storage.getAdapterForCollection(collection);
      const adapterInfo = adapter.getInfo?.();

      const baseLogContext: Record<string, unknown> = {
        collection,
        adapterType: adapterInfo?.type,
      };

      if (!config) {
        throw NextlyError.validation({
          errors: [
            {
              path: "collection",
              code: "STORAGE_NOT_CONFIGURED",
              message:
                "This collection is not configured with a storage plugin.",
            },
          ],
          logContext: { ...baseLogContext, reason: "no-storage-plugin" },
        });
      }

      if (!config.clientUploads) {
        throw NextlyError.validation({
          errors: [
            {
              path: "collection",
              code: "CLIENT_UPLOADS_DISABLED",
              message: "Client uploads are not enabled for this collection.",
            },
          ],
          logContext: {
            ...baseLogContext,
            reason: "clientUploads-not-enabled",
          },
        });
      }

      if (!adapterInfo?.supportsClientUploads) {
        throw NextlyError.validation({
          errors: [
            {
              path: "collection",
              code: "ADAPTER_UNSUPPORTED",
              message:
                "The configured storage adapter does not support client uploads.",
            },
          ],
          logContext: {
            ...baseLogContext,
            reason: "adapter-unsupported",
          },
        });
      }

      // Fallback for diagnostic gaps (none of the three checks matched).
      throw NextlyError.validation({
        errors: [
          {
            path: "collection",
            code: "CLIENT_UPLOADS_DISABLED",
            message: "Client uploads are not enabled for this collection.",
          },
        ],
        logContext: { ...baseLogContext, reason: "unknown" },
      });
    }

    let uploadData: ClientUploadData | null;
    try {
      uploadData = await storage.getClientUploadUrl(
        filename,
        mimeType,
        collection,
        { size, expiresIn }
      );
    } catch (err) {
      // Vercel Blob-style adapters require a different upload flow
      // (`handleUpload` in the route), not pre-signed URLs. Surface a
      // 400 with the canonical "use the standard upload endpoint" hint.
      if (
        err instanceof Error &&
        err.message.toLowerCase().includes("handleupload")
      ) {
        throw NextlyError.validation({
          errors: [
            {
              path: "collection",
              code: "ADAPTER_UNSUPPORTED",
              message:
                "This storage provider does not support pre-signed upload URLs. Use the standard upload endpoint instead.",
            },
          ],
          logContext: {
            collection,
            reason: "adapter-no-presigned-urls",
            cause: err.message,
          },
        });
      }
      throw err;
    }

    if (!uploadData) {
      throw NextlyError.internal({
        logContext: {
          collection,
          reason: "presigned-url-generation-returned-null",
        },
      });
    }

    return respondData(uploadData as unknown as Record<string, unknown>);
  }
);

/** `handlePost`, asked the session-write checks first (`claimedWrite`). */
export const POST = claimedWrite(handlePost);
