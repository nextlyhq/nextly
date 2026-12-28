"use client";

/**
 * Media Query Hooks
 *
 * TanStack Query hooks for media library operations (fetch, upload, update, delete).
 * Follows the established pattern from useUsers.ts with proper cache invalidation
 * and optimistic updates.
 *
 * ## Query Keys
 *
 * - `["media"]` - All media list (base key for invalidation)
 * - `["media", params]` - Paginated/filtered/sorted media list
 * - `["media", mediaId]` - Single media detail
 *
 * @example
 * ```ts
 * queryClient.invalidateQueries({ queryKey: ["media"] }); // Invalidates all media queries
 * queryClient.invalidateQueries({ queryKey: ["media", mediaId] }); // Invalidates specific media
 * ```
 *
 * @see hooks/queries/useUsers.ts - Reference pattern for query hooks
 */

import {
  useMutation,
  useQueries,
  useQuery,
  useInfiniteQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryOptions,
  type UseQueryResult,
  type UseMutationResult,
  type UseInfiniteQueryResult,
  type InfiniteData,
} from "@tanstack/react-query";
import { useCallback } from "react";

import { toast } from "@admin/components/ui/toaster";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import type { BulkResponse, PerItemError } from "@admin/lib/api/response-types";
import {
  bulkDeleteMedia,
  deleteMedia,
  fetchMedia,
  getMediaById,
  getMediaByIds,
  updateMedia,
  uploadMedia,
  createFolder,
  getFolderById,
  listRootFolders,
  listSubfolders,
  getFolderContents,
  updateFolder,
  deleteFolder,
  moveMediaToFolder,
} from "@admin/services/mediaApi";
import type { UseBulkMutationReturn } from "@admin/types/hooks/bulk-mutation";
import type {
  Media,
  MediaListResponse,
  MediaParams,
  MediaUpdateInput,
  MediaFolder,
  CreateFolderInput,
  UpdateFolderInput,
  FolderContentsResponse,
  FolderResponse,
} from "@admin/types/media";

import { useBulkMutation } from "../useBulkMutation";

/**
 * Default media parameters
 */
const defaultParams: MediaParams = {
  page: 1,
  limit: 24, // Grid: 6 columns × 4 rows
  sortBy: "uploadedAt",
  sortOrder: "desc",
};

/**
 * The cache key of one media list read: the screen's (`useMedia`) and a read
 * started ahead of it (Media's first page) fill the same entry.
 */
export function mediaListKey(
  params: MediaParams | undefined
): readonly ["media", MediaParams | undefined] {
  return ["media", params];
}

/**
 * useMedia - Query hook for fetching paginated media list
 *
 * Fetches media items with pagination, search, type filter, and sorting support.
 * Automatically caches results and provides loading/error states.
 *
 * ## Query Key Structure
 * `["media", params]` - Hierarchical key for proper cache invalidation
 *
 * ## Features
 * - Automatic caching (5 minute staleTime from QueryClient config)
 * - Pagination support
 * - Search support (params.search)
 * - Type filter support (params.type: image/video/document/all)
 * - Sorting support (params.sortBy, params.sortOrder)
 * - TypeScript type safety
 * - Optional query options (e.g., enabled for conditional queries)
 *
 * @param params - Media filter parameters (pagination, search, type, sort)
 * @param options - Optional TanStack Query options (enabled, staleTime, etc.)
 * @returns TanStack Query result with media data, loading state, and error state
 *
 * @example
 * ```tsx
 * function MediaLibrary() {
 *   const { data, isLoading, error } = useMedia({
 *     page: 1,
 *     limit: 24,
 *     search: 'logo',
 *     type: 'image',
 *     sortBy: 'uploadedAt',
 *     sortOrder: 'desc',
 *   });
 *
 *   if (isLoading) return <MediaLibrarySkeleton />;
 *   if (error) return <Alert variant="destructive">Error: {error.message}</Alert>;
 *
 *   return (
 *     <MediaGrid>
 *       {data.data.map(media => (
 *         <MediaCard key={media.id} media={media} />
 *       ))}
 *     </MediaGrid>
 *   );
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useQuery
 */
export function useMedia(
  params?: MediaParams,
  options?: Omit<
    UseQueryOptions<MediaListResponse, Error>,
    "queryKey" | "queryFn"
  >
): UseQueryResult<MediaListResponse, Error> {
  return useQuery<MediaListResponse, Error>({
    queryKey: mediaListKey(params),
    queryFn: async () => {
      return await fetchMedia(params || defaultParams);
    },
    // A new page, sort or search keeps showing the current results until its
    // own arrive, instead of dropping back to the loading skeleton. A new
    // folder or view does not: its heading would sit over the old rows, and
    // their edit and delete controls would act on files the reader just left.
    placeholderData: (previous, previousQuery) => {
      const before = previousQuery?.queryKey[1] as MediaParams | undefined;
      return before?.folderId === params?.folderId &&
        before?.view === params?.view
        ? previous
        : undefined;
    },
    ...options,
  });
}

/**
 * useInfiniteMedia - Infinite query hook for fetching media with infinite scroll
 *
 * Fetches media items with infinite scroll pagination. Automatically loads more
 * pages as user scrolls. Each page contains `limit` items.
 *
 * ## Query Key Structure
 * `["media-infinite", params]` - Separate key from useMedia to avoid conflicts
 *
 * ## Features
 * - Infinite scroll pagination
 * - Automatic page management
 * - Search and filter support
 * - Sorting support
 * - Deduplication of items across pages
 * - TypeScript type safety
 *
 * @param params - Media filter parameters (search, type, sort, limit)
 * @returns TanStack InfiniteQuery result with pages of media data
 *
 * @example
 * ```tsx
 * function MediaLibrary() {
 *   const {
 *     data,
 *     isLoading,
 *     error,
 *     fetchNextPage,
 *     hasNextPage,
 *     isFetchingNextPage,
 *   } = useInfiniteMedia({
 *     limit: 20,
 *     search: 'logo',
 *     type: 'image',
 *     sortBy: 'uploadedAt',
 *     sortOrder: 'desc',
 *   });
 *
 *   // Flatten all pages into single array
 *   const allMedia = data?.pages.flatMap(page => page.data) ?? [];
 *
 *   return (
 *     <div>
 *       <MediaGrid media={allMedia} />
 *       {hasNextPage && (
 *         <button onClick={() => fetchNextPage()}>
 *           Load More
 *         </button>
 *       )}
 *     </div>
 *   );
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useInfiniteQuery
 */
export function useInfiniteMedia(
  params?: Omit<MediaParams, "page">
): UseInfiniteQueryResult<InfiniteData<MediaListResponse, unknown>, Error> {
  return useInfiniteQuery<MediaListResponse, Error>({
    queryKey: ["media-infinite", params],
    queryFn: async ({ pageParam = 1 }) => {
      return await fetchMedia({
        ...defaultParams,
        ...params,
        page: pageParam as number,
      });
    },
    getNextPageParam: (lastPage, allPages) => {
      // Check if there are more pages
      const currentPage = allPages.length;
      const limit = params?.limit || defaultParams.limit || 20;
      const totalPages = Math.ceil(lastPage.meta.total / limit);

      if (currentPage < totalPages) {
        return currentPage + 1;
      }

      return undefined; // No more pages
    },
    initialPageParam: 1,
  });
}

/**
 * useMediaItem - Query hook for fetching a single media item by ID
 *
 * Fetches a single media item's details. Only runs when mediaId is provided.
 * Automatically caches result for fast navigation.
 *
 * ## Query Key Structure
 * `["media", mediaId]` - Hierarchical key for single media item
 *
 * ## Features
 * - Conditional execution (only runs when mediaId exists)
 * - Automatic caching (5 minute staleTime)
 * - TypeScript type safety
 * - Error handling built-in
 *
 * @param mediaId - The ID of the media item to fetch (optional)
 * @returns TanStack Query result with media data, loading state, and error state
 *
 * @example
 * ```tsx
 * function MediaDetail({ mediaId }: { mediaId?: string }) {
 *   const { data: media, isLoading, error } = useMediaItem(mediaId);
 *
 *   if (!mediaId) return <div>No media selected</div>;
 *   if (isLoading) return <Skeleton />;
 *   if (error) return <Alert variant="destructive">Error: {error.message}</Alert>;
 *   if (!media) return <div>Media not found</div>;
 *
 *   return (
 *     <div>
 *       <img src={media.url} alt={media.altText || media.filename} />
 *       <p>{media.filename}</p>
 *       <p>{formatFileSize(media.size)}</p>
 *     </div>
 *   );
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useQuery
 */
export function useMediaItem(mediaId?: string): UseQueryResult<Media, Error> {
  return useQuery<Media, Error>({
    ...mediaItemQuery(mediaId ?? ""),
    enabled: !!mediaId,
  });
}

/**
 * The one query a media item is read by, so every reader of an item shares its
 * cache: {@link useMediaItem} and {@link useMediaResolver} ask for an id once
 * between them.
 */
function mediaItemQuery(mediaId: string): {
  queryKey: readonly ["media", string];
  queryFn: () => Promise<Media>;
} {
  return {
    queryKey: ["media", mediaId],
    queryFn: async () => {
      if (!mediaId) {
        throw new Error("Media ID is required");
      }
      return await getMediaById(mediaId);
    },
  };
}

/** Loads one media item for drawing; rejects for one that cannot be read. */
type DrawnMediaLoader = (mediaId: string) => Promise<Media>;

/**
 * The longest id the media read by ids takes, as the server checks it: a
 * longer one is refused, and would refuse the whole read with it.
 */
const MEDIA_ID_MAX_LENGTH = 64;

/**
 * Whether one read by ids can carry `mediaId`: not empty, no longer than the
 * server takes, and without the comma that separates ids. Any other is no
 * media item's, and is answered missing on its own, so a malformed binding
 * never blanks the other images it is read with.
 */
function readableMediaId(mediaId: string): boolean {
  return (
    mediaId !== "" &&
    mediaId.length <= MEDIA_ID_MAX_LENGTH &&
    !mediaId.includes(",")
  );
}

/** Each query client's drawn-media loader, so every caller shares its reads. */
const drawnMediaLoaders = new WeakMap<QueryClient, DrawnMediaLoader>();

/**
 * The drawn-media loader for `queryClient`: every item asked for before the
 * next turn of the event loop is read in one request, whatever their number.
 * It only groups the requests; caching, sharing a read in flight and reading
 * again after an invalidation are the per-item query's.
 */
function drawnMediaLoaderOf(queryClient: QueryClient): DrawnMediaLoader {
  const known = drawnMediaLoaders.get(queryClient);
  if (known !== undefined) return known;
  type Settle = { found: (media: Media) => void; missing: () => void };
  let queued: Map<string, Settle> | null = null;

  const readQueued = async (asked: Map<string, Settle>): Promise<void> => {
    let found: Media[];
    try {
      found = await getMediaByIds([...asked.keys()]);
    } catch {
      // Every image asked for is drawn as missing, and asked for again on its
      // next ask: one failed read must not stop a page being drawn.
      found = [];
    }
    const byId = new Map(found.map(media => [media.id, media]));
    for (const [id, settle] of asked) {
      const media = byId.get(id);
      if (media === undefined) settle.missing();
      else settle.found(media);
    }
  };

  const loader: DrawnMediaLoader = mediaId =>
    new Promise<Media>((found, refuse) => {
      if (!readableMediaId(mediaId)) {
        refuse(new Error("not a media item id"));
        return;
      }
      if (queued === null) {
        queued = new Map();
        // After the current turn, so every image a draw asks for in one pass,
        // across its awaits, goes in the same request.
        setTimeout(() => {
          const asked = queued;
          queued = null;
          if (asked !== null) void readQueued(asked);
        }, 0);
      }
      queued.set(mediaId, {
        found,
        missing: () => refuse(new Error("media item not readable")),
      });
    });
  drawnMediaLoaders.set(queryClient, loader);
  return loader;
}

/**
 * Read a media item by id, outside a component's render: for code that draws
 * a page and resolves its images as it goes.
 *
 * Every image asked for together is read in one request, whatever their
 * number, into the same query as {@link useMediaItem}; a read in flight is
 * shared rather than repeated, and what was read is kept for the editing
 * session until the library invalidates media. Answers `null` for an item
 * that cannot be read, so one missing image does not stop a page being
 * drawn. The function is stable for the component's life.
 *
 * @experimental
 */
export function useMediaResolver(): (mediaId: string) => Promise<Media | null> {
  const queryClient = useQueryClient();
  return useCallback(
    (mediaId: string) =>
      queryClient
        .fetchQuery<Media, Error, Media, readonly ["media", string]>({
          ...mediaItemQuery(mediaId),
          queryFn: () => drawnMediaLoaderOf(queryClient)(mediaId),
          // Kept for the editing session: an edit through the library
          // invalidates media queries, and that is what reads one again.
          staleTime: Infinity,
          gcTime: Infinity,
          retry: false,
        })
        .catch(() => null),
    [queryClient]
  );
}

/**
 * How many images one search of the library answers with: four rows of a
 * three-column picker, the first page only.
 */
const MEDIA_SEARCH_LIMIT = 12;

/**
 * A promise that settles as `read` does, or rejects once `signal` aborts, so
 * a caller that moved on to another search stops waiting on this one. The
 * read itself is left to finish into the shared cache.
 */
function untilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    read.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}

/**
 * Why an aborted search was rejected: the signal's own reason when it is an
 * error, else one named `AbortError` as the platform names an abort.
 */
function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const aborted = new Error("The search was aborted.");
  aborted.name = "AbortError";
  return aborted;
}

/**
 * Search the media library's images by name, outside a component's render:
 * for a picker that searches as the author types.
 *
 * Images only, newest first, the first {@link MEDIA_SEARCH_LIMIT} of them; an
 * empty search asks for none by name, so it answers the newest images. Read
 * through the same `["media", params]` list query as {@link useMedia}, so a
 * search repeated is answered from the cache and an upload's invalidation of
 * `["media"]` reaches it. Rejects when the library cannot be read, so the
 * picker can say so rather than show an empty library, and when `signal`
 * aborts. The function is stable for the component's life.
 *
 * @experimental
 */
export function useMediaSearcher(): (
  search: string,
  signal?: AbortSignal
) => Promise<Media[]> {
  const queryClient = useQueryClient();
  return useCallback(
    (search: string, signal?: AbortSignal) => {
      const wanted = search.trim();
      const params: MediaParams = {
        page: 1,
        limit: MEDIA_SEARCH_LIMIT,
        // Left out when empty, so the empty search shares the newest
        // images' query rather than asking for a blank name.
        ...(wanted === "" ? {} : { search: wanted }),
        type: "image",
        sortBy: "uploadedAt",
        sortOrder: "desc",
      };
      const read = queryClient
        .fetchQuery<
          MediaListResponse,
          Error,
          MediaListResponse,
          readonly ["media", MediaParams]
        >({
          queryKey: ["media", params],
          queryFn: () => fetchMedia(params),
        })
        .then(response => response.data);
      return signal === undefined ? read : untilAborted(read, signal);
    },
    [queryClient]
  );
}

/**
 * useUploadMedia - Mutation hook for uploading a single media file
 *
 * Uploads a file with progress tracking and automatically invalidates the media list cache.
 * Returns the uploaded Media object for immediate use.
 *
 * ## Cache Invalidation
 * Automatically invalidates `["media"]` query keys on success (can be disabled via options)
 *
 * ## Features
 * - Progress tracking via onProgress callback
 * - Returns uploaded Media object
 * - Automatic cache invalidation (optional)
 * - Loading state management via isPending
 * - Error handling
 * - TypeScript type safety
 *
 * @param options - Optional configuration object
 * @param options.disableAutoInvalidate - If true, disables automatic cache invalidation (default: false)
 * @returns TanStack Mutation result with mutate function and states
 *
 * @example Basic usage with auto-invalidation
 * ```tsx
 * function UploadButton({ file }: { file: File }) {
 *   const { mutate: uploadMedia, isPending } = useUploadMedia();
 *   const [progress, setProgress] = React.useState(0);
 *
 *   const handleUpload = () => {
 *     uploadMedia(
 *       { file, onProgress: setProgress },
 *       {
 *         onSuccess: (media) => {
 *           toast.success(`Uploaded: ${media.filename}`);
 *           setProgress(0);
 *         },
 *         onError: (error) => {
 *           toast.error(`Upload failed: ${error.message}`);
 *         },
 *       }
 *     );
 *   };
 *
 *   return (
 *     <div>
 *       <Button onClick={handleUpload} disabled={isPending}>
 *         {isPending ? 'Uploading...' : 'Upload'}
 *       </Button>
 *       {isPending && <Progress value={progress} />}
 *     </div>
 *   );
 * }
 * ```
 *
 * @example Batch uploads with manual cache invalidation
 * ```tsx
 * function BatchUpload({ files }: { files: File[] }) {
 *   const { mutateAsync } = useUploadMedia({ disableAutoInvalidate: true });
 *   const queryClient = useQueryClient();
 *
 *   const handleBatchUpload = async () => {
 *     // Upload all files
 *     await Promise.all(files.map(file => mutateAsync({ file })));
 *
 *     // Invalidate cache once after all uploads
 *     await queryClient.invalidateQueries({ queryKey: ["media"] });
 *     toast.success('All files uploaded!');
 *   };
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useMutation
 */
export function useUploadMedia(options?: {
  disableAutoInvalidate?: boolean;
}): UseMutationResult<
  Media,
  Error,
  {
    file: File;
    onProgress?: (progress: number) => void;
    folderId?: string | null;
  },
  unknown
> {
  const queryClient = useQueryClient();
  const shouldInvalidate = !options?.disableAutoInvalidate;
  // The largest file the server says an upload can send, for a too-large
  // refusal to name.
  const limit = useBranding().uploads?.maxFileSize;

  return useMutation<
    Media,
    Error,
    {
      file: File;
      onProgress?: (progress: number) => void;
      folderId?: string | null;
    }
  >({
    mutationFn: async ({ file, onProgress, folderId }) => {
      return await uploadMedia(file, onProgress, folderId, limit);
    },
    onSuccess: async () => {
      if (shouldInvalidate) {
        // Invalidate all media queries to refetch data
        // Use await to ensure cache is properly invalidated before continuing
        await queryClient.invalidateQueries({ queryKey: ["media"] });
        // Invalidate dashboard caches so media stats refresh immediately
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      }
    },
  });
}

/**
 * useUpdateMedia - Mutation hook for updating media metadata
 *
 * Updates media metadata (filename, altText, caption, tags) and automatically
 * invalidates relevant caches.
 *
 * ## Cache Invalidation
 * Automatically invalidates:
 * - `["media"]` - All media list queries
 * - `["media", mediaId]` - Specific media detail query
 *
 * ## Features
 * - Automatic cache invalidation
 * - Loading state management via isPending
 * - Error handling
 * - TypeScript type safety
 *
 * @returns TanStack Mutation result with mutate function and states
 *
 * @example
 * ```tsx
 * function EditMediaForm({ mediaId }: { mediaId: string }) {
 *   const { data: media } = useMediaItem(mediaId);
 *   const { mutate: updateMedia, isPending } = useUpdateMedia();
 *
 *   const handleSubmit = (updates: MediaUpdateInput) => {
 *     updateMedia(
 *       { mediaId, updates },
 *       {
 *         onSuccess: () => {
 *           toast.success('Media updated successfully');
 *         },
 *         onError: (error) => {
 *           toast.error(`Failed to update: ${error.message}`);
 *         },
 *       }
 *     );
 *   };
 *
 *   return (
 *     <form onSubmit={handleSubmit}>
 *       <Input defaultValue={media?.filename} name="filename" />
 *       <Input defaultValue={media?.altText || ''} name="altText" />
 *       <Button type="submit" disabled={isPending}>
 *         {isPending ? 'Saving...' : 'Save Changes'}
 *       </Button>
 *     </form>
 *   );
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useMutation
 */
export function useUpdateMedia(): UseMutationResult<
  void,
  Error,
  {
    mediaId: string;
    updates: MediaUpdateInput;
  },
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<
    void,
    Error,
    { mediaId: string; updates: MediaUpdateInput }
  >({
    mutationFn: async ({ mediaId, updates }) => {
      return await updateMedia(mediaId, updates);
    },
    onSuccess: () => {
      // Mark every cached media list stale rather than removing it: each one
      // refetches when it is next shown, and the one on screen keeps its rows
      // while it does, instead of falling back to the loading skeleton.
      void queryClient.invalidateQueries({ queryKey: ["media"] });
      void queryClient.invalidateQueries({ queryKey: ["media-infinite"] });
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

/**
 * useDeleteMedia - Mutation hook for deleting a media item
 *
 * Deletes a media item and automatically invalidates the media list cache.
 * Provides loading state for UI feedback.
 *
 * ## Cache Invalidation
 * Automatically invalidates `["media"]` query keys on success
 *
 * ## Features
 * - Automatic cache invalidation
 * - Loading state management via isPending
 * - Error handling
 * - TypeScript type safety
 *
 * @returns TanStack Mutation result with mutate function and states
 *
 * @example
 * ```tsx
 * function DeleteMediaButton({ mediaId }: { mediaId: string }) {
 *   const { mutate: deleteMedia, isPending } = useDeleteMedia();
 *
 *   const handleDelete = () => {
 *     if (confirm('Are you sure you want to delete this media?')) {
 *       deleteMedia(mediaId, {
 *         onSuccess: () => {
 *           toast.success('Media deleted successfully');
 *         },
 *         onError: (error) => {
 *           toast.error(`Failed to delete: ${error.message}`);
 *         },
 *       });
 *     }
 *   };
 *
 *   return (
 *     <Button
 *       variant="destructive"
 *       onClick={handleDelete}
 *       disabled={isPending}
 *     >
 *       {isPending ? 'Deleting...' : 'Delete'}
 *     </Button>
 *   );
 * }
 * ```
 *
 * @see https://tanstack.com/query/v5/docs/react/reference/useMutation
 */
export function useDeleteMedia(): UseMutationResult<
  void,
  Error,
  string,
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<void, Error, string>({
    mutationFn: async (mediaId: string) => {
      return await deleteMedia(mediaId);
    },
    onSuccess: () => {
      // Invalidate all media queries to refetch data
      void queryClient.invalidateQueries({ queryKey: ["media"] });
    },
  });
}

/**
 * useBulkDeleteMedia - Hook for deleting multiple media items in parallel
 *
 * Deletes multiple media items simultaneously using `Promise.allSettled()` for
 * parallel execution. Handles partial failures gracefully (some deletions succeed, some fail).
 *
 * ## Features
 * - ✅ Parallel execution for performance
 * - ✅ Partial failure handling (detailed error reporting)
 * - ✅ Automatic cache invalidation after completion
 * - ✅ Detailed result tracking (succeeded/failed counts, failed IDs for retry)
 * - ✅ Loading state management via isPending
 *
 * ## Use Cases
 * - Bulk delete selected media
 * - Cleanup unused media
 * - Administrative media management
 *
 * ## Safety Considerations
 * - **Always show confirmation dialog** before calling this hook
 * - Deletion is permanent and cannot be undone
 *
 * ## Architecture
 * ```
 * useBulkDeleteMedia (Entity-Specific)
 *   ↓ wraps
 * useBulkMutation (Generic)
 *   ↓ uses
 * Promise.allSettled()
 * ```
 *
 * @returns Bulk mutation hook with mutate function and loading state
 *
 * @example With confirmation dialog
 * ```tsx
 * function BulkDeleteButton({ mediaIds }: { mediaIds: string[] }) {
 *   const { mutate: bulkDeleteMedia, isPending } = useBulkDeleteMedia();
 *   const [dialogOpen, setDialogOpen] = useState(false);
 *
 *   const handleConfirmDelete = () => {
 *     bulkDeleteMedia(
 *       mediaIds,
 *       undefined,
 *       {
 *         onSuccess: (result) => {
 *           toast.success(`${result.succeeded} media items deleted`);
 *           setDialogOpen(false);
 *         },
 *         onError: (result) => {
 *           toast.error(`${result.failed} items failed to delete`);
 *         },
 *       }
 *     );
 *   };
 *
 *   return (
 *     <>
 *       <Button variant="destructive" onClick={() => setDialogOpen(true)}>
 *         Delete {mediaIds.length} Items
 *       </Button>
 *       <BulkDeleteDialog
 *         open={dialogOpen}
 *         onOpenChange={setDialogOpen}
 *         mediaIds={mediaIds}
 *         onConfirm={handleConfirmDelete}
 *         isLoading={isPending}
 *       />
 *     </>
 *   );
 * }
 * ```
 *
 * @see {@link useBulkMutation} - Generic bulk mutation hook
 * @see {@link useDeleteMedia} - Single media deletion hook
 */
/**
 * Options for useBulkDeleteMedia hook.
 *
 * Surface mirrors `UseBulkDeleteEntriesOptions` so consumers see a
 * consistent shape across entity-specific bulk hooks.
 */
export interface UseBulkDeleteMediaOptions {
  /** Fired after the bulk request completes (success OR partial failure). */
  onComplete?: (result: {
    succeeded: number;
    failed: number;
    total: number;
    message: string;
    items: Array<{ id: string }>;
    errors: PerItemError[];
  }) => void;
  /**
   * Fired when the request itself rejected (network error, 4xx, 5xx).
   * Per-item failures inside a 200 response do NOT trigger this; use
   * `onComplete` to inspect `result.errors` for partial failures.
   */
  onError?: (error: Error) => void;
  /** Whether to show a toast notification with `result.message` (default: true). */
  showToast?: boolean;
}

/**
 * Bulk-delete multiple media files in a single round-trip.
 *
 * Hits `DELETE /api/media/bulk` (server `media-bulk.ts`). Server runs
 * per-id deletes concurrently via Promise.allSettled with full
 * access-control + storage-cleanup pipeline. Partial failures land
 * in `result.errors` with structured `{ id, code, message }`. See
 * useBulkEntries.ts for the same pattern applied to collection
 * entries.
 */
export function useBulkDeleteMedia(
  options: UseBulkDeleteMediaOptions = {}
): UseMutationResult<
  BulkResponse<{
    id: string;
  }>,
  Error,
  string[],
  unknown
> {
  const { onComplete, onError, showToast = true } = options;
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (mediaIds: string[]) => {
      return bulkDeleteMedia(mediaIds);
    },
    onSuccess: (response: BulkResponse<{ id: string }>) => {
      // Invalidate media cache so list views reflect the deletions.
      void queryClient.invalidateQueries({ queryKey: ["media"] });

      const succeeded = response.items.length;
      const failed = response.errors.length;

      if (showToast) {
        if (failed > 0) {
          toast.warning(response.message);
        } else {
          toast.success(response.message);
        }
      }

      onComplete?.({
        succeeded,
        failed,
        total: succeeded + failed,
        message: response.message,
        items: response.items,
        errors: response.errors,
      });
    },
    onError: error => {
      if (showToast) {
        toast.error(
          error instanceof Error ? error.message : "Bulk delete failed."
        );
      }
      onError?.(error instanceof Error ? error : new Error(String(error)));
    },
  });
}

/**
 * useBulkUpdateMedia - Bulk mutation hook for updating multiple media items
 *
 * Executes parallel update operations for multiple media items using Promise.allSettled().
 * Allows partial failures where some updates succeed while others fail.
 * Automatically invalidates the media cache after all operations complete.
 *
 * ## Features
 * - ✅ Parallel execution with Promise.allSettled()
 * - ✅ Partial failure handling (some succeed, some fail)
 * - ✅ Detailed results with success/failure counts
 * - ✅ Automatic cache invalidation after completion
 * - ✅ TypeScript type safety
 * - ✅ Accepts MediaUpdateInput via context parameter
 *
 * ## Architecture
 *
 * ```
 * useBulkUpdateMedia (Entity-Specific)
 *   ↓
 * useBulkMutation (Generic Hook)
 *   ↓
 * Promise.allSettled() (Parallel Execution)
 * ```
 *
 * ## Result Structure
 *
 * ```ts
 * {
 *   succeeded: 8,        // Number of successful updates
 *   failed: 2,           // Number of failed updates
 *   total: 10,           // Total media items attempted
 *   succeededIds: [...], // IDs of successfully updated items
 *   failedIds: [...],    // IDs of items that failed to update
 *   results: [...]       // Individual results with error details
 * }
 * ```
 *
 * ## Cache Invalidation
 * Automatically invalidates `["media"]` query keys after all operations complete
 *
 * ## Use Cases
 * - Bulk update alt text for accessibility
 * - Bulk add tags for organization
 * - Bulk update captions
 * - Bulk rename files
 *
 * @returns Bulk mutation interface with mutate function, isPending state, and result
 *
 * @example Bulk update alt text
 * ```tsx
 * function BulkUpdateAltText() {
 *   const { mutate: bulkUpdate, isPending } = useBulkUpdateMedia();
 *   const [selectedIds, setSelectedIds] = useState<string[]>([]);
 *
 *   const handleBulkUpdate = async () => {
 *     const updates: MediaUpdateInput = {
 *       altText: 'Updated via bulk operation',
 *     };
 *
 *     const result = await bulkUpdate(selectedIds, updates);
 *
 *     if (result.failed > 0) {
 *       toast.error(`${result.failed} media items failed to update`);
 *     }
 *     if (result.succeeded > 0) {
 *       toast.success(`${result.succeeded} media items updated`);
 *     }
 *   };
 *
 *   return (
 *     <Button onClick={handleBulkUpdate} disabled={isPending}>
 *       {isPending ? 'Updating...' : `Update ${selectedIds.length} Items`}
 *     </Button>
 *   );
 * }
 * ```
 *
 * @example Bulk add tags with progress tracking
 * ```tsx
 * const [progress, setProgress] = useState(0);
 * const { mutate: bulkUpdate } = useBulkUpdateMedia();
 *
 * bulkUpdate(['id1', 'id2', 'id3'], { tags: ['new-tag'] }, {
 *   onItemComplete: (itemResult) => {
 *     setProgress(prev => prev + 1);
 *     console.log(`Media ${itemResult.id}: ${itemResult.status}`);
 *   },
 *   onSuccess: (result) => {
 *     toast.success(`${result.succeeded} media items tagged`);
 *   },
 *   onError: (result) => {
 *     toast.error(`${result.failed} items failed`);
 *   },
 * });
 * ```
 *
 * @example Bulk update with individual error handling
 * ```tsx
 * const { mutate: bulkUpdate } = useBulkUpdateMedia();
 *
 * bulkUpdate(mediaIds, updates, {
 *   onComplete: (result) => {
 *     // Log failed items for debugging
 *     result.results
 *       .filter(r => r.status === 'rejected')
 *       .forEach(r => {
 *         console.error(`Failed to update ${r.id}:`, r.error);
 *       });
 *
 *     // Show summary
 *     if (result.failed > 0) {
 *       toast.error(
 *         `${result.failed} of ${result.total} updates failed. Check console for details.`
 *       );
 *     }
 *   },
 * });
 * ```
 *
 * @see useBulkMutation - Generic bulk mutation hook
 * @see useUpdateMedia - Single media update hook
 * @see useBulkDeleteMedia - Similar pattern for deletion
 */
export function useBulkUpdateMedia(): UseBulkMutationReturn<
  string,
  void,
  Error,
  MediaUpdateInput
> {
  const queryClient = useQueryClient();

  return useBulkMutation<string, void, Error, MediaUpdateInput>({
    mutationFn: async (mediaId: string, updates: MediaUpdateInput) => {
      await updateMedia(mediaId, updates);
    },
    defaultOptions: {
      onComplete: () => {
        // Invalidate media cache after all mutations complete
        void queryClient.invalidateQueries({ queryKey: ["media"] });
      },
    },
  });
}

// ========================================
// FOLDER QUERY HOOKS
// ========================================

/**
 * useRootFolders - Query hook for fetching root-level folders
 *
 * @returns TanStack Query result with root folders
 */
export function useRootFolders(): UseQueryResult<MediaFolder[], Error> {
  return useQuery<MediaFolder[], Error>({
    queryKey: ["folders", "root"],
    queryFn: async () => {
      return await listRootFolders();
    },
  });
}

/**
 * useFolderById - Query hook for fetching a single folder with its breadcrumb
 * path. Useful when you need to know a folder's ancestors (e.g. to auto-expand
 * a tree picker to reveal the selection).
 *
 * @param folderId - Folder ID (undefined disables the query)
 * @returns TanStack Query result with folder + breadcrumbs
 */
export function useFolderById(folderId?: string | null): UseQueryResult<
  MediaFolder & {
    breadcrumbs: Array<{
      id: string;
      name: string;
    }>;
  },
  Error
> {
  return useQuery<FolderResponse["data"], Error>({
    queryKey: ["folders", "byId", folderId],
    queryFn: async () => {
      if (!folderId) throw new Error("Folder ID is required");
      return await getFolderById(folderId);
    },
    enabled: !!folderId,
  });
}

/** How deep a folder path is followed, past which it is not drawn. */
const FOLDER_PATH_DEPTH_MAX = 64;

/**
 * `folderId`'s folder as a folder list the admin has loaded has it (the root
 * folders, or a folder's subfolders), with when that list answered.
 */
function folderInLoadedLists(
  queryClient: QueryClient,
  folderId: string
): { folder: MediaFolder; updatedAt: number } | undefined {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ["folders"],
  })) {
    const kind = query.queryKey[1];
    if (kind !== "root" && kind !== "subfolders") continue;
    const list = query.state.data as MediaFolder[] | undefined;
    const folder = list?.find(each => each.id === folderId);
    if (folder !== undefined) {
      return { folder, updatedAt: query.state.dataUpdatedAt };
    }
  }
  return undefined;
}

/** A folder and the folders above it, for a trail drawn through them. */
export interface FolderPath {
  /** The folder itself, once known; `null` for the root. */
  folder: MediaFolder | null;
  /**
   * The folders from the top down to this one, or `null` while any of them is
   * still being read (or could not be).
   */
  trail: Array<{ id: string; name: string }> | null;
}

/**
 * useFolderPath - A folder and the folders above it, each by its own record
 * (`["folders", "record", id]`: the folder alone, as a folder list has it,
 * not `useFolderById`'s entry, whose answer is typed to carry breadcrumbs),
 * for the folder's name and the trail to it.
 *
 * Each record starts from the folder lists already loaded, since a reader
 * reaches a folder through its parent's list (the cards or the tree), so
 * reaching one normally asks nothing; a folder no loaded list has is read by
 * its id, and the walk goes on up from its parent once it answers. This
 * replaces reading the folder's contents, which brings a page of its files,
 * to show its name. The root (`null`) asks nothing.
 */
export function useFolderPath(folderId: string | null): FolderPath {
  const queryClient = useQueryClient();
  // Up from the folder, as far as the records known now reach; one not known
  // yet is read below, and its answer takes the walk on up.
  const chain: string[] = [];
  let id = folderId;
  while (
    id !== null &&
    !chain.includes(id) &&
    chain.length < FOLDER_PATH_DEPTH_MAX
  ) {
    chain.push(id);
    const known =
      queryClient.getQueryData<MediaFolder>(["folders", "record", id]) ??
      folderInLoadedLists(queryClient, id)?.folder;
    id = known?.parentId ?? null;
  }
  const records = useQueries({
    queries: chain.map(id => ({
      queryKey: ["folders", "record", id],
      queryFn: (): Promise<MediaFolder> => getFolderById(id),
      initialData: () => folderInLoadedLists(queryClient, id)?.folder,
      initialDataUpdatedAt: () =>
        folderInLoadedLists(queryClient, id)?.updatedAt,
    })),
  });
  const folders = records.map(record => record.data);
  const folder = folders[0] ?? null;
  const top = folders[folders.length - 1];
  const whole =
    folders.every(each => each !== undefined) &&
    (top === undefined || !top.parentId);
  return {
    folder,
    trail: whole
      ? folders
          .filter((each): each is MediaFolder => each !== undefined)
          .reverse()
          .map(each => ({ id: each.id, name: each.name }))
      : null,
  };
}

/**
 * useSubfolders - Query hook for fetching subfolders within a parent folder
 *
 * @param parentId - Parent folder ID
 * @param options.enabled - Ask only when true (default), so a tree can wait
 *   until a folder is opened while keeping the answer cached under its id
 * @returns TanStack Query result with subfolders
 */
export function useSubfolders(
  parentId?: string,
  options?: { enabled?: boolean }
): UseQueryResult<MediaFolder[], Error> {
  return useQuery<MediaFolder[], Error>({
    queryKey: ["folders", "subfolders", parentId],
    queryFn: async () => {
      if (!parentId) throw new Error("Parent ID is required");
      return await listSubfolders(parentId);
    },
    enabled: !!parentId && (options?.enabled ?? true),
  });
}

/**
 * useFolderContents - Query hook for fetching a folder's contents (subfolders + media)
 *
 * Asks nothing for the root (`null`). The root has no folder record and no
 * breadcrumbs, so a reader that only wants the folder's name or trail has
 * nothing to ask it for. `files` is the folder's first page of files, and
 * `meta.total` how many it holds in all.
 *
 * @param folderId - Folder ID, or null for the root
 * @returns TanStack Query result with folder contents
 */
export function useFolderContents(
  folderId: string | null
): UseQueryResult<FolderContentsResponse["data"], Error> {
  return useQuery<FolderContentsResponse["data"], Error>({
    queryKey: ["folders", "contents", folderId],
    queryFn: async () => {
      return await getFolderContents(folderId);
    },
    enabled: folderId !== null,
  });
}

/**
 * useCreateFolder - Mutation hook for creating a new folder
 *
 * @returns TanStack Mutation result
 */
export function useCreateFolder(): UseMutationResult<
  MediaFolder,
  Error,
  CreateFolderInput,
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<MediaFolder, Error, CreateFolderInput>({
    mutationFn: async (input: CreateFolderInput) => {
      return await createFolder(input);
    },
    onSuccess: (created, input) => {
      // A closed folder's subfolder lookup is disabled, so invalidating it
      // refetches nothing, and a parent found empty earlier would keep saying
      // so: no expander to open it by. Adding the new folder to the parent's
      // cached answer gives it one; opening it then refetches, since the
      // invalidation below still marks the answer out of date.
      if (input.parentId) {
        queryClient.setQueryData<MediaFolder[]>(
          ["folders", "subfolders", input.parentId],
          previous => (previous ? [...previous, created] : previous)
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

/**
 * useUpdateFolder - Mutation hook for updating folder metadata
 *
 * @returns TanStack Mutation result
 */
export function useUpdateFolder(): UseMutationResult<
  MediaFolder,
  Error,
  {
    folderId: string;
    updates: UpdateFolderInput;
  },
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<
    MediaFolder,
    Error,
    { folderId: string; updates: UpdateFolderInput }
  >({
    mutationFn: async ({ folderId, updates }) => {
      return await updateFolder(folderId, updates);
    },
    onSuccess: () => {
      // Invalidate folder queries to refetch
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

/**
 * useDeleteFolder - Mutation hook for deleting a folder
 *
 * @returns TanStack Mutation result
 */
export function useDeleteFolder(): UseMutationResult<
  void,
  Error,
  {
    folderId: string;
    deleteContents: boolean;
  },
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<
    void,
    Error,
    { folderId: string; deleteContents: boolean }
  >({
    mutationFn: async ({ folderId, deleteContents }) => {
      return await deleteFolder(folderId, deleteContents);
    },
    onSuccess: () => {
      // Invalidate folder, media, and infinite queries (folder deletion removes media)
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
      void queryClient.invalidateQueries({ queryKey: ["media"] });
      void queryClient.invalidateQueries({ queryKey: ["media-infinite"] });
    },
  });
}

/**
 * useMoveMediaToFolder - Mutation hook for moving media to a folder
 *
 * @returns TanStack Mutation result
 */
export function useMoveMediaToFolder(): UseMutationResult<
  Media | null,
  Error,
  {
    mediaId: string;
    folderId: string | null;
  },
  unknown
> {
  const queryClient = useQueryClient();

  return useMutation<
    Media | null,
    Error,
    { mediaId: string; folderId: string | null }
  >({
    mutationFn: async ({ mediaId, folderId }) => {
      return await moveMediaToFolder(mediaId, folderId);
    },
    onSuccess: () => {
      // Why invalidate, not remove: the MoveToFolderDialog runs a
      // Promise.allSettled over multiple per-item mutations. The first
      // mutation's onSuccess fires this hook synchronously, and a
      // `removeQueries` here used to wipe the parent MediaLibrary's
      // cached data mid-flight, causing it to re-render with `undefined`
      // and orphan the in-flight per-call onSuccess callbacks of the
      // remaining mutations. The user-visible symptom: the move
      // persisted server-side, but the dialog never closed and an
      // error toast surfaced. invalidateQueries marks the data stale
      // and refetches in the background without dropping the cache,
      // so the dialog and bulk action bar render stably until the
      // outer await resolves.
      void queryClient.invalidateQueries({ queryKey: ["media"] });
      void queryClient.invalidateQueries({ queryKey: ["media-infinite"] });
      void queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}
