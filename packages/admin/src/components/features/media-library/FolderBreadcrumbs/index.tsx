import type { JSX } from "react";

import { Folder as FolderIcon } from "@admin/components/icons";
import { Breadcrumbs, type BreadcrumbItem } from "@admin/components/shared";
import { useFolderPath } from "@admin/hooks/queries/useMedia";
import { cn } from "@admin/lib/utils";

export interface FolderBreadcrumbsProps {
  activeFolderId: string | null;
  onFolderSelect: (folderId: string | null) => void;
  className?: string;
  /**
   * Whether to show the root "All Media" breadcrumb
   * @default true
   */
  showRoot?: boolean;
}

/**
 * FolderBreadcrumbs Component
 *
 * Specialized breadcrumb navigation for the Media Library folder structure.
 * Utilizes the shared Breadcrumbs component for unified styling and interactivity.
 */
export function FolderBreadcrumbs({
  activeFolderId,
  onFolderSelect,
  className,
  showRoot = true,
}: FolderBreadcrumbsProps): JSX.Element {
  // The folders down to this one, from their own records rather than the
  // folder's contents, which would also bring a page of its files. Drawn once
  // the whole trail is known, never a part of it.
  const breadcrumbs = useFolderPath(activeFolderId).trail ?? [];

  const items: BreadcrumbItem[] = [];

  if (showRoot) {
    items.push({
      label: "All Media",
      onClick: () => onFolderSelect(null),
      icon: <FolderIcon className="h-3.5 w-3.5" />,
      // We don't set isDashboard here because we want the FolderIcon,
      // but we want the same styling.
    });
  }

  breadcrumbs.forEach(crumb => {
    items.push({
      label: crumb.name,
      onClick: () => onFolderSelect(crumb.id),
    });
  });

  // A path through the folders on screen, not the page's place: drawn here,
  // in the library or the picker, rather than in the top bar.
  return (
    <Breadcrumbs
      items={items}
      className={cn("mb-0", className)}
      placement="inline"
    />
  );
}
