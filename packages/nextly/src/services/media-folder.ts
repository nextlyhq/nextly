/**
 * Media Folder Service
 *
 * Handles CRUD operations for media folder organization with nested hierarchy support.
 *
 * Features:
 * - Create/read/update/delete folders
 * - Nested folder hierarchy (subfolders)
 * - Move media files between folders
 * - List folder contents (subfolders + media files)
 * - Breadcrumb navigation support
 *
 * @example
 * ```typescript
 * const folderService = new MediaFolderService(adapter, logger);
 *
 * // Create a folder
 * const result = await folderService.createFolder({
 *   name: 'Product Images',
 *   description: 'All product photos',
 *   createdBy: userId,
 * });
 *
 * // Create a subfolder
 * await folderService.createFolder({
 *   name: 'Electronics',
 *   parentId: productImagesId,
 *   createdBy: userId,
 * });
 *
 * // Move media to folder
 * await folderService.moveMediaToFolder(mediaId, folderId);
 * ```
 */

import crypto from "crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { caseFolded, foldCase } from "@nextlyhq/adapter-drizzle/text-match";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";

import { getMediaStorage } from "@nextly/storage";

import { withoutFingerprint } from "../domains/media/hash-backfill/without-fingerprint";
import {
  inFolderTreeTransaction,
  lockMediaFolders,
  lockMediaItems,
} from "../domains/media/lock-media-items";
import {
  filesToRemoveOf,
  errorForLog,
  filesKeptByOthers,
  removeStoredFiles,
  storageReadingOf,
  storedPathForLog,
  warnSizeNotHere,
  warnUnlocated,
  type StorageReading,
  type StoredFileRemover,
  type StoredFileSearch,
} from "../domains/media/remove-stored-files";
import {
  hasRetiredSizesColumn,
  retiredSizesOnTransaction,
} from "../domains/media/retired-image-sizes-store";
import {
  revalidateMedia,
  withMediaRevalidationBatch,
} from "../domains/media/revalidate-media";
import { StoredFileSearchReader } from "../domains/media/stored-file-search";
import {
  copiesToRemove,
  storedFilesOf,
  type MediaFilesRecord,
} from "../domains/media/stored-files";
import {
  NEXTLY_ERROR_STATUS,
  type ServiceErrorCode,
} from "../errors/error-codes";
import { consoleLogger } from "../shared/types";
import { mediaPageQuerySchema, type MediaPageQuery } from "../types/media";

import { BaseService } from "./base-service";
import type { Logger } from "./shared";

export interface MediaFolder {
  id: string;
  name: string;
  description: string | null;
  parentId: string | null;
  // `null` when no signed-in user made the folder, or once its creator is
  // deleted; the column's foreign key empties it rather than deleting the
  // folder.
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateFolderInput {
  name: string;
  description?: string;
  parentId?: string;
  // `null` for a folder made with no signed-in user: recorded with no
  // creator, never under a stand-in id no user row holds.
  createdBy: string | null;
}

export interface UpdateFolderInput {
  name?: string;
  description?: string;
  parentId?: string;
}

/** Which folders `findFolders` answers, wherever in the tree they are. */
export interface FolderSearch {
  /** The folders with these IDs. */
  ids?: readonly string[];
  /** The folder with this ID, and every folder of this name, in any case. */
  idOrName?: string;
}

export interface FolderContents {
  folder: MediaFolder;
  subfolders: MediaFolder[];
  /** One page of the folder's own items. */
  mediaFiles: Record<string, unknown>[];
  breadcrumbs: Array<{ id: string; name: string }>;
  /** Which page `mediaFiles` is, and how many items there are in all. */
  meta: FolderContentsPage;
}

/** Which page of a folder's items a response holds. */
export interface FolderContentsPage {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface FolderResponse {
  success: boolean;
  statusCode: number;
  code?: ServiceErrorCode;
  message: string;
  data?: MediaFolder | null;
}

export interface FolderListResponse {
  code?: ServiceErrorCode;
  success: boolean;
  statusCode: number;
  message: string;
  data?: MediaFolder[];
}

export interface FolderContentsResponse {
  code?: ServiceErrorCode;
  success: boolean;
  statusCode: number;
  message: string;
  data?: FolderContents;
}

/**
 * The shape `deleteFolder` reports.
 *
 * Named rather than written inline, because the wrapper that opens the
 * invalidation batch and the method it delegates to must agree on it exactly.
 */
interface DeleteFolderOutcome {
  success: boolean;
  statusCode: number;
  code?: ServiceErrorCode;
  message: string;
  deletedMedia?: number;
  deletedFolders?: number;
}

/** The columns a cascading delete needs from each media row. */
type StoredMediaRecord = MediaFilesRecord & { id: string };

/**
 * Removes the stored files of media rows a cascading folder delete removed,
 * once they are gone. Never throws.
 */
type RemoveStoredFiles = (
  records: StoredMediaRecord[],
  /** Files another item still refers to, which stay. */
  kept: ReadonlySet<string>
) => Promise<void>;

/**
 * How a cascading folder delete removes its items' files, and the one
 * reading of the storage they are removed from (`StorageReading`), which the
 * search for files another item keeps uses too: both ask "which files does
 * this record name" of the same storage.
 */
interface FolderRemoval {
  remove: RemoveStoredFiles;
  reading: StorageReading;
}

/**
 * Every file of each item, as a delete of that item removes them, one item
 * at a time: a chunk of a hundred items asked for all at once would send the
 * storage every file of every item together, and a refused or throttled
 * request leaves its file stored.
 */
function removeEveryStoredFile(storage: StoredFileRemover): RemoveStoredFiles {
  return async (records, kept) => {
    for (const record of records) {
      await removeStoredFiles(storage, record, record.id, kept);
    }
  };
}

/**
 * Storage a caller hands a cascading folder delete, as the cleanup argument
 * has taken it before: given every stored file of the items removed. Where it
 * says where it serves a file, as the media storage does, an image size
 * recorded by URL alone that it serves is among them (`storageReadingOf`).
 */
interface FolderStorageCleanup
  extends Pick<
    StoredFileRemover,
    "getPublicUrl" | "getStorageType" | "keepsCopies"
  > {
  bulkDelete(
    filePaths: string[],
    collection?: string
  ): Promise<{
    successful: string[];
    failed: Array<{ filePath: string; error: string }>;
  }>;
}

/** Which of two texts comes first: the same order on every dialect. */
function compared(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Whether `search` names `folder`. Asked of what a database found, since its collation can take
 * two names for one ("Menu" and "Menü"), which are two names here on every dialect.
 */
function isSought(folder: MediaFolder, { ids, idOrName }: FolderSearch) {
  if (ids?.includes(folder.id)) return true;
  if (idOrName === undefined) return false;
  return folder.id === idOrName || foldCase(folder.name) === foldCase(idOrName);
}

/** A refused folder update, in the service's answer shape. */
function folderRefusal(
  statusCode: number,
  code: ServiceErrorCode,
  message: string
): FolderResponse {
  return { success: false, statusCode, code, message, data: null };
}

/**
 * The answer to a folder delete while the folder holds an item deleted
 * inside its Undo window: the folder waits for it.
 */
function pendingDeletesRefusal(): DeleteFolderOutcome {
  return {
    success: false,
    statusCode: 409,
    code: "CONFLICT",
    message:
      "This folder holds items deleted moments ago that can still be brought back. Try again once their Undo has passed.",
  };
}

/**
 * The removal a cascading folder delete runs, from what its caller gave, with
 * the reading of the storage it removes from: the given storage's, or the
 * media storage's where none is given or a function removes the files.
 */
function removalFrom(
  cleanup: RemoveStoredFiles | FolderStorageCleanup | undefined
): FolderRemoval {
  if (cleanup === undefined) {
    const storage = getMediaStorage();
    return {
      remove: removeEveryStoredFile(storage),
      reading: storageReadingOf(storage),
    };
  }
  if (typeof cleanup === "function") {
    return {
      remove: removalBy(cleanup),
      reading: storageReadingOf(getMediaStorage()),
    };
  }
  const reading = storageReadingOf(cleanup);
  return { remove: removalThrough(cleanup, reading), reading };
}

/** A removal by the caller's own function, which names a failure. */
function removalBy(cleanup: RemoveStoredFiles): RemoveStoredFiles {
  // The rows are already gone: a failure is named, never thrown, so it
  // cannot stop the rest of the cascade.
  return async (records, kept) => {
    try {
      await cleanup(records, kept);
    } catch (error) {
      consoleLogger.warn(
        "[MediaFolderService] Could not remove the files of the deleted items",
        { error: errorForLog(error) }
      );
    }
  };
}

/**
 * A removal through storage the caller gave, handed every file of the
 * items, each read as `reading` reads it.
 */
function removalThrough(
  cleanup: FolderStorageCleanup,
  reading: StorageReading
): RemoveStoredFiles {
  return async (records, kept) => {
    const filePaths: string[] = [];
    for (const record of records) {
      const { paths, unlocated, notHere } = storedFilesOf(
        record,
        reading.locator
      );
      // Every file the item can have, then whichever another item refers to
      // taken out, a copy as much as the original: a copy another item names
      // as its own file stays.
      filePaths.push(
        ...[
          ...paths,
          ...copiesToRemove(record, reading.keepsCopies, kept),
        ].filter(filePath => !kept.has(filePath))
      );
      for (const url of unlocated) warnUnlocated(url, record.id);
      for (const url of notHere) warnSizeNotHere(url, record.id);
    }
    if (filePaths.length === 0) return;
    // The rows are already gone: a storage failure is named, never thrown.
    try {
      const { failed } = await cleanup.bulkDelete(filePaths, "media");
      for (const { filePath, error } of failed) {
        consoleLogger.warn(
          `[MediaFolderService] Could not remove ${storedPathForLog(filePath)}: ${errorForLog(new Error(error))}`
        );
      }
    } catch (error) {
      consoleLogger.warn(
        "[MediaFolderService] Could not remove the files of the deleted items",
        { error: errorForLog(error) }
      );
    }
  };
}

export class MediaFolderService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /** How this service reads the media rows that may share a file (filesKeptByOthers). */
  private get storedFileSearch(): StoredFileSearch {
    return new StoredFileSearchReader(this.adapter, this.logger).search;
  }

  private hasFolderSchema(): boolean {
    const mediaFolders = (this.tables as Record<string, unknown>).mediaFolders;
    const media = (this.tables as Record<string, unknown>).media;
    const mediaFolderId =
      media && typeof media === "object"
        ? (media as Record<string, unknown>).folderId
        : undefined;

    return Boolean(mediaFolders && mediaFolderId);
  }

  /**
   * Create a new folder
   */
  async createFolder(input: CreateFolderInput): Promise<FolderResponse> {
    try {
      const { mediaFolders } = this.tables;

      if (input.parentId) {
        const parent = await this.db
          .select()
          .from(mediaFolders)
          .where(eq(mediaFolders.id, input.parentId))
          .limit(1);

        if (!parent || parent.length === 0) {
          return {
            success: false,
            statusCode: 404,
            code: "NOT_FOUND",
            message: "Parent folder not found",
            data: null,
          };
        }
      }

      const existingQuery = input.parentId
        ? and(
            eq(mediaFolders.name, input.name),
            eq(mediaFolders.parentId, input.parentId)
          )
        : and(eq(mediaFolders.name, input.name), isNull(mediaFolders.parentId));

      const existing = await this.db
        .select()
        .from(mediaFolders)
        .where(existingQuery)
        .limit(1);

      if (existing && existing.length > 0) {
        return {
          success: false,
          statusCode: 409,
          // The service names its own meaning. 409 covers both a name clash and
          // a stale write, so a boundary inferring from the status alone has to
          // pick the safer reading -- which would tell someone whose folder
          // name is taken to refresh the page, advice that cannot rename
          // anything.
          code: "DUPLICATE",
          message: "A folder with this name already exists in this location",
          data: null,
        };
      }

      const folderId = crypto.randomUUID();
      const now = new Date();

      const folderData = {
        id: folderId,
        name: input.name,
        description: input.description || null,
        parentId: input.parentId || null,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      };

      await this.db.insert(mediaFolders).values(folderData);

      return {
        success: true,
        statusCode: 201,
        message: "Folder created successfully",
        data: folderData as unknown as MediaFolder,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Create folder error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to create folder",
        data: null,
      };
    }
  }

  /**
   * Get folder by ID
   */
  async getFolderById(folderId: string): Promise<FolderResponse> {
    try {
      const { mediaFolders } = this.tables;

      const [folder] = await this.db
        .select()
        .from(mediaFolders)
        .where(eq(mediaFolders.id, folderId))
        .limit(1);

      if (!folder) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Folder not found",
          data: null,
        };
      }

      return {
        success: true,
        statusCode: 200,
        message: "Folder retrieved successfully",
        data: folder,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Get folder error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve folder",
        data: null,
      };
    }
  }

  /**
   * List root folders (no parent)
   */
  async listRootFolders(createdBy?: string): Promise<FolderListResponse> {
    try {
      const { mediaFolders } = this.tables;

      if (!this.hasFolderSchema()) {
        return {
          success: true,
          statusCode: 200,
          message: "Root folders retrieved successfully",
          data: [],
        };
      }

      const conditions = [isNull(mediaFolders.parentId)];
      if (createdBy) {
        conditions.push(eq(mediaFolders.createdBy, createdBy));
      }

      const folders = await this.db
        .select()
        .from(mediaFolders)
        .where(and(...conditions))
        .orderBy(mediaFolders.name);

      return {
        success: true,
        statusCode: 200,
        message: "Root folders retrieved successfully",
        data: folders,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] List root folders error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve root folders",
        data: [],
      };
    }
  }

  /**
   * List subfolders of a folder
   */
  async listSubfolders(parentId: string): Promise<FolderListResponse> {
    try {
      const { mediaFolders } = this.tables;

      if (!this.hasFolderSchema()) {
        return {
          success: true,
          statusCode: 200,
          message: "Subfolders retrieved successfully",
          data: [],
        };
      }

      const folders = await this.db
        .select()
        .from(mediaFolders)
        .where(eq(mediaFolders.parentId, parentId))
        .orderBy(mediaFolders.name);

      return {
        success: true,
        statusCode: 200,
        message: "Subfolders retrieved successfully",
        data: folders,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] List subfolders error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve subfolders",
        data: [],
      };
    }
  }

  /** The conditions that together find what `search` names, each in a statement of its own. */
  private folderConditions({ ids = [], idOrName }: FolderSearch): SQL[] {
    const { mediaFolders } = this.tables;
    const conditions = this.idRuns([...new Set(ids)], 0).map(run =>
      inArray(mediaFolders.id, run)
    );
    if (idOrName === undefined) return conditions;
    const name = caseFolded(this.dialect, mediaFolders.name);
    const wanted = caseFolded(this.dialect, sql`${idOrName}`);
    return [
      ...conditions,
      sql`(${mediaFolders.id} = ${idOrName} or ${name} = ${wanted})`,
    ];
  }

  /**
   * The folders `search` names, wherever in the tree they are, by name: with both `ids` and
   * `idOrName`, those either one names. An ID no folder has is left out.
   */
  async findFolders(search: FolderSearch): Promise<FolderListResponse> {
    try {
      const found = new Map<string, MediaFolder>();
      if (this.hasFolderSchema()) {
        const { mediaFolders } = this.tables;
        for (const condition of this.folderConditions(search)) {
          const rows: MediaFolder[] = await this.db
            .select()
            .from(mediaFolders)
            .where(condition);
          for (const row of rows) found.set(row.id, row);
        }
      }
      return {
        success: true,
        statusCode: 200,
        message: "Folders retrieved successfully",
        data: [...found.values()]
          .filter(folder => isSought(folder, search))
          .sort((a, b) => compared(a.name, b.name) || compared(a.id, b.id)),
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Find folders error", {
        error: error,
      });
      return {
        success: false,
        // The canonical table's status for the code, never one of its own.
        statusCode: NEXTLY_ERROR_STATUS.INTERNAL_ERROR,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve folders",
        data: [],
      };
    }
  }

  /**
   * Get folder contents (subfolders + media files)
   */
  async getFolderContents(
    folderId: string | null,
    /** Which page of its items, and how they are narrowed and sorted. */
    query: Partial<MediaPageQuery> = {}
  ): Promise<FolderContentsResponse> {
    try {
      const { mediaFolders: _mediaFolders, media } = this.tables;
      const folderSchemaAvailable = this.hasFolderSchema();

      let folder: MediaFolder | null = null;
      if (folderId) {
        if (!folderSchemaAvailable) {
          return {
            success: false,
            statusCode: 404,
            code: "NOT_FOUND",
            message: "Folder not found",
          };
        }

        const folderResult = await this.getFolderById(folderId);
        if (!folderResult.success || !folderResult.data) {
          return {
            success: false,
            statusCode: 404,
            code: "NOT_FOUND",
            message: "Folder not found",
          };
        }
        folder = folderResult.data;
      }

      const subfoldersResult = folderId
        ? await this.listSubfolders(folderId)
        : await this.listRootFolders();

      const subfolders = subfoldersResult.data || [];

      // One page of the folder's items, narrowed, sorted and paged in the
      // database by the same condition the media list uses, with the count of
      // every item the narrowing matches.
      const { page, limit, search, type, sortBy, sortOrder } =
        mediaPageQuerySchema.parse(query);
      // Loaded when a folder is read, not with the service.
      const { mediaQueryCondition } = await import(
        "../domains/media/media-library-query"
      );
      const where = mediaQueryCondition(
        media,
        null,
        {
          ...(folderSchemaAvailable ? { folderId: folderId ?? null } : {}),
          search,
          type,
        },
        this.dialect
      );
      const [counted] = await this.db
        .select({ value: count() })
        .from(media)
        .where(where);
      const total = Number(counted?.value ?? 0);
      // The id after the sort column, so items uploaded in the same instant
      // keep one order and no item shows on two pages.
      const order = sortOrder === "asc" ? asc : desc;
      const mediaFiles = await this.db
        .select()
        .from(media)
        .where(where)
        .orderBy(order(media[sortBy]), order(media.id))
        .limit(limit)
        .offset((page - 1) * limit);

      const breadcrumbs = await this.getBreadcrumbs(folderId);

      return {
        success: true,
        statusCode: 200,
        message: "Folder contents retrieved successfully",
        data: {
          folder: folder || {
            id: "root",
            name: "Media Library",
            description: null,
            parentId: null,
            // The library's root is no folder anyone made, so it has no
            // creator, as a folder whose creator was deleted has none.
            createdBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          subfolders,
          // Without each file's fingerprint, as every media read hands it out.
          mediaFiles: mediaFiles.map(withoutFingerprint),
          breadcrumbs,
          meta: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit),
          },
        },
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Get folder contents error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to retrieve folder contents",
      };
    }
  }

  private async getBreadcrumbs(
    folderId: string | null
  ): Promise<Array<{ id: string; name: string }>> {
    if (!folderId) {
      return [{ id: "root", name: "Media Library" }];
    }

    const breadcrumbs: Array<{ id: string; name: string }> = [];
    let currentId: string | null = folderId;

    while (currentId) {
      const folderResult = await this.getFolderById(currentId);
      if (!folderResult.success || !folderResult.data) break;

      breadcrumbs.unshift({
        id: folderResult.data.id,
        name: folderResult.data.name,
      });

      currentId = folderResult.data.parentId;
    }

    breadcrumbs.unshift({ id: "root", name: "Media Library" });
    return breadcrumbs;
  }

  /**
   * Update folder
   */
  async updateFolder(
    folderId: string,
    updates: UpdateFolderInput
  ): Promise<FolderResponse> {
    try {
      const { mediaFolders } = this.tables;

      const existing = await this.getFolderById(folderId);
      if (!existing.success || !existing.data) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Folder not found",
          data: null,
        };
      }

      // Prevent moving folder into itself
      if (updates.parentId && updates.parentId === folderId) {
        return {
          success: false,
          statusCode: 400,
          code: "INVALID_INPUT",
          message: "Cannot move folder into itself",
          data: null,
        };
      }

      const updateData: Record<string, unknown> = {
        ...updates,
        updatedAt: new Date(),
      };

      if (updates.parentId !== undefined) {
        // A new parent changes the folder hierarchy: under the tree lock
        // (`inFolderTreeTransaction`), then the folder and its new parent in
        // the one order, and checked there, where no other hierarchy change
        // can move them meanwhile.
        const parentId = updates.parentId || null;
        updateData.parentId = parentId;
        const refusal = await inFolderTreeTransaction(
          this.adapter,
          async tx => {
            await lockMediaFolders(
              tx,
              parentId ? [folderId, parentId] : [folderId]
            );
            if (!(await this.parentOfOn(tx, folderId))) {
              return folderRefusal(404, "NOT_FOUND", "Folder not found");
            }
            if (parentId) {
              if (!(await this.parentOfOn(tx, parentId))) {
                return folderRefusal(
                  404,
                  "NOT_FOUND",
                  "Parent folder not found"
                );
              }
              if (await this.isUnderOn(tx, parentId, folderId)) {
                return folderRefusal(
                  400,
                  "INVALID_INPUT",
                  "Cannot move folder into its own subfolder"
                );
              }
            }
            await tx.update("media_folders", updateData, {
              and: [{ column: "id", op: "=", value: folderId }],
            });
            return null;
          }
        );
        if (refusal) return refusal;
      } else {
        await this.db
          .update(mediaFolders)
          .set(updateData)
          .where(eq(mediaFolders.id, folderId));
      }

      return {
        success: true,
        statusCode: 200,
        message: "Folder updated successfully",
        data: {
          ...existing.data,
          ...updates,
          updatedAt: updateData.updatedAt,
        } as unknown as MediaFolder,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Update folder error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to update folder",
        data: null,
      };
    }
  }

  /**
   * The folder's row as `tx` reads it, `{ parentId }`, or `null` when there
   * is no such folder.
   */
  private async parentOfOn(
    tx: TransactionContext,
    folderId: string
  ): Promise<{ parentId: string | null } | null> {
    const [row] = await tx.select<{ parentId?: unknown }>("media_folders", {
      columns: ["parentId"],
      where: { and: [{ column: "id", op: "=", value: folderId }] },
    });
    if (!row) return null;
    return {
      parentId: typeof row.parentId === "string" ? row.parentId : null,
    };
  }

  /** Whether `folderId` is `ancestorId` or a folder under it, as `tx` reads. */
  private async isUnderOn(
    tx: TransactionContext,
    folderId: string,
    ancestorId: string
  ): Promise<boolean> {
    const seen = new Set<string>();
    let current: string | null = folderId;
    // `seen` ends a walk over a loop a corrupt hierarchy could hold.
    while (current !== null && !seen.has(current)) {
      if (current === ancestorId) return true;
      seen.add(current);
      current = (await this.parentOfOn(tx, current))?.parentId ?? null;
    }
    return false;
  }

  private async collectAllSubfolderIds(folderId: string): Promise<string[]> {
    const allIds: string[] = [];
    const queue: string[] = [folderId];

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const subfoldersResult = await this.listSubfolders(currentId);
      if (subfoldersResult.data) {
        for (const sub of subfoldersResult.data) {
          allIds.push(sub.id);
          queue.push(sub.id);
        }
      }
    }

    return allIds;
  }

  /**
   * Delete folder (and optionally its contents)
   */
  /**
   * The reasons this folder may not be deleted, or null to proceed.
   *
   * A PRECONDITION, so it runs before any of the work below: refusing after
   * the media rows are gone would report failure on a delete that already
   * happened.
   */
  private async refuseUndeletableFolder(
    folderId: string,
    deleteContents: boolean
  ): Promise<DeleteFolderOutcome | null> {
    const existing = await this.getFolderById(folderId);
    if (!existing.success || !existing.data) {
      return {
        success: false,
        statusCode: 404,
        code: "NOT_FOUND",
        message: "Folder not found",
      };
    }

    // An item deleted moments ago is hidden from the folder's listing but is
    // still in it until its Undo window ends. Deleting the folder would move
    // it to the library root (the folder going) or delete it before its
    // deadline (the folder's contents going), so the folder waits for it,
    // with or without its contents.
    if (await this.holdsPendingDeletes(folderId)) {
      return pendingDeletesRefusal();
    }

    const contents = await this.getFolderContents(folderId);
    const hasContents =
      (contents.data?.subfolders.length ?? 0) > 0 ||
      (contents.data?.mediaFiles.length ?? 0) > 0;

    if (hasContents && !deleteContents) {
      return {
        success: false,
        statusCode: 400,
        code: "INVALID_INPUT",
        message:
          "Folder is not empty. Set deleteContents=true to delete all contents.",
      };
    }

    return null;
  }

  /**
   * `ids` in runs one statement may bind alongside `reserved` values of its
   * own, by the adapter's `maxParamsPerQuery`: SQLite's limit is the lowest,
   * so a large subtree takes a few statements there and one elsewhere.
   */
  private idRuns(ids: readonly string[], reserved: number): string[][] {
    const limit = this.adapter.getCapabilities().maxParamsPerQuery;
    const size = Number.isFinite(limit)
      ? Math.max(1, Math.floor(limit) - reserved)
      : 1;
    const runs: string[][] = [];
    for (let start = 0; start < ids.length; start += size) {
      runs.push(ids.slice(start, start + size));
    }
    return runs;
  }

  /**
   * Whether the folder, or any folder under it, holds an item deleted inside
   * its Undo window: the folders asked together, in runs one statement may
   * bind, on the items' folder index, for the first such item.
   */
  private async holdsPendingDeletes(folderId: string): Promise<boolean> {
    const { media } = this.tables;
    // Loaded when a folder is deleted, not with the service.
    const { pendingDelete } = await import(
      "../domains/media/media-library-query"
    );
    const folderIds = [
      folderId,
      ...(await this.collectAllSubfolderIds(folderId)),
    ];
    // The mark's key pattern is the one value the condition binds itself.
    for (const run of this.idRuns(folderIds, 1)) {
      const [found] = await this.db
        .select({ id: media.id })
        .from(media)
        .where(and(inArray(media.folderId, run), pendingDelete(media)))
        .limit(1);
      if (found) return true;
    }
    return false;
  }

  /** The folder and every folder under it, each locked on `tx`. */
  private async subtreeOn(
    tx: TransactionContext,
    folderId: string
  ): Promise<string[]> {
    // Each level locked, in the one order (`lockMediaFolders`), before the
    // level under it is read. The tree lock this runs under keeps every other
    // hierarchy change out, and a folder created under a locked one, or a
    // file uploaded or moved into it, waits for its lock and then finds it
    // gone: what is read here is all the delete removes. Read committed
    // (`inFolderTreeTransaction`), so each read is the latest on MySQL too.
    await lockMediaFolders(tx, [folderId]);
    const all = [folderId];
    let level = [folderId];
    while (level.length > 0) {
      const next = await this.childFoldersOn(tx, level);
      await lockMediaFolders(tx, next);
      all.push(...next);
      level = next;
    }
    return all;
  }

  /** The folders directly under `parents`, as `tx` reads them. */
  private async childFoldersOn(
    tx: TransactionContext,
    parents: readonly string[]
  ): Promise<string[]> {
    const children: string[] = [];
    for (const run of this.idRuns(parents, 0)) {
      const rows = await tx.select<{ id: string }>("media_folders", {
        columns: ["id"],
        where: { and: [{ column: "parentId", op: "IN", value: run }] },
      });
      children.push(...rows.map(row => String(row.id)));
    }
    return children;
  }

  /** The ids of the media the folders hold, as `tx` reads them. */
  private async heldMediaOn(
    tx: TransactionContext,
    folderIds: readonly string[]
  ): Promise<string[]> {
    const held: string[] = [];
    for (const run of this.idRuns(folderIds, 0)) {
      const rows = await tx.select<{ id: string }>("media", {
        columns: ["id"],
        where: { and: [{ column: "folderId", op: "IN", value: run }] },
      });
      held.push(...rows.map(row => String(row.id)));
    }
    return [...new Set(held)];
  }

  async deleteFolder(
    folderId: string,
    deleteContents: boolean = false,
    /**
     * How the deleted items' stored files are removed: every one of them
     * through the media storage by default. Storage with `bulkDelete` is
     * given their paths.
     */
    cleanup?: RemoveStoredFiles | FolderStorageCleanup
  ): Promise<DeleteFolderOutcome> {
    const files = removalFrom(cleanup);
    try {
      const refusal = await this.refuseUndeletableFolder(
        folderId,
        deleteContents
      );
      if (refusal) return refusal;

      // One transaction, all or nothing, holding the folder tree's lock
      // (`inFolderTreeTransaction`). The folder and every folder under it
      // are locked next (`subtreeOn`), so nothing arrives in them while it
      // runs; then every media row they hold is read, as committed now, and
      // locked, in the order a delete that can be undone locks its items in
      // (`lockMediaItems`), and then their marks are read. An item marked since the check above
      // refuses the whole delete before anything changes: deleting it would
      // cut its Undo short, and moving it would bring it back outside its
      // folder. A mark asked for later waits for these locks and finds its
      // item gone or moved.
      // Whether the media table still has the retired `sizes` column, which
      // the Drizzle definition no longer names, asked of the catalogue
      // before the transaction. The sizes themselves are read inside it, for
      // the rows as they are under their locks
      // (`retiredSizesOnTransaction`): an item moved into the folder after
      // this ask is deleted with its size files.
      const sizesColumn =
        deleteContents && (await hasRetiredSizesColumn(this.db, this.dialect));
      const removal = await inFolderTreeTransaction(this.adapter, async tx => {
        const folders = await this.subtreeOn(tx, folderId);
        const held = await this.heldMediaOn(tx, folders);
        await lockMediaItems(tx, held);
        if (await this.anyMarked(tx, held)) return null;
        // The rows as they are under their locks, so the files removed are
        // the ones they hold at their removal: a crop committed since the
        // folder was checked is seen, and one reaching its commit while the
        // rows are held finds them gone and removes its own new sizes.
        // Read with a lock, the latest committed on every dialect, and kept
        // only while still in one of the folders: an item moved out before
        // its lock was taken stays.
        const removed: StoredMediaRecord[] = [];
        if (deleteContents) {
          const inSubtree = new Set(folders);
          for (const run of this.idRuns(held, 0)) {
            const rows = (
              await tx.select<StoredMediaRecord & { folderId?: unknown }>(
                "media",
                {
                  where: { and: [{ column: "id", op: "IN", value: run }] },
                  forUpdate: true,
                }
              )
            ).filter(row => inSubtree.has(String(row.folderId)));
            if (rows.length === 0) continue;
            const ids = rows.map(row => row.id);
            // Read before the rows go, on this transaction, so a drop of the
            // column since it was asked about cannot end it.
            const retiredSizes = sizesColumn
              ? await retiredSizesOnTransaction(tx, ids)
              : new Map<string, unknown>();
            await tx.delete("media", {
              and: [{ column: "id", op: "IN", value: ids }],
            });
            removed.push(
              ...rows.map(row => ({
                ...row,
                sizes: retiredSizes.get(row.id) ?? null,
              }))
            );
          }
        }
        await tx.delete("media_folders", {
          and: [{ column: "id", op: "=", value: folderId }],
        });
        // Without its contents, `media.folder_id` is ON DELETE SET NULL:
        // what the folders held has moved to the library root.
        const going = new Set(removed.map(record => record.id));
        return {
          removed,
          moved: held.filter(id => !going.has(id)),
          subfolders: folders.length - 1,
        };
      });
      if (removal === null) return pendingDeletesRefusal();

      // ONE shared-tag flush for the removed items, however many runs their
      // files are removed in.
      if (removal.removed.length > 0) {
        await withMediaRevalidationBatch(() =>
          this.removeFilesOfRemoved(removal.removed, files)
        );
      }
      // After the statement, so this only names rows the delete really changed,
      // and inside an enclosing SQLite transaction after that commits.
      if (removal.moved.length > 0) {
        await this.afterCommit(() => revalidateMedia(removal.moved));
      }

      const deletedMediaCount = removal.removed.length;
      const deletedFoldersCount = deleteContents ? removal.subfolders : 0;
      return {
        success: true,
        statusCode: 200,
        message: "Folder deleted successfully",
        deletedMedia: deletedMediaCount,
        deletedFolders: deletedFoldersCount,
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Delete folder error", {
        error: errorForLog(error),
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to delete folder",
      };
    }
  }

  /**
   * Bust the removed items' cache tags and remove their stored files, in
   * runs of a hundred, once their rows are gone: inside an enclosing SQLite
   * transaction only once that commits, since a rollback brings the rows
   * back and they must still have their files. The files another item still
   * refers to are asked for then (`filesKeptByOthers`), and stay.
   */
  private async removeFilesOfRemoved(
    removed: readonly StoredMediaRecord[],
    files: FolderRemoval
  ): Promise<void> {
    const runSize = 100;
    for (let start = 0; start < removed.length; start += runSize) {
      const run = removed.slice(start, start + runSize);
      const ids = run.map(record => record.id);
      await this.afterCommit(() => revalidateMedia(ids));
      await this.afterCommit(async () => {
        // Every file the removal can take, a size recorded by URL alone
        // among them where its storage serves it, so each is asked about,
        // with every other item's record read against that same storage.
        const { reading } = files;
        const kept = await filesKeptByOthers(
          this.storedFileSearch,
          run.flatMap(record => filesToRemoveOf(record, reading)),
          ids,
          reading
        );
        if (kept) await files.remove(run, kept);
        await this.removeKeptFilesOf(ids);
      });
    }
  }

  /**
   * Whether any of `ids` is marked for a delete inside its Undo window, as
   * the latest committed marks say: read with a lock, so on MySQL it is not
   * answered from a snapshot taken before the rows' locks were waited for.
   */
  private async anyMarked(
    tx: TransactionContext,
    ids: readonly string[]
  ): Promise<boolean> {
    if (ids.length === 0) return false;
    // Loaded when a folder is deleted, not with the service.
    const { pendingDeleteKey } = await import(
      "../domains/media/pending-delete"
    );
    for (const run of this.idRuns(ids, 0)) {
      const [found] = await tx.select("nextly_meta", {
        columns: ["key"],
        where: {
          and: [{ column: "key", op: "IN", value: run.map(pendingDeleteKey) }],
        },
        forUpdate: true,
        limit: 1,
      });
      if (found) return true;
    }
    return false;
  }

  /**
   * The files a Replace kept for the removed items' uses by address, and the
   * record of them: the step a delete of each item runs (`removeKeptFiles`),
   * so a folder's items leave nothing of theirs behind. Never fails the
   * cascade, whose rows are already gone.
   */
  private async removeKeptFilesOf(mediaIds: string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    try {
      // Loaded when a folder's items are deleted, not with the service.
      const { removeKeptFiles } = await import(
        "../domains/media/usage/address-uses"
      );
      await removeKeptFiles(
        this.adapter,
        getMediaStorage(),
        this.logger,
        mediaIds
      );
    } catch (error) {
      this.logger.warn("[MediaFolderService] Kept files not removed", {
        error: errorForLog(error),
      });
    }
  }

  /**
   * Move media file to folder
   */
  async moveMediaToFolder(
    mediaId: string,
    folderId: string | null
  ): Promise<{
    success: boolean;
    statusCode: number;
    code?: ServiceErrorCode;
    message: string;
  }> {
    try {
      // The destination folder, then the item, in the one order
      // (`lockMediaFolders`), so a folder delete holding the folder and
      // waiting for the item takes turns with this move rather than
      // deadlocking with it. A folder gone meanwhile is not found.
      const moved = await this.adapter.transaction(async tx => {
        if (folderId) {
          await lockMediaFolders(tx, [folderId]);
          const [folder] = await tx.select("media_folders", {
            columns: ["id"],
            where: { and: [{ column: "id", op: "=", value: folderId }] },
          });
          if (!folder) return false;
        }
        await lockMediaItems(tx, [mediaId]);
        await tx.update(
          "media",
          { folderId, updatedAt: new Date() },
          { and: [{ column: "id", op: "=", value: mediaId }] }
        );
        return true;
      });
      if (!moved) {
        return {
          success: false,
          statusCode: 404,
          code: "NOT_FOUND",
          message: "Folder not found",
        };
      }

      // A direct media-row write that never reaches the media service, so it
      // carries its own invalidation for the same reason the cascade above does.
      await this.afterCommit(() => revalidateMedia([mediaId]));

      return {
        success: true,
        statusCode: 200,
        message: folderId
          ? "Media moved to folder successfully"
          : "Media moved to root successfully",
      };
    } catch (error) {
      this.logger.error("[MediaFolderService] Move media error", {
        error: error,
      });
      return {
        success: false,
        statusCode: 500,
        code: "INTERNAL_ERROR",
        message: "Failed to move media",
      };
    }
  }
}
