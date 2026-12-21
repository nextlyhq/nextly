"use client";

/**
 * The palette's "Entries" group: entries and Singles whose title contains
 * what was typed, found by the server as the reader (`useAdminSearch`), each
 * with its collection or Single and, where it keeps drafts, its status. The
 * highlighted one says what Enter does, "Edit ↵", and Enter opens it where
 * its collection opens it (`useDocumentAddress`).
 *
 * Drawn first while text is typed, in the order the server answered: its
 * ranking (titles starting with the text first) is the one that counts, so the
 * palette scores these rows apart from its own matching (`isFoundRowValue`,
 * read by the palette's filter), and never drops or reorders one.
 *
 * The answer arrives after the palette has already highlighted something for
 * the text (a Single or a page whose name matches), and the palette keeps that
 * highlight when rows are added above it. So when a text's rows first arrive
 * and the person has not moved the highlight since typing it, the first row is
 * highlighted: Enter then opens the entry drawn on top, not one further down.
 *
 * @module components/shared/command-palette/EntrySearchResults
 */

import {
  CommandGroup,
  CommandItem,
  CommandSeparator,
  CommandShortcut,
  useCommandHighlight,
} from "@nextlyhq/ui";
import { useEffect, useRef, type JSX } from "react";

import type { AdminSearchRow } from "@admin/hooks/queries/useAdminSearch";
import { useRecordPick } from "@admin/hooks/queries/useRecentItems";
import { navigateTo } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";

/**
 * What starts every found row's value, and no other row's in the palette: an
 * invisible separator (U+2063) first, which no collection's, Single's or page's
 * name begins with, so a name such as "Found items" is never taken for one.
 */
const FOUND_ROW_PREFIX = "\u2063found ";

/** A row's value in the palette: unique, by its kind, slug and id. */
function valueOf(row: AdminSearchRow): string {
  return `${FOUND_ROW_PREFIX}${row.kind} ${row.slug} ${row.id}`;
}

/**
 * Whether a palette value is one of these rows, which the server already
 * matched and ranked. The palette may give a value back in another case.
 */
export function isFoundRowValue(value: string): boolean {
  return value.toLowerCase().startsWith(FOUND_ROW_PREFIX);
}

/** The keys that move the palette's highlight, as the person moves it. */
const MOVING_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);
/** The same with Ctrl held: the palette's n, p, j and k bindings. */
const MOVING_CTRL_KEYS = new Set(["n", "p", "j", "k"]);

/**
 * Highlights the palette's first row through the palette's own key handling,
 * Home, which moves its cursor, what it announces and its scroll together.
 * Setting the palette's value would mark a row without moving the other two.
 */
function highlightFirstRow(palette: Element): void {
  palette
    .querySelector("[cmdk-input]")
    ?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true })
    );
}

/** A status as the admin's lists say it: "Draft", "Published". */
function statusText(status: string | undefined): string | undefined {
  if (!status) return undefined;
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function EntrySearchResults({
  search,
  rows,
  onSelect,
}: {
  /** What the reader has typed in the palette. */
  search: string;
  /**
   * The rows found for it (`useAdminSearch`), asked for by the palette's list,
   * which also reads whether the search is still out for its empty notice.
   */
  rows: readonly AdminSearchRow[];
  /** Closes the palette, then runs what the pick does. */
  onSelect: (run: () => void) => void;
}): JSX.Element {
  const addressOf = useDocumentAddress();
  // An entry or Single opened from here is recorded as opened, as every pick
  // from the palette is, whatever it opens in.
  const recordPick = useRecordPick();
  // Nothing at all before the palette first highlights a row, not only "".
  const highlighted = useCommandHighlight() ?? "";
  const typed = search.trim();

  // Whether the person moved the highlight since typing this text: a key that
  // moves it, or the pointer over one of the palette's rows, which highlights
  // what it crosses (over the field, or between rows, it moves nothing).
  // Cleared when the text changes. Watched on this palette's own
  // element, found from a marker drawn whenever text is typed, so it sees only
  // this palette's keys; it only notes them, and never stops or prevents one.
  const marker = useRef<HTMLSpanElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    moved.current = false;
  }, [typed]);
  useEffect(() => {
    const palette = marker.current?.closest("[cmdk-root]");
    if (!palette) return undefined;
    const onKey = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      // The arrows, Home and End move it with or without a modifier held;
      // n, p, j and k only with Ctrl.
      const moves =
        MOVING_KEYS.has(event.key) ||
        (event.ctrlKey && MOVING_CTRL_KEYS.has(event.key));
      if (moves) moved.current = true;
    };
    const onPointer = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[cmdk-item]")
      )
        moved.current = true;
    };
    palette.addEventListener("keydown", onKey);
    palette.addEventListener("pointermove", onPointer);
    return () => {
      palette.removeEventListener("keydown", onKey);
      palette.removeEventListener("pointermove", onPointer);
    };
  }, []);

  // When a text's rows first arrive, the first is highlighted unless the
  // person has moved the highlight since typing; once per text, so the rows
  // being drawn again never take the highlight back.
  // The palette draws a new row only once it has scored it, a render after
  // the row is given to it, so the first row is highlighted once it is drawn.
  const settledFor = useRef<string | null>(null);
  const hasRows = rows.length > 0;
  const firstValue = rows[0] === undefined ? undefined : valueOf(rows[0]);
  useEffect(() => {
    // Rows gone (text cut back, or an answer with none) are forgotten, so the
    // same text typed again settles its rows again.
    if (firstValue === undefined) {
      settledFor.current = null;
      return undefined;
    }
    if (settledFor.current === typed) return undefined;
    settledFor.current = typed;
    const palette = marker.current?.closest("[cmdk-root]");
    if (!palette) return undefined;
    // The palette may give a value back in another case.
    const drawn = () =>
      [...palette.querySelectorAll("[cmdk-item]")].some(
        item =>
          item.getAttribute("data-value")?.toLowerCase() ===
          firstValue.toLowerCase()
      );
    const settle = () => {
      if (!moved.current) highlightFirstRow(palette);
    };
    if (drawn()) {
      settle();
      return undefined;
    }
    const watch = new MutationObserver(() => {
      if (!drawn()) return;
      watch.disconnect();
      settle();
    });
    watch.observe(palette, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [firstValue, typed]);

  // The marker the palette's element is found from, drawn while there are no
  // rows yet too, so a key pressed before the answer is seen.
  const markerElement = <span ref={marker} hidden aria-hidden="true" />;
  if (!hasRows) return markerElement;
  return (
    <>
      {markerElement}
      <CommandGroup heading="Entries">
        {rows.map(row => {
          const value = valueOf(row);
          const status = statusText(row.status);
          // The palette may give the value back in another case.
          const isHighlighted =
            highlighted.toLowerCase() === value.toLowerCase();
          return (
            <CommandItem
              key={value}
              value={value}
              onSelect={() =>
                onSelect(() => {
                  recordPick(
                    row.kind === "single"
                      ? { targetType: "single", targetSlug: row.slug }
                      : {
                          targetType: "entry",
                          targetSlug: row.slug,
                          entryId: row.id,
                        }
                  );
                  navigateTo(
                    addressOf({
                      kind: row.kind === "single" ? "single" : "collection",
                      slug: row.slug,
                      ...(row.kind === "single" ? {} : { id: row.id }),
                    })
                  );
                })
              }
            >
              <span className="min-w-0 truncate">{row.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {row.label}
                {status ? ` · ${status}` : ""}
              </span>
              {isHighlighted && <CommandShortcut>Edit ↵</CommandShortcut>}
            </CommandItem>
          );
        })}
      </CommandGroup>
      <CommandSeparator />
    </>
  );
}
