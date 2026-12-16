"use client";

/**
 * MediaLibrary Component
 *
 * Complete media management interface with upload, browse, search, edit, and delete functionality.
 * Integrates MediaGrid, Pagination, and search/filter controls.
 *
 * Files dropped anywhere on the page, or chosen with Upload, go into the
 * folder on screen through the upload queue, and the upload tray in the
 * page's corner lists each with its progress. A person who may not upload
 * has neither the Upload button nor the drop target.
 *
 * An item opens in a details panel beside the grid, which can expand to a
 * full-screen viewer; the page owns which item is open and returns focus to
 * that item's tile when the panel closes.
 *
 * A view picked beside the folders (Missing alt text, Unused) lists its items
 * across every folder, with the same search, filter, sort and paging. A
 * delete leaves every list at once and can be undone for ten seconds; Replace
 * swaps an item's file and keeps the item. Each is announced in a polite live
 * region as well as a toast.
 */

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  toast,
} from "@nextlyhq/ui";
import { MEDIA_DELETE_LIMIT } from "nextly/config";
import * as React from "react";

import { Breadcrumbs, Pagination } from "@admin/components/shared";
import { MediaItemsOutline } from "@admin/components/shared/loading-frame/outlines";
import { ROUTES } from "@admin/constants/routes";
import { useMediaContext } from "@admin/context/providers/MediaProvider";
import {
  useMedia,
  useUpdateMedia,
  useFolderById,
  useFolderPath,
  useSubfolders,
  useRootFolders,
} from "@admin/hooks/queries/useMedia";
import { useCan } from "@admin/hooks/useCan";
import { usePagination } from "@admin/hooks/usePagination";
import { usePersistedStringSet } from "@admin/hooks/usePersistedState";
import { adminMediaSrc, copyableMediaUrl } from "@admin/lib/media-utils";
import { cn } from "@admin/lib/utils";
import type {
  Media,
  MediaLibraryView,
  MediaParams,
  MediaType,
} from "@admin/types/media";

import { CreateFolderDialog } from "./CreateFolderDialog";
import { DeleteFolderDialog } from "./DeleteFolderDialog";
import { EditFolderDialog } from "./EditFolderDialog";
import { FolderBreadcrumbs } from "./FolderBreadcrumbs";
import { FolderCardsRow } from "./FolderCardsRow";
import { MEDIA_FIRST_PAGE } from "./media-first-page";
import {
  useDeleteMediaLater,
  useReplaceMediaFile,
  useUndoMediaDelete,
} from "./media-library-queries";
import {
  outlinedMediaView,
  setMediaLibraryView,
  useMediaLibraryView,
  useMediaViewMode,
} from "./media-library-view";
import { MediaBulkActionBar } from "./MediaBulkActionBar";
import { MediaDeleteDialog } from "./MediaDeleteDialog";
import type { MediaSave } from "./MediaDetails";
import { MediaDetailsPanel } from "./MediaDetailsPanel";
import { useMediaDetailsLayout } from "./MediaDetailsPanel/useMediaDetailsLayout";
import { MediaDropOverlay } from "./MediaDropOverlay";
import { MediaGrid } from "./MediaGrid";
import { MediaLibraryToolbar } from "./MediaLibraryToolbar";
import { MediaListView } from "./MediaListView";
import { useMediaReplace } from "./MediaReplace";
import { useMediaFileDrop } from "./MediaUploadDropzone/useMediaFileDrop";
import { useMediaUsageState } from "./MediaUsedIn";
import { MediaViewer } from "./MediaViewer";
import { MoveToFolderDialog } from "./MoveToFolderDialog";
import { LazyUploadTray } from "./UploadTray/LazyUploadTray";
import { useUploadQueue } from "./UploadTray/useUploadQueue";

/**
 * MediaLibrary component props
 */
export interface MediaLibraryProps {
  /**
   * Default page size for pagination
   * @default 24
   */
  defaultPageSize?: number;

  /**
   * Default sort field
   * @default "uploadedAt"
   */
  defaultSortBy?: "filename" | "uploadedAt" | "size";

  /**
   * Default sort order
   * @default "desc"
   */
  defaultSortOrder?: "asc" | "desc";

  /**
   * Allowed media types (restricts filter options)
   * @default undefined (all types allowed)
   */
  allowedTypes?: MediaType[];

  /**
   * Custom CSS class
   */
  className?: string;
}

/** What a view's listing is, said after its count: "3 files missing alt text". */
const VIEW_NOTES: Record<MediaLibraryView, string> = {
  "missing-alt": "missing alt text",
  unused: "nothing uses",
};

/**
 * Focuses the entry that stands for an item, in whichever view is showing:
 * a grid tile, or a list row. Both carry the item's id as `data-row-id`. A
 * tile takes focus itself; a list row is not a control, so focus goes to its
 * way in, the element marked `data-row-entry`. The list draws each item
 * twice, as a card for a narrow table and a row for a wide one, and only the
 * one on screen can take focus, so each is tried in turn. Returns whether one
 * took it.
 */
function focusMediaEntry(container: HTMLElement | null, id: string): boolean {
  const entries = Array.from(
    container?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []
  )
    .filter(element => element.dataset.rowId === id)
    .map(
      element =>
        element.querySelector<HTMLElement>("[data-row-entry]") ?? element
    );
  for (const entry of entries) {
    entry.focus();
    if (document.activeElement === entry) return true;
  }
  return false;
}

/**
 * What an empty listing says under its heading: why it's empty when a search
 * or a type narrowed it, and otherwise what to do next, which for a person
 * who can't upload is nothing.
 */
function emptyLibraryMessage({
  filtered,
  canUpload,
  view,
}: {
  filtered: boolean;
  canUpload: boolean;
  view: MediaLibraryView | null;
}): string {
  if (filtered) return "Nothing matches this search or filter.";
  if (view === "missing-alt") return "Every image has alt text.";
  if (view === "unused") return "Every item is used somewhere.";
  if (canUpload) return "Drop files here, or use Upload files above.";
  return "Nothing has been added here yet.";
}

/**
 * What the Unused view says in place of its list until the list itself says
 * the usage record it read was built: that it is still loading, that it
 * could not be read, or that older content is still being recorded (or was
 * being rebuilt as it was read).
 */
function unusedPendingMessage(list: {
  isError: boolean;
  isFetching: boolean;
  hasAnswer: boolean;
}): string {
  if (list.isError) {
    return "Couldn't check where items are used, so the Unused view can't list them. Reload the page to try again.";
  }
  if (list.isFetching || !list.hasAnswer) {
    return "Still counting where items are used, so the Unused view can't list them yet.";
  }
  return "Where older items are used is still being recorded, so the Unused view can't list them yet. Run `nextly media reindex-usage` once to finish it.";
}

/**
 * MediaLibrary component
 *
 * Complete media management interface.
 */
export function MediaLibrary({
  // Media's first page, which its route starts asking for ahead of this
  // screen: the same values, so the screen's first read is that request.
  defaultPageSize = MEDIA_FIRST_PAGE.pageSize,
  defaultSortBy = MEDIA_FIRST_PAGE.sortBy,
  defaultSortOrder = MEDIA_FIRST_PAGE.sortOrder,
  allowedTypes,
  className,
}: MediaLibraryProps = {}): React.JSX.Element {
  // State: Pagination
  const { page, pageSize, setPage, setPageSize, resetPage } = usePagination({
    initialPageSize: defaultPageSize,
  });
  // Hidden list-view columns persist across visits. Functional updates so
  // two quick toggles both land instead of the second reading stale state.
  const [hiddenColumns, updateHiddenColumns] = usePersistedStringSet(
    "nextly:admin:media:hidden-columns"
  );

  const toggleColumn = (key: string) => {
    updateHiddenColumns(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  // State: Filters
  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [typeFilter, setTypeFilter] = React.useState<MediaType | "all">("all");
  const [sortBy, setSortBy] = React.useState<
    "filename" | "uploadedAt" | "size"
  >(defaultSortBy);
  const [sortOrder, setSortOrder] = React.useState<"asc" | "desc">(
    defaultSortOrder
  );

  // State: UI. The person's grid or list, kept for them on the server (the
  // grid by default); undefined until it is known, while Media draws neither.
  const [viewMode, setViewMode] = useMediaViewMode();
  // The shape Media's wait draws while the view is unknown, read from the
  // device once per render and only while waiting.
  const outlinedView = viewMode === undefined ? outlinedMediaView() : undefined;
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());

  // State: the item whose details are open, and whether they are expanded to
  // the full-screen viewer. By id, so the panel always shows the item as the
  // latest list has it, including after its own saves.
  const [openMediaId, setOpenMediaId] = React.useState<string | null>(null);
  const [isViewerOpen, setIsViewerOpen] = React.useState(false);
  // Focus moves here once the panel has closed: the tile of the item that was
  // on screen, which may not be the one that opened the panel.
  const [focusReturnId, setFocusReturnId] = React.useState<string | null>(null);
  // What had focus when the panel opened: the fallback when that tile is gone.
  const openerRef = React.useRef<HTMLElement | null>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  // What this person may do. A reader browses and reads; everything that
  // writes is left out rather than offered and refused by the server.
  const canUpload = useCan("create-media");
  const canEdit = useCan("update-media");
  const canDelete = useCan("delete-media");

  // State: Single-item delete dialog
  const [mediaToDelete, setMediaToDelete] = React.useState<Media | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = React.useState(false);

  // State: Bulk delete dialog
  const [isBulkDeleteDialogOpen, setIsBulkDeleteDialogOpen] =
    React.useState(false);

  const {
    activeFolderId,
    setActiveFolderId,
    isFolderTreeVisible,
    setIsFolderTreeVisible,
    pendingAction,
    triggerAction,
  } = useMediaContext();

  // The view beside the folders, if one is picked. A folder picked anywhere
  // (the tree, the cards, the breadcrumbs) leaves it, since a view spans
  // every folder.
  const view = useMediaLibraryView();
  React.useEffect(() => {
    if (activeFolderId !== null) setMediaLibraryView(null);
  }, [activeFolderId]);

  // Reset page when the folder or the view changes
  React.useEffect(() => {
    resetPage();
  }, [activeFolderId, view, resetPage]);

  const [isCreateFolderDialogOpen, setIsCreateFolderDialogOpen] =
    React.useState(false);
  const [createFolderParentId, setCreateFolderParentId] = React.useState<
    string | undefined
  >();
  const [isMoveToFolderDialogOpen, setIsMoveToFolderDialogOpen] =
    React.useState(false);
  // The items a move is for: one from the details panel, or null for the
  // bulk selection.
  const [moveMediaIds, setMoveMediaIds] = React.useState<string[] | null>(null);
  const [isEditFolderDialogOpen, setIsEditFolderDialogOpen] =
    React.useState(false);
  const [editFolderId, setEditFolderId] = React.useState<string | null>(null);
  const [isDeleteFolderDialogOpen, setIsDeleteFolderDialogOpen] =
    React.useState(false);
  const [deleteFolderId, setDeleteFolderId] = React.useState<string | null>(
    null
  );
  const [deleteFolderName, setDeleteFolderName] = React.useState<string>("");

  // Handle actions from global sidebar
  React.useEffect(() => {
    if (!pendingAction) return;

    if (pendingAction.type === "CREATE_FOLDER") {
      setCreateFolderParentId(pendingAction.parentId);
      setIsCreateFolderDialogOpen(true);
    } else if (pendingAction.type === "EDIT_FOLDER") {
      setEditFolderId(pendingAction.folderId);
      setIsEditFolderDialogOpen(true);
    } else if (pendingAction.type === "DELETE_FOLDER") {
      setDeleteFolderId(pendingAction.folderId);
      setDeleteFolderName(pendingAction.folderName);
      setIsDeleteFolderDialogOpen(true);
    }

    triggerAction(null);
  }, [pendingAction, triggerAction]);

  // The open folder's name, from its own record (seeded from the folder lists
  // already loaded), not its contents, which bring a page of its files too.
  const activeFolderName = useFolderPath(activeFolderId).folder?.name ?? null;

  // Fetch child folders: subfolders when inside a folder, root folders when at root
  const { data: childSubfolders } = useSubfolders(activeFolderId ?? undefined);
  const { data: rootFoldersList } = useRootFolders();

  const foldersToDisplay = activeFolderId ? childSubfolders : rootFoldersList;
  const hasFoldersToDisplay = foldersToDisplay && foldersToDisplay.length > 0;

  // Debounce search input. Nothing to settle while the box matches the
  // search in use: on mount it does, and a page picked within the delay would
  // otherwise be undone by a reset for a search that never changed.
  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      resetPage(); // Reset to page 1 when search changes
    }, 300);

    return () => clearTimeout(timer);
  }, [search, debouncedSearch, resetPage]);

  // The selection holds only items of the set on screen: a change of
  // folder, view, search or type lists another set, so it starts empty, and
  // a bulk action never reaches an item no longer shown (a used file
  // selected in All media, acted on from Unused). Paging and sorting list
  // the same set, so the selection is kept across them. Cleared as the new
  // set renders, never a frame later. A bulk dialog opened over the old
  // selection closes with it, as one can be while a search is still
  // settling: left open, it would act on nothing. A move of one item names
  // its item, so it stays.
  const selectionScope = JSON.stringify([
    activeFolderId,
    view,
    debouncedSearch,
    typeFilter,
  ]);
  const [selectedScope, setSelectedScope] = React.useState(selectionScope);
  if (selectedScope !== selectionScope) {
    setSelectedScope(selectionScope);
    setSelectedIds(new Set());
    setIsBulkDeleteDialogOpen(false);
    if (moveMediaIds === null) setIsMoveToFolderDialogOpen(false);
  }

  // Build query params. Local React state name `pageSize` (admin-
  // internal) maps to canonical wire field `limit`.
  const queryParams: MediaParams = {
    page: page + 1,
    limit: pageSize,
    search: debouncedSearch || undefined,
    type: typeFilter === "all" ? undefined : typeFilter,
    folderId: activeFolderId,
    view: view ?? undefined,
    sortBy,
    sortOrder,
  };

  // TanStack Query: Fetch media
  const {
    data,
    isLoading,
    isFetching,
    isPlaceholderData,
    isSuccess,
    isError,
    error,
    refetch,
  } = useMedia(queryParams);

  // The Unused view lists its items only on its own list's word that the
  // usage record it read was complete, one build standing throughout the
  // read: never on the counts', another request read at another moment,
  // which a rebuild between the two would leave saying built over a list
  // read mid-rebuild. While the list loads, is asked again or stands in for
  // another page, and after it fails, it lists nothing, since an earlier
  // answer may no longer hold.
  const unusedPending =
    view === "unused" &&
    !(isSuccess && !isFetching && data.meta.usageRecorded === true);

  // A delete that can be undone, for one item or the selection.
  const { mutateAsync: deleteLater, isPending: isDeleting } =
    useDeleteMediaLater();
  const { mutateAsync: undoDelete } = useUndoMediaDelete();
  const { mutateAsync: replaceFile } = useReplaceMediaFile();
  const isBulkDeleting = isDeleting;

  // What the page last did, said once in a polite live region: a delete, its
  // Undo, a replaced file.
  const [announcement, setAnnouncement] = React.useState("");

  // TanStack Query: Update media
  const { mutateAsync: updateMediaAsync } = useUpdateMedia();

  // Handlers: Selection
  const handleSelectionChange = React.useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleClearSelection = React.useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Uploads: one queue for the drop target and the Upload button. Each upload
  // refreshes the media lists itself, so a finished batch only clears the
  // selection, whose items may have moved pages under the new files.
  const uploadQueue = useUploadQueue({
    onSettled: () => setSelectedIds(new Set()),
  });
  const fileDrop = useMediaFileDrop({
    disabled: !canUpload,
    // Into the folder on screen when the files arrive.
    onFiles: files => uploadQueue.add(files, activeFolderId),
  });
  // The library's root is the drop target, so react-dropzone's ref to it is
  // the element the details layout measures and focus returns within.
  const libraryRef = fileDrop.rootRef;
  const detailsLayout = useMediaDetailsLayout(libraryRef);

  // Handlers: Delete
  const handleDeleteItem = React.useCallback((media: Media) => {
    setMediaToDelete(media);
    setIsDeleteDialogOpen(true);
  }, []);

  // Brings back what a delete took, and says whether it could.
  const handleUndoDelete = React.useCallback(
    async (ids: readonly string[], label: string) => {
      try {
        const undone = await undoDelete(ids);
        if (undone.gone.length === 0) {
          setAnnouncement(`${label} restored.`);
          toast.success(`${label} restored`);
        } else {
          setAnnouncement(`Too late to undo: ${label} already deleted.`);
          toast.error("Too late to undo", {
            description:
              undone.restored.length > 0
                ? `${undone.gone.length} of them were already deleted.`
                : "It was already deleted.",
          });
        }
      } catch (error) {
        toast.error("Couldn't undo the delete", {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    },
    [undoDelete]
  );

  // Deletes the items, then offers Undo until the deadline the server set,
  // as one toast for however many there are. The time left is read from
  // that deadline, so a slow answer leaves less of it, and one arriving
  // after it offers no Undo at all.
  const deleteWithUndo = React.useCallback(
    async (ids: readonly string[], label: string) => {
      const pending = await deleteLater(ids);
      setSelectedIds(prev => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      // Undo takes back only what this delete marked: an item an earlier
      // delete marked stays as that delete left it, with its own Undo.
      // Offered until those items' own deadline, never the request's
      // earliest, which an item already waiting can make shorter or past.
      const own = pending.marked;
      const left =
        pending.markedDeleteAfter === null
          ? 0
          : Date.parse(pending.markedDeleteAfter) - Date.now();
      if (!(left > 0) || own.length === 0) {
        setAnnouncement(`${label} deleted.`);
        toast(`${label} deleted`);
        return;
      }
      const seconds = Math.max(1, Math.round(left / 1000));
      setAnnouncement(
        `${label} deleted. You can undo this for ${seconds} ${seconds === 1 ? "second" : "seconds"}.`
      );
      toast(`${label} deleted`, {
        duration: left,
        action: {
          label: "Undo",
          onClick: () => void handleUndoDelete(own, label),
        },
      });
    },
    [deleteLater, handleUndoDelete]
  );

  const handleConfirmDeleteItem = React.useCallback(async () => {
    if (!mediaToDelete) return;
    await deleteWithUndo(
      [mediaToDelete.id],
      `"${mediaToDelete.originalFilename}"`
    );
  }, [deleteWithUndo, mediaToDelete]);

  // A selection larger than one delete may name is refused before the
  // dialog opens: one request deletes the whole selection or none of it.
  const handleBulkDelete = React.useCallback(() => {
    if (selectedIds.size === 0) return;
    if (selectedIds.size > MEDIA_DELETE_LIMIT) {
      toast.error("Too many files to delete at once", {
        description: `Select at most ${MEDIA_DELETE_LIMIT.toLocaleString()} files to delete together. ${selectedIds.size.toLocaleString()} are selected.`,
      });
      return;
    }
    setIsBulkDeleteDialogOpen(true);
  }, [selectedIds]);

  const handleConfirmBulkDelete = React.useCallback(() => {
    const ids = Array.from(selectedIds);
    const label = `${ids.length} ${ids.length === 1 ? "file" : "files"}`;
    deleteWithUndo(ids, label)
      .catch((error: unknown) => {
        toast.error("Couldn't delete the files", {
          description: error instanceof Error ? error.message : undefined,
        });
      })
      .finally(() => setIsBulkDeleteDialogOpen(false));
  }, [selectedIds, deleteWithUndo]);

  // Replace: a new file under the same item, announced when it lands.
  const handleReplaceFile = React.useCallback(
    (media: Media, file: File) => {
      replaceFile({ mediaId: media.id, file })
        .then(() => {
          setAnnouncement(`Replaced the file of ${media.originalFilename}.`);
          toast.success("File replaced", {
            description: `${media.originalFilename} now shows ${file.name}.`,
          });
        })
        .catch((error: unknown) => {
          toast.error("Couldn't replace the file", {
            description: error instanceof Error ? error.message : undefined,
          });
        });
    },
    [replaceFile]
  );
  const mediaReplace = useMediaReplace(handleReplaceFile);

  // What the grid or list shows: nothing while the Unused view waits for the
  // usage record, which would otherwise name items content still uses.
  const shownMedia = unusedPending ? [] : (data?.data ?? []);

  // Handlers: Details
  const items = data?.data;
  const openIndex =
    openMediaId && items ? items.findIndex(m => m.id === openMediaId) : -1;
  const openMedia = items && openIndex >= 0 ? items[openIndex] : null;
  const { data: openMediaFolder } = useFolderById(openMedia?.folderId ?? null);
  // Where the open item is used, for its details.
  const openMediaUsage = useMediaUsageState(openMedia?.id ?? null);
  // An item at the top level has no folder; one in a folder shows its name
  // once it has arrived.
  const openMediaFolderName = openMedia?.folderId
    ? (openMediaFolder?.name ?? "…")
    : null;

  const handleOpenDetails = React.useCallback(
    (media: Media) => {
      if (!openMediaId && document.activeElement instanceof HTMLElement) {
        openerRef.current = document.activeElement;
      }
      setOpenMediaId(media.id);
    },
    [openMediaId]
  );

  const handleCloseDetails = React.useCallback(() => {
    setIsViewerOpen(false);
    if (openMediaId) setFocusReturnId(openMediaId);
    setOpenMediaId(null);
  }, [openMediaId]);

  // The open item left the list (deleted, moved out of this folder, or on
  // another page now): the panel closes rather than show a stale copy. Only
  // once the list has settled, so a refetch in flight closes nothing.
  React.useEffect(() => {
    if (openMediaId && items && !isPlaceholderData && openIndex < 0) {
      handleCloseDetails();
    }
  }, [openMediaId, items, isPlaceholderData, openIndex, handleCloseDetails]);

  // Focus back to the tile or row of the item that was on screen when the
  // panel closed, then to whatever opened it, then to the page title,
  // whichever still exists.
  React.useEffect(() => {
    if (!focusReturnId) return;
    setFocusReturnId(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (focusMediaEntry(libraryRef.current, focusReturnId)) return;
    if (opener?.isConnected) opener.focus();
    else headingRef.current?.focus();
    // `libraryRef` is react-dropzone's ref object, the same on every render.
  }, [focusReturnId, libraryRef]);

  // Escape closes the panel from anywhere in the library while it sits
  // beside the grid. A dialog or menu opened from the page is portaled out of
  // the library's element, so its own Escape never reaches this.
  const handleLibraryKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!openMediaId || detailsLayout !== "beside") return;
      if (
        !(event.target instanceof Node) ||
        !libraryRef.current?.contains(event.target)
      ) {
        return;
      }
      event.preventDefault();
      handleCloseDetails();
    },
    [openMediaId, detailsLayout, handleCloseDetails, libraryRef]
  );

  const handleSaveMedia: MediaSave = React.useCallback(
    (mediaId, updates) => updateMediaAsync({ mediaId, updates }),
    [updateMediaAsync]
  );

  const handleCopyUrl = React.useCallback((media: Media) => {
    void navigator.clipboard.writeText(copyableMediaUrl(media.url));
    toast.success("URL copied to clipboard");
  }, []);

  const handleMoveOne = React.useCallback((media: Media) => {
    setMoveMediaIds([media.id]);
    setIsMoveToFolderDialogOpen(true);
  }, []);

  // Handlers: Pagination
  const handlePageChange = React.useCallback(
    (newPage: number) => {
      setPage(newPage);
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [setPage]
  );

  // Handlers: Filters
  const handleSearchChange = React.useCallback((value: string) => {
    setSearch(value);
  }, []);

  const handleTypeFilterChange = React.useCallback(
    (value: string) => {
      setTypeFilter(value as MediaType | "all");
      resetPage(); // Reset to page 1 when filter changes
    },
    [resetPage]
  );

  const handleSortChange = React.useCallback(
    (value: string) => {
      // Narrow the "<field>-<order>" select value by comparison; the option
      // list is closed, so anything else is ignored rather than cast through.
      const [newSortBy, newSortOrder] = value.split("-");
      if (
        (newSortBy === "uploadedAt" ||
          newSortBy === "filename" ||
          newSortBy === "size") &&
        (newSortOrder === "asc" || newSortOrder === "desc")
      ) {
        setSortBy(newSortBy);
        setSortOrder(newSortOrder);
        resetPage(); // Reset to page 1 when ordering changes
      }
    },
    [resetPage]
  );

  // Handlers: Folders

  const handleDeleteFolderSuccess = React.useCallback(() => {
    if (deleteFolderId === activeFolderId) {
      setActiveFolderId(null);
      resetPage();
    }
  }, [deleteFolderId, activeFolderId, setActiveFolderId, resetPage]);

  const handleMoveToFolder = React.useCallback(() => {
    if (selectedIds.size === 0) return;
    setMoveMediaIds(null);
    setIsMoveToFolderDialogOpen(true);
  }, [selectedIds]);

  const handleDownload = React.useCallback(async (media: Media) => {
    if (!media.url) return;
    try {
      const response = await fetch(media.url);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = media.originalFilename || media.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch {
      window.open(adminMediaSrc(media.url), "_blank");
    }
  }, []);

  const handleToggleAll = React.useCallback(
    (selected: boolean) => {
      if (selected) {
        const allIdsOnPage = data?.data.map(m => m.id) || [];
        setSelectedIds(prev => {
          const next = new Set(prev);
          allIdsOnPage.forEach(id => next.add(id));
          return next;
        });
      } else {
        const allIdsOnPage = data?.data.map(m => m.id) || [];
        setSelectedIds(prev => {
          const next = new Set(prev);
          allIdsOnPage.forEach(id => next.delete(id));
          return next;
        });
      }
    },
    [data?.data]
  );
  const totalPages =
    data?.meta?.totalPages || (data?.data && data.data.length > 0 ? 1 : 0);
  const total = data?.meta?.total || 0;

  // Previous and next within the page on screen. Absent at either end
  // rather than wrapping round, which would hide that more pages exist.
  const goToPrevious =
    items && openIndex > 0
      ? () => setOpenMediaId(items[openIndex - 1].id)
      : undefined;
  const goToNext =
    items && openIndex >= 0 && openIndex < items.length - 1
      ? () => setOpenMediaId(items[openIndex + 1].id)
      : undefined;

  const emptyStateMessage = unusedPending
    ? unusedPendingMessage({
        isError,
        isFetching,
        hasAnswer: data !== undefined && !isPlaceholderData,
      })
    : emptyLibraryMessage({
        filtered: Boolean(debouncedSearch) || typeFilter !== "all",
        canUpload,
        view,
      });

  // Ticking tiles leads only to Delete and Move, so a person who may do
  // neither is offered no checkboxes.
  const selectionChange =
    canEdit || canDelete ? handleSelectionChange : undefined;

  // What the panel and the viewer share: the same item, the same saves and
  // the same actions, each write offered only to a person who may make it.
  const details = openMedia
    ? {
        media: openMedia,
        folderName: openMediaFolderName,
        readOnly: !canEdit,
        usage: openMediaUsage,
        onSave: handleSaveMedia,
        onPrevious: goToPrevious,
        onNext: goToNext,
        onCopyUrl: handleCopyUrl,
        onDownload: (media: Media) => void handleDownload(media),
        onMove: canEdit ? handleMoveOne : undefined,
        onReplace: canEdit ? mediaReplace.start : undefined,
        onDelete: canDelete ? handleDeleteItem : undefined,
      }
    : null;

  return (
    // The library's root, which takes a caller's className, and the drop
    // target for files from outside the page: a reader's is disabled, so it
    // takes no drop and shows no overlay. A column rather than the scroll
    // container: the page's main area scrolls, which is what lets the details
    // panel stick beside the grid.
    <div
      {...fileDrop.getRootProps({
        className: cn(
          "relative flex min-h-[calc(100vh-4rem)] min-w-0 flex-col",
          className
        ),
      })}
      // Beside the spread, not through it: with `noKeyboard`, react-dropzone
      // drops a root keydown handler it is handed.
      onKeyDown={handleLibraryKeyDown}
    >
      <Breadcrumbs
        items={[
          { label: "Dashboard", href: ROUTES.DASHBOARD, isDashboard: true },
          { label: "Media Library" },
        ]}
        className="mb-6"
      />

      <MediaLibraryToolbar
        total={total}
        inFolder={Boolean(activeFolderId)}
        viewNote={view ? VIEW_NOTES[view] : undefined}
        headingRef={headingRef}
        search={{
          value: search,
          onChange: handleSearchChange,
          isLoading: isFetching,
        }}
        typeFilter={{
          value: typeFilter,
          onChange: handleTypeFilterChange,
          allowedTypes,
        }}
        sort={{ value: `${sortBy}-${sortOrder}`, onChange: handleSortChange }}
        view={{
          // Until the person's view is known (only where the startup request
          // did not carry it), the toggle presses neither: the outline's shape
          // is the device's guess, not the person's view.
          mode: viewMode,
          listLikely: outlinedView === "list",
          onChange: setViewMode,
          hiddenColumns,
          onToggleColumn: toggleColumn,
        }}
        folderTree={{
          visible: isFolderTreeVisible,
          onToggle: () => setIsFolderTreeVisible(!isFolderTreeVisible),
        }}
        upload={{ allowed: canUpload, onUpload: fileDrop.open }}
      />

      {/* The chooser Upload opens; a reader has none. Upload is what a
            person and a screen reader meet, so the input itself is hidden
            from both, as the picker's is. */}
      {canUpload && (
        <input {...fileDrop.getInputProps()} aria-hidden="true" tabIndex={-1} />
      )}

      {/* The grid and, beside it, the open item's details. */}
      <div className="flex items-start gap-6">
        <div className="min-w-0 flex-1">
          {selectedIds.size > 0 && (
            <div className="mb-6">
              <MediaBulkActionBar
                selectedCount={selectedIds.size}
                onDelete={handleBulkDelete}
                onClear={handleClearSelection}
                isDeleting={isBulkDeleting}
                onMoveToFolder={handleMoveToFolder}
              />
            </div>
          )}

          {/* Inline folder navigation: breadcrumbs + the current level's
              folders. Always rendered (independent of the folder tree toggle)
              so drill-down navigation never moves. */}
          {(activeFolderId || hasFoldersToDisplay) && (
            <div className="mb-6">
              {activeFolderId && (
                <FolderBreadcrumbs
                  activeFolderId={activeFolderId}
                  onFolderSelect={setActiveFolderId}
                  className="mb-4"
                />
              )}
              <FolderCardsRow
                folders={foldersToDisplay ?? []}
                activeFolderId={activeFolderId}
                onFolderSelect={setActiveFolderId}
                onCreateSubfolder={parentId => {
                  setCreateFolderParentId(parentId);
                  setIsCreateFolderDialogOpen(true);
                }}
                onRenameFolder={folderId => {
                  setEditFolderId(folderId);
                  setIsEditFolderDialogOpen(true);
                }}
                onDeleteFolder={(folderId, folderName) => {
                  setDeleteFolderId(folderId);
                  setDeleteFolderName(folderName);
                  setIsDeleteFolderDialogOpen(true);
                }}
                openMenuId={openMenuId}
                onOpenMenuChange={setOpenMenuId}
              />
            </div>
          )}

          {/* Media Content - Grid or List view */}
          <div className="rounded-lg border border-border bg-card overflow-hidden">
            {viewMode === undefined ? (
              // Neither view until the person's is known, so Media never
              // draws one and then swaps to the other: the loading outline's
              // own items, in the shape the outline drew.
              <div
                aria-busy="true"
                data-media-view-pending=""
                className={outlinedView === "grid" ? "p-4 sm:p-6" : undefined}
              >
                <MediaItemsOutline view={outlinedView} />
              </div>
            ) : viewMode === "grid" ? (
              <>
                <div className="p-4 sm:p-6">
                  <MediaGrid
                    media={shownMedia}
                    isLoading={isLoading}
                    error={error}
                    selectedIds={selectedIds}
                    currentId={openMedia?.id ?? null}
                    onSelectionChange={selectionChange}
                    onItemClick={handleOpenDetails}
                    onEdit={handleOpenDetails}
                    onDelete={canDelete ? handleDeleteItem : undefined}
                    onCopyUrl={(url: string) => {
                      void navigator.clipboard.writeText(copyableMediaUrl(url));
                    }}
                    onDownload={(media: Media) => {
                      void handleDownload(media);
                    }}
                    onRetry={() => {
                      void refetch();
                    }}
                    emptyStateMessage={emptyStateMessage}
                  />
                </div>
                {/* Pagination for Grid View */}
                {!isLoading && !error && shownMedia.length > 0 && (
                  <Pagination
                    currentPage={page}
                    totalPages={totalPages}
                    // The result's total, so the summary counts the files
                    // rather than repeating the page count.
                    totalItems={total}
                    itemLabel="files"
                    pageSize={pageSize}
                    pageSizeOptions={[12, 24, 48, 96]}
                    showPageSizeSelector
                    // Held while the rows on screen stand in for a result still
                    // loading: their page count is the old result's, and a page
                    // picked from it could be one the new result doesn't have.
                    isLoading={isPlaceholderData}
                    onPageChange={handlePageChange}
                    onPageSizeChange={setPageSize}
                    // This page renders TWO pagers -- one per view -- and they
                    // are identical in every other prop, so the name is the only
                    // thing that tells a screen reader which list it moves.
                    // Rendered directly rather than handed to a table because a
                    // grid has no row-versus-card view to place one for; the list
                    // view's pager goes to the table below.
                    ariaLabel="Media grid pagination"
                  />
                )}
              </>
            ) : (
              <MediaListView
                media={shownMedia}
                isLoading={isLoading}
                error={error}
                selectedIds={selectedIds}
                hiddenColumns={hiddenColumns}
                onSelectionChange={selectionChange}
                onToggleAll={handleToggleAll}
                onItemClick={handleOpenDetails}
                onEdit={handleOpenDetails}
                onDelete={canDelete ? handleDeleteItem : undefined}
                onRetry={() => {
                  void refetch();
                }}
                emptyStateMessage={emptyStateMessage}
                // The list view is a table, so its pager goes to the table
                // rather than beside it. The grid branch above keeps its own,
                // because a grid has no row-versus-card view to place it for.
                pagination={
                  !isLoading && !error && shownMedia.length > 0
                    ? {
                        currentPage: page,
                        totalPages,
                        // Counted like the grid's pager above.
                        totalItems: total,
                        itemLabel: "files",
                        pageSize,
                        pageSizeOptions: [12, 24, 48, 96],
                        showPageSizeSelector: true,
                        // Held for the same reason as the grid's pager.
                        isLoading: isPlaceholderData,
                        onPageChange: handlePageChange,
                        onPageSizeChange: setPageSize,
                        // The other half of the pair above: same props, other
                        // view, so the name is what tells a screen reader
                        // which list it moves.
                        ariaLabel: "Media list pagination",
                      }
                    : undefined
                }
              />
            )}
          </div>
        </div>

        {details && detailsLayout === "beside" && (
          <MediaDetailsPanel
            {...details}
            layout="beside"
            onExpand={() => setIsViewerOpen(true)}
            onClose={handleCloseDetails}
          />
        )}
      </div>

      {/* Too narrow for the panel beside the grid: the same panel, over it. */}
      {details && detailsLayout === "over" && (
        <MediaDetailsPanel
          {...details}
          layout="over"
          onExpand={() => setIsViewerOpen(true)}
          onClose={handleCloseDetails}
        />
      )}

      {details && (
        <MediaViewer
          {...details}
          open={isViewerOpen}
          // Escape or the close button goes back to the panel, not out of it.
          onClose={() => setIsViewerOpen(false)}
        />
      )}

      {/* Media Delete Dialog (single item) */}
      <MediaDeleteDialog
        open={isDeleteDialogOpen}
        media={mediaToDelete}
        onOpenChange={open => {
          setIsDeleteDialogOpen(open);
          if (!open) setMediaToDelete(null);
        }}
        onConfirm={handleConfirmDeleteItem}
        isLoading={isDeleting}
      />

      {/* Bulk Delete Dialog */}
      <AlertDialog
        open={isBulkDeleteDialogOpen}
        onOpenChange={open => {
          if (!open) setIsBulkDeleteDialogOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {selectedIds.size}{" "}
              {selectedIds.size === 1 ? "file" : "files"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Anything using {selectedIds.size === 1 ? "it" : "them"} will show
              no image until another is chosen. You can undo this for a few
              seconds.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBulkDeleting}>
              Cancel
            </AlertDialogCancel>
            {/* The `-solid` emphasis fill, paired with an on-color ink that flips: `text-destructive-foreground` is white on the light fill and BLACK on the lighter dark-mode fill (6.90:1). One ink cannot clear 4.5:1 on both, which is why the token flips rather than the fill compensating. The LIGHT pairing is 3.84:1 and does NOT clear it: the fill takes the reference red, and that failure is recorded in packages/ui/src/styles/contrast/accepted.ts rather than fixed here. */}
            <AlertDialogAction
              onClick={handleConfirmBulkDelete}
              disabled={isBulkDeleting}
              variant="destructive"
            >
              {isBulkDeleting ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Create Folder Dialog */}
      <CreateFolderDialog
        open={isCreateFolderDialogOpen}
        onOpenChange={setIsCreateFolderDialogOpen}
        parentId={createFolderParentId}
        onSuccess={() => {
          void refetch();
        }}
      />

      {/* Edit Folder Dialog */}
      <EditFolderDialog
        open={isEditFolderDialogOpen}
        onOpenChange={setIsEditFolderDialogOpen}
        folderId={editFolderId}
        onSuccess={() => {
          setIsEditFolderDialogOpen(false);
        }}
      />

      {/* Delete Folder Dialog */}
      <DeleteFolderDialog
        open={isDeleteFolderDialogOpen}
        onOpenChange={setIsDeleteFolderDialogOpen}
        folderId={deleteFolderId}
        folderName={deleteFolderName}
        onSuccess={handleDeleteFolderSuccess}
      />

      {/* Move to Folder Dialog: one item from the details panel, or the bulk
          selection. Only a bulk move clears the selection. */}
      <MoveToFolderDialog
        open={isMoveToFolderDialogOpen}
        onOpenChange={setIsMoveToFolderDialogOpen}
        mediaIds={moveMediaIds ?? Array.from(selectedIds)}
        currentFolderId={activeFolderId}
        onSuccess={() => {
          void refetch();
          if (moveMediaIds === null) setSelectedIds(new Set());
        }}
      />

      {fileDrop.isDragActive && (
        <MediaDropOverlay
          destination={
            activeFolderId
              ? (activeFolderName ?? "this folder")
              : "Media Library"
          }
          description={fileDrop.description}
        />
      )}

      {canEdit && mediaReplace.element}

      <LazyUploadTray
        queue={uploadQueue}
        placement="floating"
        returnFocusRef={headingRef}
        // An uploaded image's row offers its alt text to whoever may edit it.
        onSaveMedia={canEdit ? handleSaveMedia : undefined}
      />

      {/* Deletes, their Undo and replaced files, said once each. After the
          upload tray, whose own region reports uploads. */}
      <div
        role="status"
        aria-live="polite"
        className="sr-only"
        data-testid="media-library-announcer"
      >
        {announcement}
      </div>
    </div>
  );
}
