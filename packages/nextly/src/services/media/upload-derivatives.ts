/**
 * The files an image's upload stores beside it, and what its record keeps of
 * them: the 480 px thumbnail (`thumbnailUrl`), the two admin-only thumbnails
 * (`thumbnail96Url`, `thumbnail320Url`) and the picture's main color
 * (`mainColor`).
 *
 * One implementation for both ways a file arrives, an upload and a Replace,
 * so the two can never store different files or name them differently. Each
 * is derived and never essential: a part that cannot be made or stored is
 * left out, with a warning naming the item, and the file is stored without
 * it, as a failed 480 px thumbnail always was.
 *
 * @module services/media/upload-derivatives
 */
import { errorForLog } from "../../domains/media/remove-stored-files";
import {
  ADMIN_THUMBNAIL_BOXES,
  warnNoImageProcessingOnce,
  type AdminThumbnailBox,
  type ImageProcessor,
} from "../../storage/image-processor";
import { isTransientError, withRetry } from "../../storage/retry";
import type { UploadOptions, UploadResult } from "../../storage/types";

/** What an upload's derived files need: the image tools, the storage, a log. */
export interface UploadDerivativesDeps {
  images: Pick<ImageProcessor, "uploadDerivatives">;
  storage: {
    upload(buffer: Buffer, options: UploadOptions): Promise<UploadResult>;
  };
  logger: { warn(message: string, context?: Record<string, unknown>): void };
}

/** What the record keeps of an image's derived files, and where they went. */
export interface StoredDerivatives {
  thumbnailUrl: string | null;
  thumbnail96Url: string | null;
  thumbnail320Url: string | null;
  mainColor: string | null;
  /** Every derived file stored, so a caller can remove them again. */
  stored: UploadResult[];
}

/** What a media record keeps of an image's derived files. */
export interface RecordedDerivatives {
  thumbnailUrl: string | null;
  thumbnail96Url: string | null;
  thumbnail320Url: string | null;
  mainColor: string | null;
}

/**
 * The record's fields for `derived`: each one's URL and the main color, or
 * none of them for a file that is not an image (`null`).
 */
export function recordedDerivatives(
  derived: StoredDerivatives | null
): RecordedDerivatives {
  return {
    thumbnailUrl: derived?.thumbnailUrl ?? null,
    thumbnail96Url: derived?.thumbnail96Url ?? null,
    thumbnail320Url: derived?.thumbnail320Url ?? null,
    mainColor: derived?.mainColor ?? null,
  };
}

/** The 480 px thumbnail's stored name: `thumb_` before the original's. */
export function thumbnailName(filename: string): string {
  return `thumb_${filename}`;
}

/**
 * An admin thumbnail's stored name: the thumbnail form with its square in
 * it, and the original's name without its extension, as a WebP file:
 * `thumb_96_photo.webp`. The storage makes each name unique as it makes the
 * original's.
 */
export function adminThumbnailName(
  box: AdminThumbnailBox,
  filename: string
): string {
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return `thumb_${box}_${stem}.webp`;
}

/** What each part is called in a warning. */
const PART_NAMES: Record<string, string> = {
  thumbnail: "480 px thumbnail",
  thumbnail96: "96 px admin thumbnail",
  thumbnail320: "320 px admin thumbnail",
  mainColor: "main color",
};

/**
 * Make and store the derived files of the image `file` for the item `itemId`.
 * Nothing for an install without image processing, which says so once per
 * server start.
 */
export async function storeUploadDerivatives(
  deps: UploadDerivativesDeps,
  file: { buffer: Buffer; filename: string },
  itemId: string
): Promise<StoredDerivatives> {
  const none: StoredDerivatives = {
    thumbnailUrl: null,
    thumbnail96Url: null,
    thumbnail320Url: null,
    mainColor: null,
    stored: [],
  };
  let made: Awaited<ReturnType<ImageProcessor["uploadDerivatives"]>>;
  try {
    made = await deps.images.uploadDerivatives(file.buffer);
  } catch (error) {
    deps.logger.warn("[MediaService] Thumbnail generation failed", {
      mediaId: itemId,
      error: errorForLog(error),
    });
    return none;
  }
  if (made === null) {
    warnNoImageProcessingOnce(deps.logger);
    return none;
  }
  // One line when nothing could be made (the image would not decode), rather
  // than one per part saying the same thing.
  if (made.failed.length === Object.keys(PART_NAMES).length) {
    deps.logger.warn(
      `[MediaService] Could not make any thumbnail or the main color for media item ${itemId}; stored without them`,
      { mediaId: itemId, parts: made.failed }
    );
  } else {
    for (const part of made.failed) {
      deps.logger.warn(
        `[MediaService] Could not make the ${PART_NAMES[part] ?? part} for media item ${itemId}; stored without it`,
        { mediaId: itemId, part }
      );
    }
  }
  const result: StoredDerivatives = { ...none, mainColor: made.mainColor };
  const store = async (
    buffer: Buffer,
    filename: string,
    mimeType: string,
    part: string
  ): Promise<string | null> => {
    try {
      const stored = await withRetry(
        () =>
          deps.storage.upload(buffer, {
            filename,
            mimeType,
            collection: "media",
          }),
        {
          maxAttempts: 3,
          baseDelayMs: 500,
          shouldRetry: isTransientError,
          onRetry: (err, attempt) => {
            // A storage error can quote a signed URL; errorForLog strips its
            // credentials and query before it is logged.
            deps.logger.warn(
              `[MediaService] Thumbnail upload retry ${attempt}`,
              {
                mediaId: itemId,
                error: errorForLog(err),
              }
            );
          },
        }
      );
      result.stored.push(stored);
      return stored.url;
    } catch (error) {
      deps.logger.warn(
        `[MediaService] Could not store the ${PART_NAMES[part] ?? part} for media item ${itemId}; stored without it`,
        { mediaId: itemId, part, error: errorForLog(error) }
      );
      return null;
    }
  };
  if (made.thumbnail) {
    result.thumbnailUrl = await store(
      made.thumbnail.buffer,
      thumbnailName(file.filename),
      "image/jpeg",
      "thumbnail"
    );
  }
  for (const box of ADMIN_THUMBNAIL_BOXES) {
    const thumbnail = made.adminThumbnails[box];
    if (!thumbnail) continue;
    const url = await store(
      thumbnail.buffer,
      adminThumbnailName(box, file.filename),
      "image/webp",
      `thumbnail${box}`
    );
    if (box === 96) result.thumbnail96Url = url;
    else result.thumbnail320Url = url;
  }
  return result;
}
