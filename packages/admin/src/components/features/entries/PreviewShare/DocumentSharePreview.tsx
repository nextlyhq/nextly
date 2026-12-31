"use client";

/**
 * The document's share popover, for a view drawn inside its editor that
 * offers "Share preview link…" in a control of its own (the page editor's
 * Preview arrow): the same popover, links and rules as the entry page's own
 * share, for the same document.
 *
 * Offered exactly where the editor's own "Share preview link…" is: a saved
 * document whose language is known, to someone who may change it. Elsewhere
 * `useCanSharePreview()` answers false and `DocumentSharePreview` draws its
 * anchor alone.
 *
 * @module components/features/entries/PreviewShare/DocumentSharePreview
 */
import type { JSX, ReactNode } from "react";

import { useDocumentShareTarget } from "../EntryForm/EntryFormContext";

import { SharePreviewPopover } from "./SharePreviewPopover";

/** Whether the surrounding document's editor offers to share a preview link. */
export function useCanSharePreview(): boolean {
  return useDocumentShareTarget() !== null;
}

export interface DocumentSharePreviewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * What the popover hangs from: one element that stays on screen while it
   * is open, as a menu's own trigger does once the menu closes.
   */
  children: ReactNode;
}

/**
 * The share popover for the document being edited, hanging from `children`;
 * `children` alone where nothing may be shared.
 */
export function DocumentSharePreview({
  open,
  onOpenChange,
  children,
}: DocumentSharePreviewProps): JSX.Element {
  const document = useDocumentShareTarget();
  if (document === null) return <>{children}</>;
  return (
    <SharePreviewPopover
      document={document}
      open={open}
      onOpenChange={onOpenChange}
    >
      {children}
    </SharePreviewPopover>
  );
}
