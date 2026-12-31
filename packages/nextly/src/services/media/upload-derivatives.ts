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
  type UploadDerivatives,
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
function thumbnailName(filename: string): string {
  return `thumb_${filename}`;
}

/**
 * An admin thumbnail's stored name: the thumbnail form with its square in
 * it, and the original's name without its extension, as a WebP file:
 * `thumb_96_photo.webp`. The storage makes each name unique as it makes the
 * original's.
 */
function adminThumbnailName(box: AdminThumbnailBox, filename: string): string {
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
  if (made.thumbnail) {
    const stored = await storeDerivedFile(deps, itemId, {
      buffer: made.thumbnail.buffer,
      filename: thumbnailName(file.filename),
      mimeType: "image/jpeg",
      part: "thumbnail",
    });
    if (stored) {
      result.thumbnailUrl = stored.url;
      result.stored.push(stored);
    }
  }
  const admin = await storeAdminThumbnails(deps, made, file.filename, itemId);
  result.thumbnail96Url = admin.urls[96] ?? null;
  result.thumbnail320Url = admin.urls[320] ?? null;
  result.stored.push(...admin.stored);
  return result;
}

/** One derived file to store, and the part a warning names it by. */
interface DerivedFile {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  part: string;
}

/**
 * How a warning about a derived file names who was storing it and what became
 * of the item without it: an upload stores the item without the file, while a
 * later fill leaves the item as it was.
 */
export interface DerivedFileWording {
  source: string;
  outcome: string;
}

const UPLOAD_WORDING: DerivedFileWording = {
  source: "[MediaService]",
  outcome: "stored without it",
};

/**
 * Store one derived file of the item `itemId`, retrying a transient storage
 * failure. Null when it could not be stored, with a warning naming the item
 * and the part: the file is derived, so its item stands without it.
 */
async function storeDerivedFile(
  deps: Pick<UploadDerivativesDeps, "storage" | "logger">,
  itemId: string,
  file: DerivedFile,
  wording: DerivedFileWording = UPLOAD_WORDING
): Promise<UploadResult | null> {
  try {
    return await withRetry(
      () =>
        deps.storage.upload(file.buffer, {
          filename: file.filename,
          mimeType: file.mimeType,
          collection: "media",
          // A derived file gets a new key each time it is made (a Replace
          // makes new ones), so its address never names other bytes and the
          // storage may tell browsers to keep it for a year.
          immutable: true,
        }),
      {
        maxAttempts: 3,
        baseDelayMs: 500,
        shouldRetry: isTransientError,
        onRetry: (err, attempt) => {
          // A storage error can quote a signed URL; errorForLog strips its
          // credentials and query before it is logged.
          deps.logger.warn(
            `${wording.source} Thumbnail upload retry ${attempt}`,
            {
              mediaId: itemId,
              error: errorForLog(err),
            }
          );
        },
      }
    );
  } catch (error) {
    deps.logger.warn(
      `${wording.source} Could not store the ${PART_NAMES[file.part] ?? file.part} for media item ${itemId}; ${wording.outcome}`,
      { mediaId: itemId, part: file.part, error: errorForLog(error) }
    );
    return null;
  }
}

/** The admin thumbnails stored, by their square, and every file stored. */
export interface StoredAdminThumbnails {
  urls: Partial<Record<AdminThumbnailBox, string>>;
  stored: UploadResult[];
}

/**
 * Store the admin thumbnails `made` holds for the item `itemId`, named from
 * its original's `filename`: every square by default, or only `boxes`, as a
 * later fill stores just the ones an item lacks, with `wording` for its
 * warnings. The one way both an upload and that fill store them, so the two
 * name and store them alike. A square that was not made, or could not be
 * stored, is left out.
 */
export async function storeAdminThumbnails(
  deps: Pick<UploadDerivativesDeps, "storage" | "logger">,
  made: Pick<UploadDerivatives, "adminThumbnails">,
  filename: string,
  itemId: string,
  options: {
    boxes?: readonly AdminThumbnailBox[];
    wording?: DerivedFileWording;
  } = {}
): Promise<StoredAdminThumbnails> {
  const result: StoredAdminThumbnails = { urls: {}, stored: [] };
  for (const box of options.boxes ?? ADMIN_THUMBNAIL_BOXES) {
    const thumbnail = made.adminThumbnails[box];
    if (!thumbnail) continue;
    const stored = await storeDerivedFile(
      deps,
      itemId,
      {
        buffer: thumbnail.buffer,
        filename: adminThumbnailName(box, filename),
        mimeType: "image/webp",
        part: `thumbnail${box}`,
      },
      options.wording
    );
    if (stored) {
      result.urls[box] = stored.url;
      result.stored.push(stored);
    }
  }
  return result;
}
