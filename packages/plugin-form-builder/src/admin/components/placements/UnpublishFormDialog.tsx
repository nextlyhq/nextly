"use client";

/**
 * The question before a placed form leaves the site: moving a live form to
 * Draft or Closed while pages show it. It names the pages and says what they
 * will show, and lets the author go ahead; it never stops them.
 *
 * @module admin/components/placements/UnpublishFormDialog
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
import type { JSX } from "react";

import { setCount, whereItIs, type FormPlacements } from "./form-placements";

/** What the pages showing a placed form show once it leaves the site, by where it goes. */
const WHAT_PAGES_SHOW = {
  // Placed on pages only: those pages, by name.
  pages: {
    closed:
      "Once it's closed, those pages show its closed message in place of the form.",
    draft: "While it's a draft, those pages show nothing where the form was.",
    deleted:
      "Once it's deleted, those pages show nothing where the form was until you remove it from them.",
  },
  // In a header & footer too: every page the set wraps, which no name lists.
  sets: {
    closed:
      "Once it's closed, every page showing it shows its closed message in place of the form.",
    draft:
      "While it's a draft, every page showing it shows nothing where the form was.",
    deleted:
      "Once it's deleted, every page showing it shows nothing where the form was until you remove it where it's placed.",
  },
} as const;

/** What a placed form's pages show once it leaves the site, by where it goes. */
export function whatPagesShow(
  target: "draft" | "closed" | "deleted",
  placements: FormPlacements
): string {
  return WHAT_PAGES_SHOW[setCount(placements) > 0 ? "sets" : "pages"][target];
}

export interface UnpublishFormDialogProps {
  /** The status the author picked, while the question is open. */
  target: "draft" | "closed" | undefined;
  placements: FormPlacements | undefined;
  onCancel: () => void;
  onConfirm: (target: "draft" | "closed") => void;
}

export function UnpublishFormDialog({
  target,
  placements,
  onCancel,
  onConfirm,
}: UnpublishFormDialogProps): JSX.Element {
  return (
    <AlertDialog
      open={target !== undefined && placements !== undefined}
      onOpenChange={open => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {target === "closed"
              ? "Close this form?"
              : "Move this form to draft?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {placements === undefined
              ? ""
              : `${whereItIs(placements)} ${whatPagesShow(target ?? "draft", placements)}`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it live</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (target !== undefined) onConfirm(target);
            }}
          >
            {target === "closed" ? "Close form" : "Move to draft"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
