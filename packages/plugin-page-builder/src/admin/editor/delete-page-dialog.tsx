"use client";

/**
 * Deleting a page asks first, naming the page: the one question for every
 * place the editor deletes a page from, the Pages panel's rows and the
 * editor's own ⋯ ("Delete page…").
 *
 * @module admin/editor/delete-page-dialog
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
} from "@nextlyhq/ui";
import type * as React from "react";

/** The question's confirming press, which the ⋯ row says with an ellipsis. */
export const DELETE_PAGE = "Delete page";

export function DeletePageDialog({
  title,
  onCancel,
  onConfirm,
}: {
  /** The page asked about, by its title; null while nothing is asked. */
  title: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  return (
    <AlertDialog
      open={title !== null}
      onOpenChange={open => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete “{title?.trim() || "Untitled"}”?
          </AlertDialogTitle>
          <AlertDialogDescription>
            The page and its content are deleted. This can&rsquo;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* The dialog's own destructive action, whose colours are the pair
              the admin keeps readable for deletes. */}
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {DELETE_PAGE}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
