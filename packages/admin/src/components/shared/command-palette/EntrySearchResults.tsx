"use client";

/**
 * The palette's "Entries" group: entries and Singles whose title contains
 * what was typed, found by the server as the reader (`useAdminSearch`), each
 * with its collection or Single and, where it keeps drafts, its status. The
 * highlighted one says what Enter does, "Edit ↵", and Enter opens it where
 * its collection opens it (`useDocumentAddress`).
 *
 * Drawn first while text is typed. Each row carries the typed text as a
 * keyword: the server already matched it against exactly that text, so the
 * palette's own matching ranks it at the top rather than filtering it out by
 * its title alone.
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
import type { JSX } from "react";

import {
  useAdminSearch,
  type AdminSearchRow,
} from "@admin/hooks/queries/useAdminSearch";
import { navigateTo } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";

/** A row's value in the palette: unique, by its kind, slug and id. */
function valueOf(row: AdminSearchRow): string {
  return `found ${row.kind} ${row.slug} ${row.id}`;
}

/** A status as the admin's lists say it: "Draft", "Published". */
function statusText(status: string | undefined): string | undefined {
  if (!status) return undefined;
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function EntrySearchResults({
  search,
  onSelect,
}: {
  /** What the reader has typed in the palette. */
  search: string;
  /** Closes the palette, then runs what the pick does. */
  onSelect: (run: () => void) => void;
}): JSX.Element | null {
  const { rows } = useAdminSearch(search);
  const addressOf = useDocumentAddress();
  // Nothing at all before the palette first highlights a row, not only "".
  const highlighted = useCommandHighlight() ?? "";
  if (rows.length === 0) return null;
  const typed = search.trim();
  return (
    <>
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
              keywords={[typed, row.title]}
              onSelect={() =>
                onSelect(() =>
                  navigateTo(
                    addressOf({
                      kind: row.kind === "single" ? "single" : "collection",
                      slug: row.slug,
                      ...(row.kind === "single" ? {} : { id: row.id }),
                    })
                  )
                )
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
