"use client";

/**
 * The items chosen on the Inbox page, kept across its pages.
 *
 * Each is kept with its row as last seen, so the bar can say what it may
 * offer for items on other pages; a chosen item listed again in a newer
 * answer takes that answer's state, so an alert fixed or reopened since it
 * was chosen is judged as it is now. At most {@link MAX_CHOSEN} are chosen at
 * once, the most one mark may name.
 *
 * @module components/features/notifications/useInboxSelection
 */
import { useEffect, useState } from "react";

import type { Notice } from "./notices-api";

/** The most items one mark may name, as the notices routes accept. */
export const MAX_CHOSEN = 500;

export interface InboxSelection {
  chosen: ReadonlyMap<string, Notice>;
  /** No more may be chosen until some are let go. */
  full: boolean;
  choose: (notice: Notice, on: boolean) => void;
  clear: () => void;
}

/** The chosen items, refreshed from `rows`, the page's latest answer. */
export function useInboxSelection(
  rows: readonly Notice[] | undefined
): InboxSelection {
  const [chosen, setChosen] = useState<ReadonlyMap<string, Notice>>(new Map());

  useEffect(() => {
    if (rows === undefined) return;
    setChosen(previous => refreshed(previous, rows));
  }, [rows]);

  return {
    chosen,
    full: chosen.size >= MAX_CHOSEN,
    choose: (notice, on) =>
      setChosen(previous => {
        if (on && !previous.has(notice.id) && previous.size >= MAX_CHOSEN) {
          return previous;
        }
        const next = new Map(previous);
        if (on) next.set(notice.id, notice);
        else next.delete(notice.id);
        return next;
      }),
    clear: () => setChosen(new Map()),
  };
}

/**
 * The chosen items with each one listed in `rows` taken from there; the same
 * map when none is, so an answer that changes nothing chosen re-renders
 * nothing.
 */
export function refreshed(
  chosen: ReadonlyMap<string, Notice>,
  rows: readonly Notice[]
): ReadonlyMap<string, Notice> {
  const listed = rows.filter(
    row => chosen.has(row.id) && chosen.get(row.id) !== row
  );
  if (listed.length === 0) return chosen;
  const next = new Map(chosen);
  for (const row of listed) next.set(row.id, row);
  return next;
}
