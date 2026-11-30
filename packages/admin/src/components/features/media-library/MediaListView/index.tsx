"use client";

/**
 * MediaListView Component
 *
 * Table-based list view for the Media Library. Shows media files in rows
 * with sortable columns: thumbnail, filename, type, size, dimensions, date.
 *
 * Shares the same props as MediaGrid so the parent can swap between views.
 */

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
} from "@nextlyhq/ui";
import type { JSX } from "react";
import { useMemo, useState } from "react";

import {
  AlertTriangle,
  Folder,
  FileImage,
  FileVideo,
  FileAudio,
  FileText,
  File,
  Pencil,
  Trash2,
  Copy,
  Download,
} from "@admin/components/icons";
import type { PaginationProps } from "@admin/components/shared/pagination/types";
import { DataTableView } from "@admin/components/ui/table/data-table";
import type {
  DataTableSelection,
  NextlyColumn,
  RowAction,
} from "@admin/components/ui/table/data-table";
import { DEFAULT_MEDIA_SKELETON_COUNT } from "@admin/constants/media";
import {
  formatFileSize,
  formatUploadedDate,
  getMediaType,
  mediaImageSrc,
} from "@admin/lib/media-utils";
import { cn } from "@admin/lib/utils";
import type { Media } from "@admin/types/media";

import { isOnFirstScreen, MediaPicture } from "../MediaCard/MediaPicture";

/**
 * A row's picture, as the grid's tiles draw theirs: it arrives as
 * `MediaPicture` shows it, and a picture that cannot be loaded gives way to
 * its type's icon, so the box is never left empty.
 */
function RowPicture({
  item,
  eager,
}: {
  item: Media;
  eager: boolean;
}): JSX.Element {
  const [failed, setFailed] = useState(false);
  if (failed) return <MediaTypeIcon mimeType={item.mimeType} />;
  return (
    <MediaPicture
      src={mediaImageSrc(item, { purpose: "tile" })}
      alt={item.altText || item.originalFilename}
      eager={eager}
      onError={() => setFailed(true)}
      className="block max-h-full max-w-full object-contain"
    />
  );
}

// Re-use the same props interface as MediaGrid for easy swap
interface MediaListViewProps {
  media: Media[];
  isLoading?: boolean;
  error?: Error | null;
  selectedIds?: Set<string>;
  onSelectionChange?: (id: string) => void;
  onToggleAll?: (selected: boolean) => void;
  onItemClick?: (media: Media) => void;
  onEdit?: (media: Media) => void;
  onDelete?: (media: Media) => void;
  onCopyUrl?: (url: string) => void;
  onDownload?: (media: Media) => void;
  onRetry?: () => void;
  hiddenColumns?: Set<string>;
  className?: string;
  emptyStateMessage?: string;
  /**
   * This list's pagination, forwarded to the table as data.
   *
   * Taken as a prop rather than owned here because the page owns the state, and
   * handed to the table rather than rendered because the table is the only
   * thing that knows whether the row or the card view is showing, and so the
   * only thing that can place a pager for it.
   */
  pagination?: PaginationProps;
}

// Get the right icon for a media type
function MediaTypeIcon({
  mimeType,
  className,
}: {
  mimeType: string;
  className?: string;
}) {
  const type = getMediaType(mimeType);
  switch (type) {
    case "image":
      return <FileImage className={cn("h-4 w-4", className)} />;
    case "video":
      return <FileVideo className={cn("h-4 w-4", className)} />;
    case "audio":
      return <FileAudio className={cn("h-4 w-4", className)} />;
    case "document":
      return <FileText className={cn("h-4 w-4", className)} />;
    default:
      return <File className={cn("h-4 w-4", className)} />;
  }
}

// Format dimensions string
function formatDimensions(
  width?: number | null,
  height?: number | null
): string {
  if (width && height) return `${width} x ${height}`;
  return "-";
}

export function MediaListView({
  media,
  isLoading = false,
  error = null,
  selectedIds = new Set(),
  hiddenColumns = new Set(),
  onSelectionChange,
  onToggleAll,
  onItemClick,
  onEdit,
  onDelete,
  onCopyUrl,
  onDownload,
  onRetry,
  className = "",
  emptyStateMessage,
  pagination,
}: MediaListViewProps): JSX.Element {
  // The rows on the first screen, whose pictures load at once; the rest
  // load lazily, as the grid's tiles do.
  const firstScreenIds = useMemo(
    () =>
      new Set(
        media.filter((_, index) => isOnFirstScreen(index)).map(item => item.id)
      ),
    [media]
  );

  const columns = useMemo<NextlyColumn<Media>[]>(() => {
    const allColumns: NextlyColumn<Media>[] = [
      {
        name: "originalFilename",
        header: "NAME",
        cell: ({ row: item }) => {
          const type = getMediaType(item.mimeType);
          const isImage = type === "image";
          return (
            <div className="flex items-center gap-3">
              {/* The tile's backdrop, at the box's final size, holds the
                  place while the picture downloads. */}
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
                {/* The grid's tiles choose their image, and show it as it
                    arrives, the same way. */}
                {isImage && (item.thumbnailUrl || item.url) ? (
                  <RowPicture item={item} eager={firstScreenIds.has(item.id)} />
                ) : (
                  <MediaTypeIcon mimeType={item.mimeType} />
                )}
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">
                  {item.originalFilename}
                </span>
                {item.altText && (
                  <span className="truncate text-xs text-muted-foreground">
                    {item.altText}
                  </span>
                )}
              </div>
            </div>
          );
        },
      },
      {
        name: "mimeType",
        header: "TYPE",
        align: "center",
        cell: ({ row: item }) => (
          <Badge
            variant="default"
            className="rounded-sm border border-border bg-muted px-2.5 py-0.5 text-xs font-semibold uppercase tracking-tight text-foreground"
          >
            {getMediaType(item.mimeType)}
          </Badge>
        ),
      },
      {
        name: "size",
        header: "SIZE",
        align: "right",
        cell: ({ value }) => (
          <span className="text-sm text-muted-foreground">
            {formatFileSize(Number(value))}
          </span>
        ),
      },
      {
        name: "width",
        header: "DIMENSIONS",
        hideOnMobile: true,
        align: "right",
        cell: ({ row: item }) => (
          <span className="text-sm text-muted-foreground">
            {formatDimensions(item.width, item.height)}
          </span>
        ),
      },
      {
        name: "uploadedAt",
        header: "UPLOADED",
        hideOnMobile: true,
        align: "right",
        cell: ({ value }) => (
          <span className="text-sm text-muted-foreground">
            {formatUploadedDate(value as string | Date)}
          </span>
        ),
      },
    ];

    return allColumns.map(col => ({
      ...col,
      hidden: hiddenColumns.has(col.name),
    }));
  }, [hiddenColumns, firstScreenIds]);

  const selection = useMemo<DataTableSelection<Media> | undefined>(() => {
    if (!onSelectionChange) return undefined;
    return {
      selectedIds: Array.from(selectedIds),
      onToggle: item => onSelectionChange(item.id),
      onToggleAll: (_rows, allSelected) => onToggleAll?.(!allSelected),
    };
  }, [selectedIds, onSelectionChange, onToggleAll]);

  // Per-row action menu (edit / copy URL / download / delete). Each action is
  // included only when its callback is provided, so the migration no longer
  // silently drops the media list's interaction handlers.
  const rowActions = useMemo<
    ((media: Media) => RowAction<Media>[]) | undefined
  >(() => {
    if (!onEdit && !onCopyUrl && !onDownload && !onDelete) return undefined;
    return () => {
      const actions: RowAction<Media>[] = [];
      if (onEdit) {
        actions.push({
          id: "edit",
          label: "Edit",
          icon: <Pencil className="h-4 w-4" />,
          onSelect: onEdit,
        });
      }
      if (onCopyUrl) {
        actions.push({
          id: "copy-url",
          label: "Copy URL",
          icon: <Copy className="h-4 w-4" />,
          onSelect: media => onCopyUrl(media.url),
        });
      }
      if (onDownload) {
        actions.push({
          id: "download",
          label: "Download",
          icon: <Download className="h-4 w-4" />,
          onSelect: onDownload,
        });
      }
      if (onDelete) {
        actions.push({
          id: "delete",
          label: "Delete",
          icon: <Trash2 className="h-4 w-4" />,
          destructive: true,
          onSelect: onDelete,
        });
      }
      return actions;
    };
  }, [onEdit, onCopyUrl, onDownload, onDelete]);

  // Loading state
  if (isLoading) {
    return (
      <div
        className={cn("space-y-2", className)}
        aria-busy="true"
        aria-label="Loading media files"
      >
        {Array.from({ length: DEFAULT_MEDIA_SKELETON_COUNT }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 p-3 rounded-md  border border-border animate-pulse"
          >
            <div className="w-10 h-10 rounded-md bg-muted" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3.5 w-48 bg-muted rounded-sm" />
              <div className="h-3 w-24 bg-muted rounded-sm" />
            </div>
            <div className="h-3 w-16 bg-muted rounded-sm" />
            <div className="h-3 w-20 bg-muted rounded-sm" />
          </div>
        ))}
      </div>
    );
  }

  // Error state (same as MediaGrid for consistency)
  if (error) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTriangle className="h-4 w-4" />
        <AlertTitle>Failed to load media files</AlertTitle>
        <AlertDescription className="flex flex-col gap-3">
          <p>
            {error.message || "An error occurred while fetching media files."}
          </p>
          {onRetry && (
            <div>
              <Button variant="outline" size="md" onClick={onRetry}>
                Retry
              </Button>
            </div>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  // Empty state (same as MediaGrid for consistency)
  if (!media || media.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center py-16 px-4 text-center"
        role="status"
        aria-label="No media files"
      >
        <Folder className="w-16 h-16 text-muted-foreground mb-6" />
        <h2 className="text-xl font-semibold text-foreground mb-2">
          No media files found
        </h2>
        <p className="text-sm text-muted-foreground max-w-md">
          {emptyStateMessage ??
            "Upload new media files using the upload area above to get started."}
        </p>
      </div>
    );
  }

  return (
    <DataTableView<Media>
      columns={columns}
      rows={media}
      selection={selection}
      onRowClick={onItemClick ?? onEdit}
      rowActions={rowActions}
      primaryColumn="originalFilename"
      bordered={false}
      registryKey="media"
      ariaLabel="Media files table"
      emptyMessage={emptyStateMessage}
      className={className}
      pagination={pagination}
    />
  );
}
