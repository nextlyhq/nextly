/**
 * Direct API Media Namespace
 *
 * Factory for the `nextly.media.*` sub-namespace (including the nested
 * `media.folders` sub-object). Wraps the `MediaService` with pagination and
 * error-conversion behavior.
 *
 * A write made by an instance, or a call, that asks to be checked
 * (`overrideAccess: false`) is judged as REST's media routes judge the same
 * caller, before any work: `create-media` to upload or make a folder,
 * `update-media` to edit, `delete-media` to delete, and a checked write that
 * names nobody is refused as unauthenticated. A checked read that names nobody
 * is a visitor's, judged by the Public role's `read-media`. A trusted call is
 * unchanged.
 *
 * @packageDocumentation
 */

import { runWithCallerScope } from "../../auth/caller-scope";
import { SYSTEM_WRITE_POLICY } from "../../domains/auth/system-write-policy";
import type { MediaCopy } from "../../domains/media/copies/media-copies";
import { NextlyError } from "../../errors/nextly-error";
import type {
  MediaFile,
  MediaFolder,
} from "../../services/media/media-service";
import { z } from "../../zod";
import type {
  BulkDeleteMediaArgs,
  BulkOperationResult,
  CreateFolderArgs,
  DeleteMediaArgs,
  FindMediaArgs,
  FindMediaByIDArgs,
  FindMediaByIDsArgs,
  ListFoldersArgs,
  ListResult,
  MediaCopyArgs,
  MediaCopiesArgs,
  MutationResult,
  UpdateMediaArgs,
  UploadMediaArgs,
} from "../types/index";
import { MEDIA_IDS_PER_READ } from "../types/media";

import type { NextlyContext } from "./context";
import {
  callAccess,
  checkMediaRead,
  checkWrite,
  createRequestContext,
  directApiActor,
  isNotFoundError,
  mergeConfig,
  toListResult,
} from "./helpers";

/**
 * What `media.findByIDs` takes as `ids`: a list of strings, at most a read's
 * worth. Every element is checked, so a hole in a sparse array is refused
 * rather than reaching the query as `undefined`.
 */
const MEDIA_IDS = z.array(z.string()).max(MEDIA_IDS_PER_READ);

/**
 * What `media.copyOf` takes: an id, or else an address, and a width. Its type
 * names one or the other; given both, the id is read.
 */
const MEDIA_COPY_ARGS = z.union([
  z.object({ id: z.string().min(1), width: z.number().positive().finite() }),
  z.object({ url: z.string(), width: z.number().positive().finite() }),
]);

/** What `media.copiesOf` takes: an id, or else an address, and the widest copy. */
const MEDIA_COPIES_ARGS = z.union([
  z.object({ id: z.string().min(1), upTo: z.number().positive().finite() }),
  z.object({ url: z.string(), upTo: z.number().positive().finite() }),
]);

/**
 * Media MIME type enum accepted by `MediaService.listMedia()`.
 */
type MediaMimeType = "image" | "video" | "audio" | "document" | "other";

/**
 * A delete's arguments as core's own `nextly media delete` passes them: the
 * published `DeleteMediaArgs`, and whether its files are kept on record.
 *
 * Not published. Neither this type nor its field is exported from the package.
 *
 * @internal
 */
export interface InternalDeleteMediaArgs extends DeleteMediaArgs {
  /**
   * Records the item's stored files with the delete, so one storage can't
   * remove now is tried again by a background job until it is gone.
   *
   * @internal
   */
  durable?: boolean;
}

/**
 * Nested `media.folders` namespace.
 */
export interface MediaFoldersNamespace {
  list(args?: ListFoldersArgs): Promise<MediaFolder[]>;
  create(args: CreateFolderArgs): Promise<MediaFolder>;
}

/**
 * Media namespace API, bound to a Nextly context.
 *
 * Uploads keep returning the bare `MediaFile` because they're a non-CRUD
 * action and the wire API does not wrap successful uploads in
 * `respondMutation` either.
 */
export interface MediaNamespace {
  upload(args: UploadMediaArgs): Promise<MediaFile>;
  find(args?: FindMediaArgs): Promise<ListResult<MediaFile>>;
  findByID(args: FindMediaByIDArgs): Promise<MediaFile | null>;
  /**
   * Several media files by id, in one read, judged exactly as `findByID`
   * judges one: the files found, each once, in the order their ids were first
   * asked for; an id with no file has none.
   *
   * @experimental
   */
  findByIDs(args: FindMediaByIDsArgs): Promise<MediaFile[]>;
  /**
   * A resized copy of an image at the allowed width nearest `width`, by the
   * address it is served at, or `null` when no copy can be had and the image
   * is to be used as it is. Checked as `findByID` is, since a copy shows
   * exactly what its original does.
   *
   * @experimental
   */
  copyOf(args: MediaCopyArgs): Promise<MediaCopy | null>;
  /**
   * Every resized copy of an image up to `upTo` wide, narrowest first, by the
   * addresses they are served at, or `[]` where no copy can be had. The item
   * is read and checked once, as `findByID` checks it, and nothing is resized:
   * each copy is made the first time its address is fetched.
   *
   * @experimental
   */
  copiesOf(args: MediaCopiesArgs): Promise<MediaCopy[]>;
  update(args: UpdateMediaArgs): Promise<MutationResult<MediaFile>>;
  delete(args: DeleteMediaArgs): Promise<MutationResult<{ id: string }>>;
  bulkDelete(args: BulkDeleteMediaArgs): Promise<BulkOperationResult>;
  folders: MediaFoldersNamespace;
}

/**
 * Build the `media` namespace for a `Nextly` instance.
 */
export function createMediaNamespace(ctx: NextlyContext): MediaNamespace {
  // A write is made as the caller the instance and the call name together, so
  // a folder records its creator and a file its uploader whichever of the two
  // named them. The raw call alone dropped an instance-level user.
  const writeContext = (args: Parameters<typeof createRequestContext>[0]) =>
    createRequestContext(mergeConfig(ctx.defaultConfig, args));
  // And recorded as the actor the instance and the call name, so a write made
  // with an API key is recorded as the key, as REST records it, rather than
  // as the key's owner the context names.
  const writeActor = (args: Parameters<typeof createRequestContext>[0]) =>
    directApiActor(ctx.defaultConfig, args);
  // The check and the work run under the key scope the call is checked with,
  // so what the write sets going (an event handler's own service calls) is
  // held to that key, not to a broader one the request around it carries.
  const asChecked = async <T>(
    args: Parameters<typeof createRequestContext>[0],
    work: () => Promise<T>
  ): Promise<T> => {
    const { authenticatedScope, user } = callAccess(ctx.defaultConfig, args);
    return runWithCallerScope(authenticatedScope, work, user?.id);
  };

  const folders: MediaFoldersNamespace = {
    async list(args: ListFoldersArgs = {}): Promise<MediaFolder[]> {
      // A read is held to the key scope it is checked with, as a write is.
      return asChecked(args, async () => {
        await checkMediaRead(ctx.defaultConfig, args);
        const { ids, idOrName } = args;
        if (ids !== undefined || idOrName !== undefined) {
          if (args.parent) {
            throw NextlyError.invalidInput({
              message:
                "media.folders.list() takes `parent`, or `ids` and `idOrName`, not both.",
            });
          }
          return await ctx.mediaService.findFolders(
            { ids, idOrName },
            createRequestContext(args)
          );
        }
        if (args.parent) {
          return await ctx.mediaService.listSubfolders(
            args.parent,
            createRequestContext(args)
          );
        }
        return await ctx.mediaService.listRootFolders(
          createRequestContext(args)
        );
      });
    },

    async create(args: CreateFolderArgs): Promise<MediaFolder> {
      return asChecked(args, async () => {
        await checkWrite(
          ctx.defaultConfig,
          args,
          SYSTEM_WRITE_POLICY.media.createFolder
        );
        if (!args.name) {
          throw new NextlyError({
            code: "INVALID_INPUT",
            publicMessage: "'name' is required for media.folders.create()",
            statusCode: 400,
          });
        }

        return await ctx.mediaService.createFolder(
          {
            name: args.name,
            description: args.description,
            color: args.color,
            icon: args.icon,
            parentId: args.parent ?? null,
          },
          writeContext(args)
        );
      });
    },
  };

  return {
    async upload(args: UploadMediaArgs): Promise<MediaFile> {
      return asChecked(args, async () => {
        await checkWrite(
          ctx.defaultConfig,
          args,
          SYSTEM_WRITE_POLICY.media.upload
        );
        return await ctx.mediaService.upload(
          {
            buffer: args.file.data,
            filename: args.file.name,
            mimeType: args.file.mimetype,
            size: args.file.size,
            altText: args.altText,
            // Stored in the same insert, under the upload's own permission.
            caption: args.caption,
            tags: args.tags,
            folderId: args.folder ?? null,
          },
          writeContext(args),
          writeActor(args)
        );
      });
    },

    async find(args: FindMediaArgs = {}): Promise<ListResult<MediaFile>> {
      return asChecked(args, async () => {
        await checkMediaRead(ctx.defaultConfig, args);
        const limit = args.limit ?? 24;
        const page = args.page ?? 1;

        const result = await ctx.mediaService.listMedia(
          {
            page,
            limit,
            search: args.search,
            type: args.mimeType as MediaMimeType | undefined,
            folderId: args.folder,
            sortBy: args.sortBy,
            sortOrder: args.sortOrder,
          },
          createRequestContext(args)
        );

        return toListResult(result, limit, page);
      });
    },

    async findByID(args: FindMediaByIDArgs): Promise<MediaFile | null> {
      return asChecked(args, async () => {
        // Refused before the lookup, so `disableErrors` answers a refusal as
        // a refusal, never as a missing file.
        await checkMediaRead(ctx.defaultConfig, args);
        const config = mergeConfig(ctx.defaultConfig, args);

        try {
          return await ctx.mediaService.findById(
            args.id,
            createRequestContext(args)
          );
        } catch (error) {
          if (config.disableErrors && isNotFoundError(error)) {
            return null;
          }
          throw error;
        }
      });
    },

    async copyOf(args: MediaCopyArgs): Promise<MediaCopy | null> {
      return asChecked(args, async () => {
        // Refused before anything is read, as `findByID` refuses.
        await checkMediaRead(ctx.defaultConfig, args);
        const parsed = MEDIA_COPY_ARGS.safeParse(args);
        if (!parsed.success) {
          throw NextlyError.invalidInput({
            message:
              "media.copyOf() takes an 'id' or a 'url', and a 'width' in pixels above zero",
          });
        }
        const { width, ...source } = parsed.data;
        return await ctx.mediaService.copyOf(
          "id" in source ? { id: source.id } : { url: source.url },
          width,
          createRequestContext(args)
        );
      });
    },

    async copiesOf(args: MediaCopiesArgs): Promise<MediaCopy[]> {
      return asChecked(args, async () => {
        // Refused before anything is read, as `copyOf` refuses.
        await checkMediaRead(ctx.defaultConfig, args);
        const parsed = MEDIA_COPIES_ARGS.safeParse(args);
        if (!parsed.success) {
          throw NextlyError.invalidInput({
            message:
              "media.copiesOf() takes an 'id' or a 'url', and an 'upTo' width in pixels above zero",
          });
        }
        const { upTo, ...source } = parsed.data;
        return await ctx.mediaService.copiesOf(
          "id" in source ? { id: source.id } : { url: source.url },
          upTo,
          createRequestContext(args)
        );
      });
    },

    async findByIDs(args: FindMediaByIDsArgs): Promise<MediaFile[]> {
      return asChecked(args, async () => {
        // Refused before the lookup, as `findByID` refuses one: the same
        // check, so a caller who may not read one file reads none of many.
        await checkMediaRead(ctx.defaultConfig, args);
        // Parsed at the boundary, every element visited (a sparse array's
        // holes too), and refused before any lookup.
        const parsed = MEDIA_IDS.safeParse(args.ids);
        if (!parsed.success) {
          throw NextlyError.invalidInput({
            message: `'ids' must be a list of at most ${String(MEDIA_IDS_PER_READ)} media ids for media.findByIDs()`,
          });
        }
        return await ctx.mediaService.findByIds(
          parsed.data,
          createRequestContext(args)
        );
      });
    },

    async update(args: UpdateMediaArgs): Promise<MutationResult<MediaFile>> {
      return asChecked(args, async () => {
        await checkWrite(
          ctx.defaultConfig,
          args,
          SYSTEM_WRITE_POLICY.media.update
        );
        if (!args.id) {
          throw new NextlyError({
            code: "INVALID_INPUT",
            publicMessage: "'id' is required for media.update()",
            statusCode: 400,
          });
        }

        const item = await ctx.mediaService.update(
          args.id,
          {
            filename: args.data.filename,
            altText: args.data.altText,
            caption: args.data.caption,
            tags: args.data.tags,
            folderId: args.data.folderId,
            // The same focus point the REST update takes, so server code can
            // set it as an editor does in the admin.
            focalX: args.data.focalX,
            focalY: args.data.focalY,
          },
          writeContext(args),
          writeActor(args)
        );
        return {
          message: "Media updated.",
          item,
        };
      });
    },

    async delete(
      args: InternalDeleteMediaArgs
    ): Promise<MutationResult<{ id: string }>> {
      return asChecked(args, async () => {
        await checkWrite(
          ctx.defaultConfig,
          args,
          SYSTEM_WRITE_POLICY.media.delete
        );
        if (!args.id) {
          throw new NextlyError({
            code: "INVALID_INPUT",
            publicMessage: "'id' is required for media.delete()",
            statusCode: 400,
          });
        }

        // The same delete either way, checked above; `durable` also keeps the
        // files left to remove on record, in the delete's own transaction.
        if (args.durable === true) {
          await ctx.mediaService.deleteDurably(
            args.id,
            writeContext(args),
            writeActor(args)
          );
        } else {
          await ctx.mediaService.delete(
            args.id,
            writeContext(args),
            writeActor(args)
          );
        }
        return {
          message: "Media deleted.",
          item: { id: args.id },
        };
      });
    },

    async bulkDelete(args: BulkDeleteMediaArgs): Promise<BulkOperationResult> {
      return asChecked(args, async () => {
        await checkWrite(
          ctx.defaultConfig,
          args,
          SYSTEM_WRITE_POLICY.media.bulkDelete
        );
        if (!args.ids || args.ids.length === 0) {
          return {
            successes: [],
            failures: [],
            total: 0,
            successCount: 0,
            failedCount: 0,
          };
        }

        // Phase 4.5: mediaService.bulkDelete now returns the canonical
        // BulkOperationResult shape (successes + failures) directly. No
        // translation needed at the direct-api boundary anymore.
        return ctx.mediaService.bulkDelete(
          args.ids,
          writeContext(args),
          writeActor(args)
        );
      });
    },

    folders,
  };
}
