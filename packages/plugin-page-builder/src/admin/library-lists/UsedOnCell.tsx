"use client";

/**
 * The "Used on" cell of the Components and Collection templates lists, in
 * place of the old "Reuse" mark, which said the same word on every row: how
 * many pages use each component ("3 pages") and how many entries each
 * template draws ("51 entries"). Nothing is said while a count is unknown, so
 * a row never shows a number nobody counted.
 *
 * Sections have no such cell: a section is copied into a page, and the copy
 * is the page's own from then on, so no count could say what editing it
 * changes.
 *
 * @module admin/library-lists/UsedOnCell
 */
import type { JSX } from "react";

import {
  entriesUsedOnWords,
  pagesUsedOnNote,
  pagesUsedOnWords,
} from "./used-on";
import { useComponentUsedOn, useTemplateUses } from "./used-on-client";

/**
 * What a Used on cell receives, as a declared column's cell: the row as the
 * list read it. Exported so an app's generated component map, which holds
 * the registered cell, can name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface UsedOnCellProps {
  readonly row: Readonly<Record<string, unknown>>;
}

/**
 * The count's words, in the list's figures, with the note saying why where a
 * count could not check every page.
 */
function Words({
  words,
  note,
}: {
  readonly words: string;
  readonly note?: string | undefined;
}): JSX.Element {
  return (
    <span className="tabular-nums text-muted-foreground" title={note}>
      {words}
    </span>
  );
}

/** How many pages use the row's component. */
export function ComponentUsedOnCell({
  row,
}: UsedOnCellProps): JSX.Element | null {
  const count = useComponentUsedOn(String(row.id));
  if (count === undefined || count === null) return null;
  return (
    <Words words={pagesUsedOnWords(count)} note={pagesUsedOnNote(count)} />
  );
}

/** How many entries the row's collection template draws. */
export function TemplateUsedOnCell({
  row,
}: UsedOnCellProps): JSX.Element | null {
  const uses = useTemplateUses().data;
  const id = String(row.id);
  // Its own entry only: an id is never read off the answer's prototype.
  const use = uses !== undefined && Object.hasOwn(uses, id) ? uses[id] : null;
  if (use === null || use === undefined) return null;
  return <Words words={entriesUsedOnWords(use.entries)} />;
}
