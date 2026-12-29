"use client";

/**
 * Asked before AI access is set to Full, the one level that lets agents
 * change what is live. Focus opens on Cancel, and the confirm answers only
 * after a moment (`useAnswersAfterAMoment`).
 *
 * @module components/features/ai-access/FullAccessDialog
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
import type { JSX } from "react";

import { AI_ACCESS_WORDS } from "./ai-access-words";
import { useAnswersAfterAMoment } from "./useAnswersAfterAMoment";

export interface FullAccessDialogProps {
  onConfirm: () => void;
  onClose: () => void;
  /** Gives focus back to the control that opened it, as it closes. */
  returnFocus: () => void;
}

export function FullAccessDialog({
  onConfirm,
  onClose,
  returnFocus,
}: FullAccessDialogProps): JSX.Element {
  const mayAnswer = useAnswersAfterAMoment();

  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{AI_ACCESS_WORDS.fullTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {AI_ACCESS_WORDS.fullBody}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{AI_ACCESS_WORDS.cancel}</AlertDialogCancel>
          <Button
            type="button"
            onClick={() => {
              if (mayAnswer()) onConfirm();
            }}
          >
            {AI_ACCESS_WORDS.fullConfirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
