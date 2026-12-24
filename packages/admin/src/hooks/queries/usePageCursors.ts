"use client";

/**
 * Where each page of a cursor-walked list starts, as the page before handed it
 * back. The waiting list and the Content panel's Views walk their pages this
 * one way: page 2 starts from page 1's `nextBefore`, and on; a page whose
 * start is not known yet (none walked to it) has none.
 *
 * @module hooks/queries/usePageCursors
 */
import { useState } from "react";

/** A page of a cursor-walked list as its page draws it. */
export interface PagedRows<Row> {
  rows: Row[];
  /** Whether a next or an earlier page exists, as the list read says. */
  hasNext: boolean;
  hasPrev: boolean;
  isLoading: boolean;
  /** Why the list could not be read, once its retries are spent; null while it is read or was. */
  error: Error | null;
}

/**
 * The start of `page` (`before`, undefined for page 1 or a page not reached
 * by walking), and `recordNext`, which the caller hands each read's
 * `nextBefore` during render, so the Next that read enables already knows
 * where the next page starts.
 */
export function usePageCursors(page: number): {
  before: string | undefined;
  recordNext: (nextBefore: string | undefined) => void;
} {
  const [cursors, setCursors] = useState<Readonly<Record<number, string>>>({});
  return {
    before: page > 1 ? cursors[page] : undefined,
    recordNext: nextBefore => {
      // Set only when it changes, so the render that records it settles.
      if (nextBefore !== undefined && cursors[page + 1] !== nextBefore) {
        setCursors(known => ({ ...known, [page + 1]: nextBefore }));
      }
    },
  };
}
