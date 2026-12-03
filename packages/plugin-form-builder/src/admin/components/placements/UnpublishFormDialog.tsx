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

import { whereItIs, type FormPlacements } from "./form-placements";

/** What a placed form's pages show once it leaves the site, by where it goes. */
export function whatPagesShow(target: "draft" | "closed" | "deleted"): string {
  switch (target) {
    case "closed":
      return "Once it's closed, those pages show its closed message in place of the form.";
    case "draft":
      return "While it's a draft, those pages show nothing where the form was.";
    default:
      return "Once it's deleted, those pages show nothing where the form was until you remove it from them.";
  }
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
            {placements === undefined ? "" : whereItIs(placements)}{" "}
            {whatPagesShow(target ?? "draft")}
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
