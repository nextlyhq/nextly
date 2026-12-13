"use client";

/**
 * The editor's notice of the open document's broken bindings: a quiet chip
 * beside the page's status, "2 bindings to fix", that opens a list of them,
 * each with Select, which selects its block, opens Layers on it and brings it
 * into view.
 *
 * Read from the stored report, as the page and the dashboard card are, so the
 * editor says what they say. Drawn only when the document has one: a page
 * whose bindings all fit shows nothing here.
 *
 * @module admin/bindings-report/BindingsToFixChip
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { CONNECT_WORDS, type LeftPanel } from "@nextlyhq/builder";
import type { EditorState } from "@nextlyhq/builder/shell";
import { BuilderPopoverContent } from "@nextlyhq/builder/shell";
import { navigateTo } from "@nextlyhq/plugin-sdk/admin";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import { AlertTriangle, ArrowRight, MousePointer2 } from "lucide-react";
import { useState, type JSX } from "react";

import { BINDINGS_TO_FIX_PAGE_HREF } from "../../bindings-report/contract";
import { revealWhileSettling } from "../editor/mount/use-open-at-section";
import { navigateWithin } from "../plain-click";

import { useBindingsToFix } from "./client";
import { usePageBindingsToFix } from "./page-rows";
import { changeSentence, whereBound } from "./words";

/** What the chip needs of the editor. */
export interface BindingsToFixChipProps {
  readonly editor: {
    readonly document: Pick<BlockDocument, "nodes">;
    readonly select: EditorState["select"];
  };
  /** The blocks field the editor is open on; rows of another field are left out. */
  readonly field: string;
  readonly canvas: HTMLElement | null;
  readonly requestPanel: (panel: LeftPanel) => void;
}

/**
 * How many bindings to fix are elsewhere, on any other document (a page, a
 * component, a pattern, a Layout, an entry or a Single): unknown while the
 * whole report is still being read or could not be, never a guess of none.
 */
function elsewhereWords(
  everything: ReturnType<typeof useBindingsToFix>,
  here: number
): string {
  const total = everything.data?.meta.bindings;
  if (total === undefined) {
    return everything.error === null || everything.error === undefined
      ? "Counting the rest…"
      : "The rest couldn’t be counted";
  }
  const elsewhere = Math.max(0, total - here);
  return elsewhere > 0
    ? `${String(elsewhere)} more elsewhere`
    : "None elsewhere";
}

/** The chip, and the list it opens; nothing when the document has none. */
export function BindingsToFixChip({
  editor,
  field,
  canvas,
  requestPanel,
}: BindingsToFixChipProps): JSX.Element | null {
  // This document's bindings on this canvas, the same rows Page checks
  // lists, and, once the list is open, the whole report's count for the
  // rest: the builder opens on one read of the report.
  const { key, item, rows } = usePageBindingsToFix(field);
  const [open, setOpen] = useState(false);
  const everything = useBindingsToFix({}, { enabled: open });
  if (key === undefined) return null;
  if (item === undefined || rows.length === 0) return null;
  const select = (nodeId: string): void => {
    setOpen(false);
    editor.select(nodeId);
    requestPanel("layers");
    // As the editor's address does: revealed again while Layers opens and
    // the canvas narrows, until the author takes over.
    if (canvas !== null) revealWhileSettling(canvas, nodeId);
  };
  const label = `${String(rows.length)} ${rows.length === 1 ? "connected field" : "connected fields"} to fix`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="nx-pb-bindings-chip">
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
          {label}
        </button>
      </PopoverTrigger>
      <BuilderPopoverContent
        align="start"
        // Within the screen whatever its size: never wider than the viewport
        // allows, never taller than the room Radix measures below the chip,
        // with the list scrolling between its heading and its footer.
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(400px,calc(100vw-2rem))] flex-col p-0"
        aria-label={`${CONNECT_WORDS.toFix} on this page`}
      >
        <div className="flex-none px-4 pb-2.5 pt-3.5">
          <h2 className="text-sm font-semibold text-foreground">
            {rows.length === 1
              ? "1 connected field no longer fits"
              : `${String(rows.length)} connected fields no longer fit`}
          </h2>
          <p className="mt-1 text-[13px] leading-snug text-muted-foreground">
            Until you reconnect or disconnect each one, visitors see what its
            row says: its fallback, the block’s own value or nothing.
          </p>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {rows.map((row, index) => (
            <li
              key={`${row.nodeId}:${row.prop}:${String(index)}`}
              className="flex items-center gap-3 border-t border-border px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  {whereBound(row)}
                </div>
                <div className="text-[13px] leading-snug text-muted-foreground">
                  {changeSentence(row, item.collectionLabel)}
                </div>
              </div>
              {row.nodeId === "" ? null : (
                <button
                  type="button"
                  onClick={() => select(row.nodeId)}
                  aria-label={`Select ${whereBound(row)}`}
                  className="inline-flex h-8 flex-none items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-[13px] font-medium text-foreground hover:bg-muted"
                >
                  <MousePointer2 aria-hidden="true" className="h-3.5 w-3.5" />
                  Select
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-none items-center justify-between border-t border-border px-4 py-3 text-[13px] text-muted-foreground">
          <span>{elsewhereWords(everything, item.rows.length)}</span>
          <a
            href={BINDINGS_TO_FIX_PAGE_HREF}
            onClick={
              navigateWithin(BINDINGS_TO_FIX_PAGE_HREF, navigateTo).onClick
            }
            className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"
          >
            All {CONNECT_WORDS.toFix.toLowerCase()}
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </a>
        </div>
      </BuilderPopoverContent>
    </Popover>
  );
}
