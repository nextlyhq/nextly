/**
 * What became of the document the admin's address opens: on screen, by its
 * title, or not opened (refused, missing, or its read failed). The editor
 * says so once its own read has answered; until then nothing is known of it.
 *
 * Held outside React, so the frame around the editor (the Content panel's
 * Recent) and the editor's page read one answer without a second request.
 *
 * @module lib/navigation/opened-document
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { sharedValue } from "@admin/lib/shared-value";

/** The document on screen by its title, or `"not-opened"`. */
export type OpenedOutcome = { title: string } | "not-opened";

/**
 * What a page's reads say became of its document: nothing while they are on
 * their way, and not opened where they answered with no document to name.
 */
export function openedOutcomeOf({
  loading,
  title,
}: {
  loading: boolean;
  /** The document's title, once it is on screen. */
  title: string | undefined;
}): OpenedOutcome | undefined {
  if (loading) return undefined;
  return title === undefined ? "not-opened" : { title };
}

const opened = sharedValue<{ key: string; outcome: OpenedOutcome } | null>(
  null
);

/**
 * Say what became of the document `key` names, while the caller is drawn:
 * leaving the page takes it back. `undefined` while its read is on its way.
 */
export function useReportOpened(
  key: string | null,
  outcome: OpenedOutcome | undefined
): void {
  const failed = outcome === "not-opened";
  const title = typeof outcome === "object" ? outcome.title : undefined;
  useEffect(() => {
    if (key === null || (!failed && title === undefined)) return;
    const mine = {
      key,
      outcome: title === undefined ? ("not-opened" as const) : { title },
    };
    opened.replace(mine);
    return () => {
      // Kept when the next page has already said its own.
      if (opened.read() === mine) opened.replace(null);
    };
  }, [key, failed, title]);
}

/** What became of the document `key` names; `undefined` while not known. */
export function useOpenedOutcome(
  key: string | null
): OpenedOutcome | undefined {
  const read = useCallback(() => {
    const now = opened.read();
    return now !== null && now.key === key ? now.outcome : undefined;
  }, [key]);
  return useSyncExternalStore(opened.subscribe, read, read);
}
