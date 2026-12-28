"use client";

/**
 * Asked before AI access is set to Full, the one level that lets agents
 * change what is live. Focus opens on Cancel, and the confirm answers nothing
 * for a moment after the dialog opens, so neither a key held down nor the
 * second click of a double click on Full can confirm what was not read.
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
import { useEffect, useRef, type JSX } from "react";

import { AI_ACCESS_WORDS } from "./ai-access-words";

/** Longer than the second click of a double click takes to follow the first. */
export const CONFIRM_ANSWERS_AFTER_MS = 600;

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
  const answers = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      answers.current = true;
    }, CONFIRM_ANSWERS_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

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
              if (answers.current) onConfirm();
            }}
          >
            {AI_ACCESS_WORDS.fullConfirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
