"use client";

import type { JSX } from "react";

import {
  EDITOR_CLAIM_HOLD_MS,
  useHeldReveal,
} from "@admin/components/shared/loading-frame/delayed-reveal";
import { Skeleton } from "@admin/components/ui";

import {
  useEntryDetailsRead,
  type EntryDetailsTarget,
} from "./entry-details-read";
import { DocumentPanel, type DocumentPanelProps } from "./panels";

// What the document panel says, for both editors: its sections in order. The
// frame it is drawn in, docked, floating or a sheet, is `DocumentSidePanel`'s.

/**
 * The document panel's own props, so a section the panel learns to draw
 * reaches it through here without a second list of props to keep in step,
 * and whether it is drawn at all.
 */
export type EntryFormSidebarProps = Omit<
  DocumentPanelProps,
  "hasStatus" | "details"
> & {
  /**
   * The document whose details (who made and changed it) the panel shows.
   * Read only while the panel is drawn, so a panel its author folded, or a
   * document view covering the form, costs no request.
   */
  detailsOf?: EntryDetailsTarget;
  /** Whether sidebar should be hidden (embedded mode or rail collapsed). */
  hidden?: boolean;
  /** Whether this collection has Draft/Published status enabled, which the
   *  Status and Publishing sections and the language section read. */
  hasStatus?: boolean;
  /**
   * Whether what the editor waits on before it is drawn is still out, the
   * reads its plugins' parts declare (`startupReads`) among it. A plugin's
   * section draws nothing until its read answers, so drawn before then it
   * lands above the sections under it and pushes them down.
   */
  partsReading?: boolean;
};

export function EntryFormSidebar({
  hidden = false,
  hasStatus = false,
  detailsOf,
  partsReading = false,
  ...panel
}: EntryFormSidebarProps): JSX.Element | null {
  const read = useEntryDetailsRead(hidden ? undefined : detailsOf);
  const details = read.details;
  // The panel's sections are drawn together, once its plugins' sections and
  // who made and changed the document are known, so none lands above or
  // beside one already drawn and moves it. For as long as the editor waits
  // on a colleague's claim at most, once for each document; past that the
  // sections are drawn and a late one lands as it would have.
  const holding = useHeldReveal(
    !hidden && (partsReading || !read.settled),
    EDITOR_CLAIM_HOLD_MS,
    detailsOf === undefined
      ? ""
      : `${detailsOf.scope ?? "collection"}:${detailsOf.collectionSlug}/${detailsOf.entryId ?? ""}`
  );
  if (hidden) return null;
  if (holding) return <HeldPanel />;

  return (
    <div className="flex flex-col bg-background">
      <DocumentPanel
        hasStatus={hasStatus}
        {...panel}
        {...(details === undefined ? {} : { details })}
      />
    </div>
  );
}

/**
 * The panel while its sections are held: a section's outline, at the
 * panel's own padding, said to be loading.
 */
function HeldPanel(): JSX.Element {
  return (
    <div
      className="flex flex-col gap-3 bg-background px-5 py-4"
      aria-busy="true"
      data-testid="document-panel-held"
    >
      <span className="sr-only">Loading the document panel</span>
      <Skeleton className="h-3.5 w-[60px]" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
    </div>
  );
}
