import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
} from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { AlertTriangle } from "@admin/components/icons";
import { cn } from "@admin/lib/utils";

import { MAX_VISIBLE_USERS, MAX_USER_LIST_HEIGHT } from "./constants";

/**
 * Item to be deleted
 */
export interface DeleteItem {
  id: string;
  name: string;
  /** Secondary text (e.g., email for users, slug for singles) */
  secondary?: string;
}

/**
 * BulkDeleteDialog Component Props
 */
export interface BulkDeleteDialogProps {
  /**
   * Whether dialog is open
   */
  open: boolean;

  /**
   * Callback when dialog should close
   * @param open - New open state (always false for close)
   */
  onOpenChange: (open: boolean) => void;

  /**
   * Items to delete (generic format)
   */
  items?: DeleteItem[];

  /**
   * Selected users to delete
   * @deprecated Use `items` instead. Kept for backward compatibility.
   */
  users?: Array<{
    id: string;
    name: string;
    email: string;
  }>;

  /**
   * Callback when confirmed
   */
  onConfirm: () => void;

  /**
   * Whether operation is in progress
   * @default false
   */
  isLoading?: boolean;

  /**
   * Error message to display (when operation fails)
   */
  error?: string;

  /**
   * Additional CSS classes
   */
  className?: string;

  /**
   * Entity type label (singular form, e.g., "User", "Single", "Entry")
   * @default "User"
   */
  entityType?: string;

  /**
   * Entity type label (plural form, e.g., "Users", "Singles", "Entries")
   * @default "Users"
   */
  entityTypePlural?: string;

  /**
   * Custom description text for the dialog
   * If not provided, a default description will be used based on entityType
   */
  description?: string;

  /**
   * More the delete takes with it, shown below the items and before the
   * confirm, such as what plugins hold for a collection being deleted.
   */
  children?: ReactNode;

  /**
   * Hold the confirm, without the loading state: while what `children` show
   * is still being asked for.
   * @default false
   */
  confirmDisabled?: boolean;

  /**
   * Name every item, in the list's own scroll, rather than the first few and
   * a count: for a selection that may hold items on no page in view.
   * @default false
   */
  listEvery?: boolean;
}

/**
 * BulkDeleteDialog Component
 *
 * Generic confirmation dialog for bulk deletion (destructive action).
 * Can be used for deleting users, singles, entries, or any other entity type.
 *
 * ## Features
 * - Red/destructive styling (danger)
 * - Warning icon and message
 * - Alert box: "This is a destructive action and cannot be reversed"
 * - Lists items to be deleted (name + optional secondary text, max 5 unless
 *   `listEvery`)
 * - Cannot be undone warning
 * - Loading state during operation
 * - Customizable entity type labels
 *
 * ## Design System
 * - Dialog: Medium size (512px)
 * - Title: Red color (destructive)
 * - Alert: Red background (destructive variant)
 * - Button: Red (destructive variant)
 *
 * ## Accessibility
 * - ARIA describedby for description
 * - Focus trapped in dialog
 * - Keyboard: Escape closes, Tab navigates, Enter confirms
 * - Clear warning about destructive nature
 * - Disabled state prevents double-submission
 *
 * ## States
 * - Open: Dialog visible with warning
 * - Loading: Buttons disabled, spinner shown
 * - Closed: Dialog hidden
 *
 * @example
 * ```tsx
 * // For users (default)
 * <BulkDeleteDialog
 *   open={showDialog}
 *   onOpenChange={setShowDialog}
 *   items={selectedUsers.map(u => ({ id: u.id, name: u.name, secondary: u.email }))}
 *   onConfirm={handleConfirm}
 *   isLoading={isDeleting}
 * />
 *
 * // For singles
 * <BulkDeleteDialog
 *   open={showDialog}
 *   onOpenChange={setShowDialog}
 *   items={[{ id: single.id, name: single.label, secondary: single.slug }]}
 *   entityType="Single"
 *   entityTypePlural="Singles"
 *   onConfirm={handleConfirm}
 *   isLoading={isDeleting}
 * />
 * ```
 */
export function BulkDeleteDialog({
  open,
  onOpenChange,
  items,
  users,
  onConfirm,
  isLoading = false,
  error,
  className,
  entityType = "User",
  entityTypePlural = "Users",
  description,
  children,
  confirmDisabled = false,
  listEvery = false,
}: BulkDeleteDialogProps): JSX.Element {
  // Support both new `items` prop and deprecated `users` prop for backward compatibility
  const normalizedItems: DeleteItem[] =
    items ??
    users?.map(u => ({ id: u.id, name: u.name, secondary: u.email })) ??
    [];

  const visibleItems = listEvery
    ? normalizedItems
    : normalizedItems.slice(0, MAX_VISIBLE_USERS);
  const remainingCount = normalizedItems.length - visibleItems.length;
  const count = normalizedItems.length;
  const entityLabel = count === 1 ? entityType : entityTypePlural;
  const entityLabelLower = entityLabel.toLowerCase();

  const defaultDescription = `Are you sure you want to delete the selected ${entityLabelLower}? This action cannot be undone.`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby="bulk-delete-description"
        className={cn("sm:max-w-[512px]", className)}
      >
        <DialogHeader>
          <DialogTitle
            id="bulk-delete-title"
            className="flex items-center gap-2 text-destructive"
          >
            <AlertTriangle className="h-5 w-5" />
            Delete {count} {entityLabel}?
          </DialogTitle>
          <DialogDescription id="bulk-delete-description">
            {description ?? defaultDescription}
          </DialogDescription>
        </DialogHeader>

        {/* Warning alert */}
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            This is a destructive action and cannot be reversed.
          </AlertDescription>
        </Alert>

        {/* Error alert */}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Item list (max 5 shown, unless every item is asked for) */}
        <div
          role="list"
          aria-label={`${entityTypePlural} to be deleted`}
          className="space-y-2 overflow-y-auto"
          style={{ maxHeight: `${MAX_USER_LIST_HEIGHT}px` }}
          tabIndex={0}
        >
          <p className="text-sm font-medium">
            {entityTypePlural} to be deleted:
          </p>
          {visibleItems.map(item => (
            <div key={item.id} role="listitem" className="text-sm">
              • <span className="font-medium">{item.name}</span>
              {item.secondary && ` (${item.secondary})`}
            </div>
          ))}
          {remainingCount > 0 && (
            <p className="text-sm text-muted-foreground">
              ...and {remainingCount} more
            </p>
          )}
        </div>

        {children}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            disabled={isLoading || confirmDisabled}
          >
            {isLoading && <Spinner size="md" className="mr-2" />}
            Delete {count} {entityLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
