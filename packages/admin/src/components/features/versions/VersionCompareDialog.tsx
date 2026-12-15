"use client";

/**
 * A comparison of two versions, wide, over the editor that asked for it.
 *
 * The comparison page has an address of its own and the whole window, but
 * reaching it leaves the editor, and an editor that keeps work of its own (a
 * page builder's undo history, its selection) loses it on the way. This draws
 * the same comparison, field by field, in a dialog nearly the window's size,
 * with the editor mounted underneath it, and offers the page itself for a
 * link to share.
 *
 * @module components/features/versions/VersionCompareDialog
 */

import type { JSX } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@admin/components/ui";
import type { VersionScope } from "@admin/services/versionApi";

import { VersionDiffView } from "./diff/VersionDiffView";
import { versionsHref } from "./versions-href";

export interface VersionComparePair {
  /** The older version. */
  from: number;
  /** The newer version. */
  to: number;
  /** What each is called, in the line naming the pair and over each side. */
  fromLabel: string;
  toLabel: string;
  /** The language the pair holds, which the comparison page's address names. */
  locale: string | null;
}

export interface VersionCompareDialogProps {
  scope: VersionScope;
  /** The pair on screen, or null while the dialog is closed. */
  pair: VersionComparePair | null;
  onClose: () => void;
}

export function VersionCompareDialog({
  scope,
  pair,
  onClose,
}: VersionCompareDialogProps): JSX.Element {
  return (
    <Dialog open={pair !== null} onOpenChange={open => !open && onClose()}>
      <DialogContent
        data-testid="version-compare-dialog"
        // Nearly the window, for two columns of values side by side; the
        // dialog's own scroll holds a long document.
        className="flex h-[90vh] w-[95vw] max-w-[min(95vw,1400px)] flex-col gap-0 p-0 sm:max-w-[min(95vw,1400px)]"
      >
        {pair === null ? null : (
          <>
            <DialogHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border p-4 pr-12">
              <div className="min-w-0 space-y-1">
                <DialogTitle>What changed</DialogTitle>
                <DialogDescription>
                  {pair.fromLabel} compared with {pair.toLabel}.
                </DialogDescription>
              </div>
              {/* The same comparison on its own page, whose address can be
                  shared; it opens in a new tab so this editor stays as it is. */}
              <Button asChild variant="outline" size="sm">
                {/* A plain link: a new tab is the browser's, not the admin
                    router's, to open. */}
                <a
                  href={versionsHref(
                    scope,
                    { from: pair.from, to: pair.to },
                    pair.locale
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open as a page
                </a>
              </Button>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <VersionDiffView
                scope={scope}
                from={pair.from}
                to={pair.to}
                fromLabel={pair.fromLabel}
                toLabel={pair.toLabel}
              />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
