"use client";

/**
 * Asked before AI access is set to Full, the one level that lets agents
 * change what is live. Focus opens on Cancel, and for a moment after the
 * dialog opens the confirm answers nothing and no press of the mouse moves
 * the focus. So neither a key held down nor the second click of a double click
 * on Full can confirm what was not read, or leave the next key press to the
 * confirm.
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
    // Wherever the second click lands, on the dialog or beside it.
    const keepFocus = (event: MouseEvent): void => event.preventDefault();
    const letFocusMove = (): void =>
      document.removeEventListener("mousedown", keepFocus, true);
    document.addEventListener("mousedown", keepFocus, true);
    const timer = setTimeout(() => {
      answers.current = true;
      letFocusMove();
    }, CONFIRM_ANSWERS_AFTER_MS);
    return () => {
      clearTimeout(timer);
      letFocusMove();
    };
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
