"use client";

/**
 * The "Missing fields" numbers kept true after a Disconnect, on the page and
 * in the panel beside it.
 *
 * A Disconnect's page is judged again a moment after the write, by the
 * report's own sweep, and nothing in the report's answer says one page is
 * still waiting for it (`checking` is the check of every page). So the report
 * is asked again until its count has dropped by the rows disconnected here.
 * Whenever its count changes, the panel's numbers, which the admin reads only
 * when the panel opens or the window is focused, are asked again too, so the
 * menu item goes with the last missing field.
 *
 * @module admin/bindings-report/use-fresh-counts
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";

/** How often the report is asked again while a page waits to be judged. */
export const JUDGED_POLL_MS = 2_000;

/**
 * How many times it is asked: a minute's worth. A page not judged by then
 * waits for the site's next jobs pass, whose time nothing here knows.
 */
export const JUDGED_POLLS = 30;

/** The key the admin keeps a plugin's panel numbers under. */
const PANEL_NUMBERS_KEY = [
  "plugin-panel-numbers",
  PAGE_BUILDER_PLUGIN_NAME,
] as const;

/**
 * Keeps the counts fresh, and answers what to call once a row is
 * disconnected.
 *
 * @param count - how many missing fields the report counts, once it answered
 * @param refetch - asks the report again
 */
export function useFreshCounts(
  count: number | undefined,
  refetch: () => void
): () => void {
  const queryClient = useQueryClient();

  // The panel's numbers, asked again when the report's count changes.
  const known = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (count === undefined) return;
    const before = known.current;
    known.current = count;
    if (before === undefined || before === count) return;
    void queryClient.invalidateQueries({ queryKey: PANEL_NUMBERS_KEY });
  }, [count, queryClient]);

  // What the count comes down to once every row disconnected here is judged.
  const [awaited, setAwaited] = useState<number | undefined>(undefined);
  const asked = useRef(0);
  useEffect(() => {
    if (awaited === undefined) return undefined;
    if (count !== undefined && count <= awaited) {
      setAwaited(undefined);
      return undefined;
    }
    const timer = setInterval(() => {
      asked.current += 1;
      if (asked.current > JUDGED_POLLS) setAwaited(undefined);
      else refetch();
    }, JUDGED_POLL_MS);
    return () => clearInterval(timer);
    // `refetch` is a new function each render, which an answer arriving
    // causes, so the timer restarts from each answer.
  }, [awaited, count, refetch]);

  return useCallback(() => {
    asked.current = 0;
    setAwaited(current => {
      const from = current ?? known.current;
      return from === undefined ? undefined : Math.max(0, from - 1);
    });
    refetch();
  }, [refetch]);
}
