"use client";

/**
 * A question with its Cancel and its confirm, for a change that is made only
 * after reading what it does. Focus opens on Cancel. The confirm is a plain
 * button rather than the alert dialog's own action, which would close the
 * question before the answer arrived: it stays open while the change is being
 * made, and a refusal is said inside it.
 *
 * @module components/shared/confirm-question
 */
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

export interface ConfirmQuestionProps {
  title: string;
  /** What the change does, said before it is confirmed. */
  children: ReactNode;
  /** How what it says is set, where it is more than one line of text. */
  bodyClassName?: string | undefined;
  confirm: string;
  /** What the confirm says while the change is being made. */
  confirming?: string;
  /** Red only for a change that takes something away. */
  variant?: "primary" | "destructive";
  /** Why the change was not made, if the last attempt was refused. */
  error?: string | undefined;
  /** Stands under the refusal, such as a way to ask again. */
  after?: ReactNode;
  busy?: boolean;
  /** Whether it may be confirmed yet. */
  ready?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  /** Gives focus back to where the question was asked, as it closes. */
  returnFocus: () => void;
}

export function ConfirmQuestion({
  title,
  children,
  bodyClassName,
  confirm,
  confirming,
  variant = "primary",
  error,
  after,
  busy = false,
  ready = true,
  onConfirm,
  onClose,
  returnFocus,
}: ConfirmQuestionProps): JSX.Element {
  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className={bodyClassName}>{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
        {after}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant={variant}
            disabled={busy || !ready}
            onClick={onConfirm}
          >
            {busy ? confirming : confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
