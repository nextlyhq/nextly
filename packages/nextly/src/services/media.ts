/**
 * Media Service
 *
 * Handles CRUD operations for media files with integrated storage and image processing
 *
 * Features:
 * - Auto-detects storage (Vercel Blob, S3, R2, or local filesystem)
 * - Automatic thumbnail generation for images: the whole image, fitted
 *   inside 480x480. No other size is made.
 * - Image optimization (compression, WebP conversion)
 * - Pagination, search, filtering, sorting
 * - File validation and error handling
 * - Retry logic with exponential backoff for transient storage failures
 *
 * @example
 * ```typescript
 * const mediaService = new MediaService(adapter, logger);
 *
 * // Upload image
 * const result = await mediaService.uploadMedia({
 *   file: buffer,
 *   filename: 'photo.jpg',
 *   mimeType: 'image/jpeg',
 *   size: 1024000,
 *   uploadedBy: userId,
 * });
 * ```
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { and, count, desc, asc, eq, inArray, sql } from "drizzle-orm";

import {
  getMediaStorage,
  getImageProcessor,
  withRetry,
  isTransientError,
} from "@nextly/storage";

// Actor threading + outbox recording for media writes. Each write records a
// durable `media.*` event in the same transaction as the row change.
import { actorForWrite, type RequestActor } from "../auth/request-actor";
import { contentHashOf } from "../domains/media/hash-backfill/content-hash";
import { withoutFingerprint } from "../domains/media/hash-backfill/without-fingerprint";
import {
  lockMediaFolders,
  lockMediaItems,
} from "../domains/media/lock-media-items";
import type {
  MediaLibraryCounts,
  UnusedSources,
} from "../domains/media/media-library-query";
import type { DeleteClaim } from "../domains/media/pending-delete";
import {
  filesToRemoveOf,
  errorForLog,
  filesKeptByOthers,
  removeStoredFiles,
  storageReadingOf,
  type StoredFileSearch,
} from "../domains/media/remove-stored-files";
import { storedSizesOf } from "../domains/media/retired-image-sizes-store";
import {
  revalidateMedia,
  withMediaRevalidationBatch,
} from "../domains/media/revalidate-media";
import { StoredFileSearchReader } from "../domains/media/stored-file-search";
import type { MediaFilesRecord } from "../domains/media/stored-files";
import type { RetentionRunner } from "../domains/retention/runner";
import type { WebhookFastDrainScheduler } from "../domains/webhooks/after-drain";
import { recordMutationEvent } from "../domains/webhooks/record-mutation-event";
import { NEXTLY_ERROR_STATUS } from "../errors/error-codes";
import { failureText } from "../errors/failure-text";
import { keysToSnakeCase } from "../lib/case-conversion";
import { withoutStoredSizes } from "../lib/media-variant";
import { inPluginTransaction } from "../shared/lib/plugin-transaction-scope";
import { refusesUpload } from "../storage/image-processor";
import { isImageMimeType, validateFileSize } from "../types/media";
import type {
  Media,
  MediaParams,
  MediaListResponse,
  MediaResponse,
  MediaManyResponse,
  DeleteMediaResponse,
  UploadMediaInput,
  UpdateMediaInput,
  MediaView,
} from "../types/media";

import { BaseService } from "./base-service";
import {
  recordedDerivatives,
  storeUploadDerivatives,
  type StoredDerivatives,
} from "./media/upload-derivatives";
import type { Logger } from "./shared";

/**
 * The shape both legacy bulk media methods report.
 *
 * Named rather than written inline on each signature, because the wrapper that
 * opens the invalidation batch and the fan-out it delegates to must agree on
 * it exactly — two copies of a nine-line structural type are two things to keep
 * in step, and nothing would catch them drifting apart except the next reader.
 */
interface BulkOutcome<TResult> {
  success: boolean;
  totalFiles: number;
  successCount: number;
  failureCount: number;
  results: TResult[];
}

/** Per-file outcome of a bulk upload: positional, since a failure has no id. */
type BulkUploadOutcome = BulkOutcome<{
  filename: string;
  success: boolean;
  data?: Media;
  error?: string;
  statusCode?: number;
}>;

/** Per-id outcome of a bulk delete. */
type BulkDeleteOutcome = BulkOutcome<{
  mediaId: string;
  success: boolean;
  error?: string;
}>;

/**
 * A media row as the table holds it. One stored before image sizes were
 * removed may still carry `sizes`, which only the removal of its files reads;
 * every row carries its file's `sha256`. Every row this service hands back
 * goes through `handedBack`.
 */
type StoredMediaRow = Media & { sizes?: unknown; sha256?: unknown };

/**
 * A stored row as this service hands it back: the `Media` shape, without the
 * retired `sizes` (`withoutStoredSizes`) and without the file's fingerprint.
 * The media events carry the fingerprint, as they carry the whole stored row;
 * `Media` does not declare it, so a caller's typed result matches what it
 * receives.
 */
function handedBack(row: StoredMediaRow): Media {
  return withoutFingerprint(withoutStoredSizes(row));
}

/** What one file of a bulk upload or delete failed with. */
const failedWith = (error: unknown): string =>
  error instanceof Error ? failureText(error) : "Unknown error";

/** What a bulk upload or delete of `totalFiles` came to, from each file's own result. */
function outcomeOf<T extends { success: boolean }>(
  totalFiles: number,
  results: T[]
) {
  const successCount = results.filter(r => r.success).length;
  return {
    success: successCount > 0,
    totalFiles,
    successCount,
    failureCount: results.length - successCount,
    results,
  };
}

export class MediaService extends BaseService {
  // Lazy-initialized to avoid capturing a stale MediaStorage singleton
  // before storage plugins are registered via registerServices()
  private get storage() {
    return getMediaStorage();
  }
  private get imageProcessor() {
    return getImageProcessor();
  }

  // A short prune pass on the write path: enough to keep the outbox from
  // growing unbounded without turning a media write into a long maintenance job.
  private static readonly WRITE_PATH_PRUNE_BATCHES = 2;

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    /**
     * Shared post-response drain fast path. This service records media outbox
     * events directly, so callers that reach it WITHOUT the unified media
     * service (the exported server actions via `ServiceContainer.media`) still
     * get the immediate drain. Left undefined when the unified service wraps
     * this one (that wrapper offers the drain itself), so the drain is offered
     * exactly once per write.
     */
    private readonly fastDrainScheduler?: WebhookFastDrainScheduler,
    /**
     * Prunes after a write, paired with the drain fast path. The shared runner
     * carries both passes — the webhook outbox and the audit trails — each on
     * its own window and gate, and is absent only when neither has anything to
     * prune.
     */
    private readonly retentionRunner?: RetentionRunner,
    /**
     * The per-file byte cap from the installation's upload policy. Supplied by
     * whoever constructs this service, because the policy is resolved once and
     * this writer is not where it is decided — a default here silently refused
     * files the configured cap permits.
     */
    private readonly maxUploadBytes?: number
  ) {
    super(adapter, logger);
  }

  /**
   * Whether this service's writes would join a plugin's `ctx.db.transaction`
   * as a savepoint the plugin can still roll back. Both conditions hold only
   * on SQLite: the plugin's work is marked as running in its transaction, and
   * the adapter reports one open on the connection this service writes
   * through. On PostgreSQL and MySQL the service writes on its own connection
   * and commits independently, so the adapter reports none.
   */
  private joinsPluginTransaction(): boolean {
    return inPluginTransaction() && this.adapter.inTransaction();
  }

  /** How this service reads the media rows that may share a file (filesKeptByOthers). */
  /**
   * The item's row, locked and re-read inside `tx` so a write sees the
   * latest committed state, or undefined when a concurrent delete removed it.
   */
  private async lockedRow(
    tx: TransactionContext,
    mediaId: string
  ): Promise<StoredMediaRow | undefined> {
    await lockMediaItems(tx, [mediaId]);
    const rows = await tx.select<StoredMediaRow>("media", {
      where: this.whereEq("id", mediaId),
    });
    return rows[0];
  }

  private get storedFileSearch(): StoredFileSearch {
    return new StoredFileSearchReader(this.adapter, this.logger).search;
  }

  /**
   * Post-write webhook maintenance for callers that use this service directly:
   * offer the fast drain, then a short retention pass. No-op when no scheduler
   * was injected (the unified media service handles the drain in that path).
   * Both absorb their own failures, so this never turns a committed write into
   * an error.
   */
  private async afterWrite(recorded: boolean): Promise<void> {
    if (!this.fastDrainScheduler && !this.retentionRunner) {
      return;
    }
    // Once the write is durable: a drain started inside an enclosing SQLite
    // transaction would deliver the outbox row it may still roll back.
    await this.afterCommit(async () => {
      // Only schedule the fast drain when an event was actually recorded: an
      // install with no endpoint and audit off records nothing, so offering
      // the drain would pay a fresh `nextly_webhooks` query on every media
      // write for no subscriber. Retention still runs — it prunes prior rows
      // regardless.
      if (recorded) this.fastDrainScheduler?.offer();
      await this.retentionRunner?.maybeRun(
        MediaService.WRITE_PATH_PRUNE_BATCHES
      );
    });
  }

  /**
   * Run `effect` once this service's write is durable: now on PostgreSQL and
   * MySQL, and after the enclosing transaction commits on SQLite. For the
   * unified media service, whose events follow the writes made here.
   */
  whenCommitted(effect: () => unknown): Promise<void> {
    return this.afterCommit(effect);
  }

  /**
   * What decides which items are unused: the usage table and the records
   * outside content that keep an item by its address. `null` before
   * `nextly migrate` has created the usage table. Asked on the pool: nothing
   * here runs inside a caller's transaction.
   */
  private async unusedSources(): Promise<UnusedSources | null> {
    // Loaded when the library is read, not with the service.
    const [{ mediaUsagePresent }, { mediaAddressHolders }] = await Promise.all([
      import("../domains/media/usage/media-usage-store"),
      import("../domains/media/media-address-holders"),
    ]);
    if (!(await mediaUsagePresent(this.adapter, this.logger))) return null;
    return {
      usage: this.tables.nextlyMediaUsage,
      holders: await mediaAddressHolders(this.adapter, this.tables),
      dialect: this.adapter.getCapabilities().dialect,
    };
  }

  /**
   * How many records outside content keep `address`: users' avatars, the
   * email brand's logo and the site's logos, asked as the `unused` view asks
   * them (`mediaAddressHolders`). A Replace keeps the old file while any
   * does, since each goes on naming that address. Asked on the pool.
   */
  async addressHolderCount(address: string): Promise<number> {
    // Loaded when it is asked, not with the service.
    const [{ mediaAddressHolders }, { holderKeeps }] = await Promise.all([
      import("../domains/media/media-address-holders"),
      import("../domains/media/media-library-query"),
    ]);
    const dialect = this.adapter.getCapabilities().dialect;
    let held = 0;
    for (const holder of await mediaAddressHolders(this.adapter, this.tables)) {
      const [row] = await this.db
        .select({ value: count() })
        .from(holder.table)
        .where(holderKeeps(holder, address, dialect));
      held += Number(row?.value ?? 0);
    }
    return held;
  }

  /**
   * Whether anything uses the item `mediaId`: a document's field, by the usage
   * record, or a record outside content that keeps it by its address (an
   * avatar, a logo). The `unused` view's own condition, asked of one item, so
   * the two cannot come to answer differently.
   *
   * In use whenever that cannot be known: before `nextly migrate` has made
   * the usage table, and while the record is unbuilt for content written
   * before it existed (or a rebuild starts or ends during the read). An id
   * no item has also reads as in use, since there is nothing to free. A
   * caller deleting what nothing uses therefore never deletes on a guess.
   * Asked on the pool.
   */
  async isInUse(mediaId: string): Promise<boolean> {
    const unused = await this.unusedSources();
    if (unused === null) return true;
    const { media } = this.tables;
    // Loaded when it is asked, not with the service.
    const [{ notPendingDelete, unusedItem }, { readWithinOneBuild }] =
      await Promise.all([
        import("../domains/media/media-library-query"),
        import("../domains/media/usage/media-usage-store"),
      ]);
    // How many items with this id nothing uses: one when it is free.
    const countUnused = async (): Promise<number> => {
      const [row] = await this.db
        .select({ value: count() })
        .from(media)
        .where(
          and(
            eq(media.id, mediaId),
            notPendingDelete(media),
            unusedItem(media, unused)
          )
        );
      return Number(row?.value ?? 0);
    };
    const { value, recorded } = await readWithinOneBuild(
      this.adapter,
      countUnused
    );
    if (!recorded) return true;
    return value === 0;
  }

  /**
   * The sidebar's counts, in one query: every folder's items (and the items
   * in no folder), and each view's. Grouped by folder, with each view's
   * condition summed inside the group, so the whole library is read once
   * and nothing is counted in the application.
   *
   * `unused` is `null` before `nextly migrate` has created the usage table.
   * `usageRecorded` says whether the record has been built for content
   * written before it existed (`nextly media reindex-usage`): until then an
   * item that content uses can read as unused.
   */
  async countLibrary(): Promise<MediaLibraryCounts> {
    const { media } = this.tables;
    const unused = await this.unusedSources();
    // Loaded when the library is read, not with the service.
    const [
      { mediaLibraryCountsOf, missingAltText, notPendingDelete, unusedItem },
      { readWithinOneBuild },
    ] = await Promise.all([
      import("../domains/media/media-library-query"),
      import("../domains/media/usage/media-usage-store"),
    ]);
    // Counted within one build of the record (`readWithinOneBuild`): the
    // counts are trusted as complete only when one build stood throughout,
    // so a rebuild that starts or finishes meanwhile reads as unbuilt.
    const present = unused !== null;
    const countGroups = () =>
      this.db
        .select({
          folderId: media.folderId,
          items: count(),
          missingAlt: sql<
            number | string | null
          >`SUM(CASE WHEN ${missingAltText(media)} THEN 1 ELSE 0 END)`,
          unused: unused
            ? sql<
                number | string | null
              >`SUM(CASE WHEN ${unusedItem(media, unused)} THEN 1 ELSE 0 END)`
            : sql<number>`0`,
        })
        .from(media)
        // Never an item deleted inside the Undo window, as every library read.
        .where(notPendingDelete(media))
        .groupBy(media.folderId);
    const { value: groups, recorded } = present
      ? await readWithinOneBuild(this.adapter, countGroups)
      : { value: await countGroups(), recorded: false };
    return mediaLibraryCountsOf(groups, { present, recorded });
  }

  /**
   * List media with pagination, search, filtering, and sorting
   */
  async listMedia(
    params?: MediaParams & { view?: MediaView }
  ): Promise<MediaListResponse> {
    try {
      const {
        page = 1,
        limit = 24,
        search,
        type,
        folderId,
        view,
        sortBy = "uploadedAt",
        sortOrder = "desc",
      } = params || {};

      const { media } = this.tables;

      // The same narrowing a folder's contents and the sidebar's counts use,
      // loaded when the library is read, not with the service.
      const { mediaQueryCondition } = await import(
        "../domains/media/media-library-query"
      );
      const unused = view === "unused" ? await this.unusedSources() : null;
      const whereClause = mediaQueryCondition(
        media,
        unused,
        { folderId, search, type, view },
        this.dialect
      );

      // The id breaks ties: files sharing the sorted value (an upload time,
      // which MySQL keeps to the second, or a size) are otherwise ordered as
      // the database likes, which may differ from page to page, so one file
      // shows on two pages and another on none.
      const orderFn = sortOrder === "asc" ? asc : desc;
      const orderByClause = [orderFn(media[sortBy]), orderFn(media.id)];

      const offset = (page - 1) * limit;

      const readPage = async () => {
        const countResult = await this.db
          .select({ value: count() })
          .from(media)
          .where(whereClause);
        let query = this.db.select().from(media);
        if (whereClause) {
          query = query.where(whereClause);
        }
        const rows = await query
          .orderBy(...orderByClause)
          .limit(limit)
          .offset(offset);
        return { total: Number(countResult[0]?.value ?? 0), rows };
      };

      // Unused answers for the usage record it read itself: its page and
      // total are read within one build of the record (`readWithinOneBuild`),
      // so a rebuild that starts or finishes meanwhile reads as unbuilt, and
      // the admin lists the view on this answer's own word rather than on the
      // counts', which another request read at another moment. No other list
      // reads the record, so none says anything of it.
      let usageRecorded: boolean | undefined;
      let listed: Awaited<ReturnType<typeof readPage>>;
      if (view !== "unused") {
        listed = await readPage();
      } else if (unused === null) {
        listed = await readPage();
        usageRecorded = false;
      } else {
        const { readWithinOneBuild } = await import(
          "../domains/media/usage/media-usage-store"
        );
        const read = await readWithinOneBuild(this.adapter, readPage);
        listed = read.value;
        usageRecorded = read.recorded;
      }
      const { total, rows: results } = listed;

      const totalPages = Math.ceil(total / limit);

      return {
        success: true,
        statusCode: 200,
        message: `Found ${results.length} media file(s)`,
        data: (results as StoredMediaRow[]).map(row => handedBack(row)),
        meta: {
          total,
          page,
          limit,
          totalPages,
          ...(usageRecorded === undefined ? {} : { usageRecorded }),
        },
      };
    } catch (error) {
      this.logger.error("[MediaService] List media error", { error: error });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to fetch media",
        data: null,
      };
    }
  }

  /**
   * Get media by ID
   */
  async getMediaById(mediaId: string): Promise<MediaResponse> {
    try {
      const { media } = this.tables;

      const result = await this.db
        .select()
        .from(media)
        .where(sql`${media.id} = ${mediaId}`)
        .limit(1);

      if (result.length === 0) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Media not found",
          data: null,
        };
      }

      return {
        success: true,
        statusCode: 200,
        message: "Media retrieved successfully",
        data: handedBack(result[0] as StoredMediaRow),
      };
    } catch (error) {
      this.logger.error("[MediaService] Get media error", { error: error });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve media",
        data: null,
      };
    }
  }

  /**
   * Several media files by id, in one query: what `getMediaById` answers for
   * each, without the ids that have no file. The caller bounds how many ids
   * one call asks for.
   */
  async getMediaByIds(mediaIds: readonly string[]): Promise<MediaManyResponse> {
    if (mediaIds.length === 0) {
      return {
        success: true,
        statusCode: 200,
        message: "Media retrieved successfully",
        data: [],
      };
    }
    try {
      const { media } = this.tables;
      const rows = await this.db
        .select()
        .from(media)
        .where(inArray(media.id, [...mediaIds]));
      return {
        success: true,
        statusCode: 200,
        message: "Media retrieved successfully",
        data: rows.map((row: StoredMediaRow) => handedBack(row)),
      };
    } catch (error) {
      this.logger.error("[MediaService] Get media by ids error", { error });
      return {
        success: false,
        // The canonical table's status for the code, never one of its own.
        statusCode: NEXTLY_ERROR_STATUS.INTERNAL_ERROR,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve media",
        data: null,
      };
    }
  }

  /**
   * Upload media file with automatic processing and storage
   */
  async uploadMedia(
    input: UploadMediaInput,
    actor?: RequestActor
  ): Promise<MediaResponse> {
    // The image's derived files once stored, so an upload that fails after
    // storing them can remove them rather than leave them behind.
    let derived: StoredDerivatives | null = null;
    try {
      const {
        file,
        filename,
        mimeType,
        uploadedBy,
        folderId,
        altText,
        caption,
        tags,
        contentDisposition,
      } = input;

      /*
       * The BYTES, not the number the caller declared beside them.
       *
       * This method is exported, and a caller states `size` separately from
       * the buffer it hands over, so the two can disagree — by mistake or
       * deliberately. Checking the declared number let a caller pass a cap it
       * exceeded, and storing it wrote a row that misdescribes its own object,
       * which every later reader then has to distrust. Measuring here is what
       * makes the row true by construction rather than by callers being
       * careful.
       */
      const storedSize = file.length;
      const sizeValidation = validateFileSize(storedSize, this.maxUploadBytes);
      if (!sizeValidation.valid) {
        return {
          success: false,
          statusCode: 400,
          code: "VALIDATION_ERROR",
          message: sizeValidation.error || "Invalid file size",
          data: null,
        };
      }

      const isImage = isImageMimeType(mimeType);
      let width: number | null = null;
      let height: number | null = null;
      // Made here rather than at the insert, so a warning about a part of the
      // image that could not be made names the item it belongs to.
      const mediaId = crypto.randomUUID();

      if (isImage) {
        const validity = await this.imageProcessor.isValidImage(file);
        // Asked rather than re-derived here, so the rule lives in one place
        // and is testable without the whole upload harness.
        if (refusesUpload(validity)) {
          return {
            success: false,
            statusCode: 400,
            code: "VALIDATION_ERROR",
            message: "Invalid image file",
            data: null,
          };
        }

        const dimensions = await this.imageProcessor.getDimensions(file);
        if (dimensions) {
          width = dimensions.width;
          height = dimensions.height;
        }

        // The 480 px thumbnail, the two admin thumbnails and the main color,
        // from one decode, each stored beside the original. A part that
        // cannot be made or stored is left out with a warning naming the
        // item; the upload keeps its file either way.
        derived = await storeUploadDerivatives(
          {
            images: this.imageProcessor,
            storage: this.storage,
            logger: this.logger,
          },
          { buffer: file, filename },
          mediaId
        );
      }

      const uploadResult = await withRetry(
        () =>
          this.storage.upload(file, {
            filename,
            mimeType,
            collection: "media",
            // Forward when set; storage adapters that don't honor
            // per-object disposition silently no-op (storage-local) or
            // refuse the upload entirely (storage-vercel-blob).
            ...(contentDisposition && { contentDisposition }),
          }),
        {
          maxAttempts: 3,
          baseDelayMs: 1000,
          shouldRetry: isTransientError,
          onRetry: (err, attempt) => {
            this.logger.warn(`[MediaService] Upload retry ${attempt}`, {
              error: errorForLog(err),
            });
          },
        }
      );

      const now = new Date();

      const mediaRecord = {
        id: mediaId,
        filename: uploadResult.path,
        originalFilename: filename,
        mimeType,
        size: storedSize,
        // The fingerprint of the bytes stored, measured here beside their size
        // for the same reason: every upload path ends in this insert, the
        // server action included, so every record gets one. The bytes are the
        // ones handed to storage, after an SVG was sanitized.
        sha256: contentHashOf(file),
        width,
        height,
        duration: null,
        url: uploadResult.url,
        // The 480 px thumbnail, and the admin's own list and tile thumbnails
        // and the color a tile holds its space with. Recorded here; every read
        // strips the admin's, and only its gated mount hands them out.
        ...recordedDerivatives(derived),
        // The upload's own alt text: writing `null` here dropped what every
        // caller gave.
        altText: altText ?? null,
        // The upload's own caption and tags, as the alt text above.
        caption: caption ?? null,
        tags: tags ?? null,
        focalX: null,
        focalY: null,
        // No `sizes`: an upload stores the original and its thumbnail only.
        folderId: folderId ?? null,
        uploadedBy,
        uploadedAt: now,
        updatedAt: now,
      };

      // Persist the row and record the outbox event in one transaction so the
      // event is durable exactly when the insert commits, and never for a write
      // that later rolls back. The positional adapter transaction is required
      // because recordMutationEvent writes through the adapter's
      // TransactionContext, not the Drizzle fluent transaction.
      // The admin's fields by their column names: snake-casing their keys
      // would not split the number from the word (`thumbnail96_url`).
      const { thumbnail96Url, thumbnail320Url, mainColor, ...named } =
        mediaRecord;
      const insertRow = {
        ...(keysToSnakeCase(named) as Record<string, unknown>),
        thumbnail_96_url: thumbnail96Url,
        thumbnail_320_url: thumbnail320Url,
        main_color: mainColor,
      };

      let recorded = false;
      await this.adapter.transaction(async tx => {
        await tx.insert("media", insertRow, { returning: [] });

        // `data` is the just-created row in read shape; a fresh upload has no
        // prior state, so `previous` is null. Media has no field schema, so
        // `fields` is empty (nothing to strip). The uploader is the recorded
        // subject when no transport actor was threaded.
        recorded = await recordMutationEvent(tx, {
          type: "media.uploaded",
          resource: { kind: "media", id: mediaId },
          data: mediaRecord,
          previous: null,
          fields: [],
          actor: actorForWrite(actor, uploadedBy ? { id: uploadedBy } : null),
        });
      });

      // The row is visible to readers the moment the transaction commits, so
      // invalidate here rather than after the drain and retention pass below.
      // Inside an enclosing SQLite transaction, "commits" means its commit.
      await this.afterCommit(() => revalidateMedia([mediaId], this.logger));

      // The upload committed a media.uploaded outbox row; drain and prune it
      // (no-op when the unified media service wraps this one and drains itself).
      await this.afterWrite(recorded);

      return {
        success: true,
        statusCode: 201,
        message: "Media uploaded successfully",
        data: handedBack(mediaRecord),
      };
    } catch (error) {
      this.logger.error("[MediaService] Upload media error", { error: error });
      // No record will name them: the original was not stored, or its row
      // not written. Removed so a failed upload leaves no thumbnail behind.
      await this.removeDerivedFiles(derived);
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to upload media",
        data: null,
      };
    }
  }

  /**
   * Update media metadata: alt text, caption, tags, the focus point and the
   * folder. Writes the row only; no stored file changes.
   */
  async updateMedia(
    mediaId: string,
    changes: UpdateMediaInput,
    actor?: RequestActor
  ): Promise<MediaResponse> {
    try {
      const existing = await this.getMediaById(mediaId);
      if (!existing.success) {
        return existing;
      }

      const updateData: Record<string, unknown> = {
        updatedAt: new Date(),
      };
      if (changes.altText !== undefined) updateData.altText = changes.altText;
      if (changes.caption !== undefined) updateData.caption = changes.caption;
      if (changes.tags !== undefined) updateData.tags = changes.tags;
      if (changes.focalX !== undefined) updateData.focalX = changes.focalX;
      if (changes.focalY !== undefined) updateData.focalY = changes.focalY;
      // A folder move (including to root, `null`) rides the same update path so
      // the change is captured as a media.updated event.
      if (changes.folderId !== undefined)
        updateData.folderId = changes.folderId;

      // A moved focus point is saved and nothing else: no image is cut
      // around it, so no file is read or stored.
      //
      // Commit the row update and its outbox event in one transaction so the
      // event is durable exactly when the change commits. The row is locked and
      // RE-READ inside the transaction (not reused from the pre-transaction
      // read): the fresh read reflects the latest committed state, so a row
      // removed by a concurrent delete is detected reliably on every dialect
      // (a bare update-then-select-back can return a stale snapshot row on
      // MySQL's repeatable read), and a field another request committed after
      // our first read is not shipped stale. The transaction returns the
      // post-update document (or null when the row is already gone).
      let recorded = false;
      let folderGone = false;
      const updatedRow = await this.adapter.transaction<Media | null>(
        async tx => {
          folderGone = false;
          // A move into a folder locks the folder before the item, the one
          // order (`lockMediaFolders`): the write's foreign-key check locks
          // the folder too, and taken after the item it would deadlock with
          // a folder delete holding the folder and waiting for the item. A
          // folder gone meanwhile is not found.
          const destination = updateData.folderId;
          if (typeof destination === "string") {
            await lockMediaFolders(tx, [destination]);
            const [folder] = await tx.select("media_folders", {
              columns: ["id"],
              where: this.whereEq("id", destination),
            });
            if (!folder) {
              folderGone = true;
              return null;
            }
          }
          const stored = await this.lockedRow(tx, mediaId);
          // Lost an update race: the row was deleted after our first read, so
          // record nothing and let the not-found result below stand.
          if (!stored) {
            return null;
          }

          await tx.update("media", updateData, this.whereEq("id", mediaId));

          // The post-update document: the freshly-read committed row overlaid
          // with ONLY this write's columns (`updateData` holds each supplied
          // change and the fresh updatedAt, keyed in the same camelCase as the
          // read row). Reused as both the event `data` and the response body
          // so they never drift. Neither carries the row's stored `sizes`.
          const current = withoutStoredSizes(stored);
          const nextRow: Media = { ...current, ...updateData };

          // `previous` is the freshly-read pre-write row; `data` is the new
          // state. Media has no field schema, so `fields` is empty.
          recorded = await recordMutationEvent(tx, {
            type: "media.updated",
            resource: { kind: "media", id: mediaId },
            data: nextRow,
            previous: current,
            fields: [],
            actor: actorForWrite(actor, null),
          });

          return nextRow;
        }
      );

      if (!updatedRow) {
        // Mirror getMediaById's not-found shape so the domain layer maps this to
        // a 404 instead of treating the no-op write as a successful update.
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: folderGone ? "Folder not found" : "Media not found",
          data: null,
        };
      }

      // The row has changed, so a page cached with it is stale: invalidate once
      // the change is durable, which inside an enclosing SQLite transaction
      // means once that commits.
      await this.afterCommit(() => revalidateMedia([mediaId], this.logger));

      // The update committed a media.updated outbox row; drain and prune it
      // (no-op when the unified media service wraps this one and drains itself).
      await this.afterWrite(recorded);

      return {
        success: true,
        statusCode: 200,
        message: "Media updated successfully",
        data: handedBack(updatedRow),
      };
    } catch (error) {
      this.logger.error("[MediaService] Update media error", { error: error });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to update media",
        data: null,
      };
    }
  }

  /**
   * Delete media file (removes from storage and database)
   *
   * Refused inside a plugin's `ctx.db.transaction` on SQLite, which this
   * delete would join. Its row delete would be a savepoint of that
   * transaction, but the stored files go when the savepoint releases: the
   * plugin's later rollback would bring the row back pointing at files that
   * no longer exist. Core's own enclosing transactions (a collection hook
   * deleting media during an entry write) are not refused.
   */
  async deleteMedia(
    mediaId: string,
    actor?: RequestActor,
    /**
     * Work run in the delete's own transaction once the row is locked and
     * read, before it is removed: the end of an Undo window taking its mark.
     * `false` refuses the delete, changing nothing. A delete it allows leaves
     * the stored files to it ({@link removeFilesOfDeleted}), so a removal cut
     * short can be finished from what it recorded.
     */
    claim?: DeleteClaim
  ): Promise<DeleteMediaResponse> {
    // A precondition, ahead of every read and write, so a refused delete
    // touches neither the row nor storage.
    if (this.joinsPluginTransaction()) {
      return {
        success: false,
        statusCode: 409,
        code: "CONFLICT",
        message:
          "Media cannot be deleted inside a database transaction. Delete it after the transaction, not inside it.",
      };
    }
    try {
      const existing = await this.getMediaById(mediaId);
      if (!existing.success || !existing.data) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Media not found",
        };
      }

      // The image sizes an item stored before they were removed are in the
      // retired `sizes` column, which the Drizzle definition no longer names.
      // Read here, before the delete's transaction, while the database still
      // has the column, so the delete removes those files too. Nothing writes
      // sizes any more, so this read cannot go stale in a way that keeps a
      // file: a run of `nextly media remove-sizes` meanwhile only removes
      // files this delete would have removed.
      const retiredSizes = await storedSizesOf(this.db, this.dialect, [
        mediaId,
      ]);
      // The row as its files are removed from: with those sizes, which the
      // row as read no longer carries. One record for both ways the files go,
      // here after the commit or by a claimer from what it records.
      const withRetiredSizes = (row: StoredMediaRow): StoredMediaRow => ({
        ...row,
        sizes: retiredSizes.get(mediaId) ?? null,
      });

      // Remove the row and record the outbox event in one transaction FIRST,
      // before touching physical storage. The database is the source of truth,
      // so the row deletion and its durable event commit together; storage
      // cleanup runs afterward. If that cleanup fails it leaves an orphaned FILE
      // (benign, later reclaimable) rather than a surviving ROW pointing at an
      // already-deleted file (a real read bug). The row is locked and RE-READ
      // inside the transaction so a row already removed by a concurrent request
      // is detected reliably on every dialect, and the event's `data` carries
      // the latest committed state rather than the pre-transaction read. The
      // transaction returns the deleted row (or null when it was already gone).
      let recorded = false;
      let refused = false;
      const deletedRow = await this.adapter.transaction<StoredMediaRow | null>(
        async tx => {
          refused = false;
          const current = await this.lockedRow(tx, mediaId);
          // Lost a delete race: the row is already gone, so record nothing.
          // Only the request that actually removes the row emits media.deleted.
          if (!current) {
            return null;
          }
          // Asked under the row's lock, so it commits with the row's removal
          // or not at all. Handed the retired sizes too: the claimer records
          // the files left to remove from this row.
          if (claim && !(await claim(tx, withRetiredSizes(current)))) {
            refused = true;
            return null;
          }

          await tx.delete("media", this.whereEq("id", mediaId));
          // A delete that is not the end of an Undo window takes any mark
          // an earlier delete left on the item, with its row, so an Undo
          // still inside that window finds the item gone rather than
          // reporting it restored.
          if (!claim) {
            const { pendingDeleteKey } = await import(
              "../domains/media/pending-delete"
            );
            await tx.delete("nextly_meta", {
              and: [
                { column: "key", op: "=", value: pendingDeleteKey(mediaId) },
              ],
            });
          }

          // The removed row's final state ships as `data`, without its stored
          // `sizes`; there is no post-delete state, so `previous` is null
          // (mirroring create). Media has no field schema, so `fields` is
          // empty (nothing to strip).
          recorded = await recordMutationEvent(tx, {
            type: "media.deleted",
            resource: { kind: "media", id: mediaId },
            data: withoutStoredSizes(current),
            previous: null,
            fields: [],
            actor: actorForWrite(actor, null),
          });

          return current;
        }
      );

      // The row was gone before we could delete it: report not-found and skip
      // physical cleanup (the winning request owns the file) rather than
      // returning a false success for a no-op delete.
      if (refused) {
        return {
          success: false,
          statusCode: 409,
          code: "CONFLICT",
          message: "Media is no longer waiting to be deleted.",
        };
      }
      if (!deletedRow) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Media not found",
        };
      }
      const mediaData = withRetiredSizes(deletedRow);

      // Invalidated here, not after the cleanup below. The row is already gone,
      // so a cached page is already wrong; deferring past storage deletes and
      // their retry backoffs leaves it wrong for as long as that takes, and a
      // storage call that hangs until the request is killed would leave it
      // wrong permanently despite a committed delete. Inside an enclosing
      // SQLite transaction the delete is durable only once that commits.
      await this.afterCommit(() => revalidateMedia([mediaId], this.logger));

      // Best-effort physical cleanup AFTER the row + event have committed:
      // a storage failure must not fail a delete whose authoritative row
      // removal already succeeded. Read from the row as stored, so an item
      // that still has image sizes from before they were removed loses those
      // files too. Every stored file is removed on its own,
      // so one that fails leaves the others to go, and is named in the log
      // with its item, so the leftover can be found.
      //
      // Once the delete is durable: inside an enclosing SQLite transaction
      // this delete is a savepoint of it, and a rollback would bring the row
      // back pointing at files already gone.
      // A claimed delete's files are removed by its claimer, which recorded
      // them in the same transaction.
      if (!claim) {
        await this.afterCommit(async () => {
          await this.removeFilesOfDeleted(mediaId, mediaData);
        });
      }

      // The delete committed a media.deleted outbox row; drain and prune it
      // (no-op when the unified media service wraps this one and drains itself).
      await this.afterWrite(recorded);

      return {
        success: true,
        statusCode: 200,
        message: "Media deleted successfully",
      };
    } catch (error) {
      this.logger.error("[MediaService] Delete media error", {
        error: errorForLog(error),
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to delete media",
      };
    }
  }

  /**
   * Remove every file stored for a deleted item, `record` being its row as
   * it was: its own files, except those another item still refers to, asked
   * now that the delete has committed, and the files a Replace kept for it.
   * Removing a file already gone is no failure, so running this again
   * finishes what an interrupted run left. Answers whether it could finish:
   * `false` when what to keep, or what a Replace kept, could not be read,
   * and nothing unasked was removed, or when a file could not be removed.
   * Never throws: the delete has committed.
   */
  async removeFilesOfDeleted(
    mediaId: string,
    record: MediaFilesRecord
  ): Promise<boolean> {
    // The files the removal below takes, a size recorded by URL alone among
    // them where this storage serves it, so each is asked about first, with
    // every other item's record read against the same storage.
    const reading = storageReadingOf(this.storage);
    const kept = await filesKeptByOthers(
      this.storedFileSearch,
      filesToRemoveOf(record, reading),
      [mediaId],
      reading
    );
    const ownFilesGone = kept
      ? await removeStoredFiles(this.storage, record, mediaId, kept)
      : false;
    const keptFilesGone = await this.removeKeptFilesOf(mediaId);
    return ownFilesGone && keptFilesGone;
  }

  /**
   * The files a Replace kept for pages naming a deleted item's old address,
   * and the record of them. Here, in the delete every other one goes
   * through (one item, a bulk delete, the end of an Undo window), so none of
   * them leaves the kept files behind. Never fails the committed delete: a
   * file that cannot go is named in the log, as the item's own files are.
   * Answers whether the record could be read and acted on.
   */
  private async removeKeptFilesOf(mediaId: string): Promise<boolean> {
    try {
      // Loaded when an item is deleted, not with the service.
      const { removeKeptFiles } = await import(
        "../domains/media/usage/address-uses"
      );
      return await removeKeptFiles(this.adapter, this.storage, this.logger, [
        mediaId,
      ]);
    } catch (error) {
      this.logger.warn("[MediaService] Kept files not removed", {
        mediaId,
        error: errorForLog(error),
      });
      return false;
    }
  }

  /**
   * Upload multiple media files in parallel (with concurrency limit)
   *
   * Uploads files in batches of 5 concurrent uploads to avoid overwhelming
   * the server while still providing good performance.
   *
   * @param inputs - Array of files to upload
   * @returns Object with success status and individual results for each file
   *
   * @example
   * ```typescript
   * const result = await mediaService.uploadMediaBulk([
   *   { file: buffer1, filename: 'photo1.jpg', mimeType: 'image/jpeg', size: 1024, uploadedBy: userId },
   *   { file: buffer2, filename: 'photo2.jpg', mimeType: 'image/jpeg', size: 2048, uploadedBy: userId },
   * ]);
   *
   * console.log(`Uploaded ${result.results.filter(r => r.success).length} of ${result.results.length} files`);
   * result.results.forEach(r => {
   *   if (r.success) {
   *     console.log(`✓ ${r.filename}`);
   *   } else {
   *     console.log(`✗ ${r.filename}: ${r.error}`);
   *   }
   * });
   * ```
   */
  /**
   * Remove the derived files an upload stored, after it failed. Each is
   * tried on its own; one storage cannot remove is logged, never thrown, as
   * the upload's failure is already the answer.
   */
  private async removeDerivedFiles(
    derived: StoredDerivatives | null
  ): Promise<void> {
    for (const file of derived?.stored ?? []) {
      try {
        await this.storage.delete(file.path, "media");
      } catch (error) {
        this.logger.warn(
          "[MediaService] Could not remove a thumbnail of a failed upload",
          { path: file.path, error: errorForLog(error) }
        );
      }
    }
  }

  async uploadMediaBulk(
    inputs: UploadMediaInput[]
  ): Promise<BulkUploadOutcome> {
    // ONE shared-tag flush for the whole fan-out. Each file below reaches
    // `uploadMedia`, which invalidates against its own commit; without a scope
    // here N files re-invalidate the `nextly:media` tag they all share. The
    // rows' own tags still go at commit time — see `withMediaRevalidationBatch`.
    return withMediaRevalidationBatch(
      () => this.uploadMediaBulkFanOut(inputs),
      this.logger
    );
  }

  /**
   * The per-file fan-out, split out so the method above owns nothing but the
   * batch scope its invalidation needs.
   */
  private async uploadMediaBulkFanOut(
    inputs: UploadMediaInput[]
  ): Promise<BulkUploadOutcome> {
    const results: Array<{
      filename: string;
      success: boolean;
      data?: Media;
      error?: string;
      statusCode?: number;
    }> = [];

    const CHUNK_SIZE = 5;
    const chunks: UploadMediaInput[][] = [];

    for (let i = 0; i < inputs.length; i += CHUNK_SIZE) {
      chunks.push(inputs.slice(i, i + CHUNK_SIZE));
    }

    // Process each chunk sequentially, but files within chunk in parallel
    for (const chunk of chunks) {
      const promises = chunk.map(async input => {
        try {
          const result = await this.uploadMedia(input);
          return {
            filename: input.filename,
            success: result.success,
            data: result.data || undefined,
            error: result.success ? undefined : result.message,
            statusCode: result.statusCode,
          };
        } catch (error) {
          return {
            filename: input.filename,
            success: false,
            error: failedWith(error),
            statusCode: 500,
            code: "INTERNAL_ERROR",
          };
        }
      });

      const chunkResults = await Promise.all(promises);
      results.push(...chunkResults);
    }

    return outcomeOf(inputs.length, results);
  }

  /**
   * Delete multiple media files in parallel
   *
   * @param mediaIds - Array of media IDs to delete
   * @returns Object with success status and individual results
   */
  async deleteMediaBulk(mediaIds: string[]): Promise<BulkDeleteOutcome> {
    // ONE shared-tag flush for the whole fan-out — see `uploadMediaBulk`.
    return withMediaRevalidationBatch(
      () => this.deleteMediaBulkFanOut(mediaIds),
      this.logger
    );
  }

  /**
   * The per-id fan-out, split out so the method above owns nothing but the
   * batch scope its invalidation needs.
   */
  private async deleteMediaBulkFanOut(
    mediaIds: string[]
  ): Promise<BulkDeleteOutcome> {
    const results: Array<{
      mediaId: string;
      success: boolean;
      error?: string;
    }> = [];

    const CHUNK_SIZE = 10;
    const chunks: string[][] = [];

    for (let i = 0; i < mediaIds.length; i += CHUNK_SIZE) {
      chunks.push(mediaIds.slice(i, i + CHUNK_SIZE));
    }

    for (const chunk of chunks) {
      const promises = chunk.map(async mediaId => {
        try {
          const result = await this.deleteMedia(mediaId);
          return {
            mediaId,
            success: result.success,
            error: result.success ? undefined : result.message,
          };
        } catch (error) {
          return {
            mediaId,
            success: false,
            error: failedWith(error),
          };
        }
      });

      const chunkResults = await Promise.all(promises);
      results.push(...chunkResults);
    }

    return outcomeOf(mediaIds.length, results);
  }

  /**
   * Get storage type being used
   */
  getStorageType(): string {
    return this.storage.getStorageType();
  }
}
