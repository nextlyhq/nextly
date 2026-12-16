"use client";

/**
 * The rows disconnected on the "Missing fields" page, left out of its list
 * until the report has caught up.
 *
 * A Disconnect's page is judged again a moment after the write, so the next
 * answers may still list the row. It is left out meanwhile, and no longer
 * than that: the connection can come back, from an older draft saved over the
 * page, say, and then the row has to show.
 *
 * @module admin/bindings-report/use-disconnected-rows
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { BindingsToFixItem } from "../../bindings-report/contract";

/**
 * How long a row still listed is taken for one not judged since its
 * Disconnect: a check already under way at the write may have read the page
 * before it, and can answer after it with the row. A check runs for at most
 * 20 seconds (`BINDINGS_REFRESH_RUN_MS` on the server); the other ten are for
 * its answer to be read.
 */
export const JUDGED_WITHIN_MS = 30_000;

/**
 * How many times the report is asked again, that long apart, after the last
 * Disconnect: once when a row still listed can be told from a late answer,
 * and once more for a connection that came back just before, its page not
 * judged yet. Asked though the report let the row go, when nothing else asks.
 */
export const LATER_CHECKS = 2;

/** A row of the report, by its key, with the document it is on. */
export interface ReportedRow {
  readonly key: string;
  readonly item: Pick<BindingsToFixItem, "place" | "checkedAt">;
}

/** A row disconnected here: where it was, when, and the check that listed it. */
interface Disconnected {
  readonly place: string;
  readonly checkedAt: string;
  readonly at: number;
}

/** The rows disconnected here and not yet settled by the report, by key. */
export type DisconnectedRows = ReadonlyMap<string, Disconnected>;

/**
 * The rows still to leave out, given the report as it answers now. One goes
 * once the report settles it:
 *
 * - it isn't listed, in an answer holding every row of its place (a tab or a
 *   page of the list that merely leaves it out says nothing), or
 * - it is listed by another check than it was then, long enough after.
 */
function unsettled(
  rows: DisconnectedRows,
  listed: readonly ReportedRow[],
  byPlace: Readonly<Record<string, number>>,
  now: number
): DisconnectedRows {
  const byKey = new Map(listed.map(each => [each.key, each.item]));
  const listedIn = (place: string): number =>
    listed.filter(each => each.item.place === place).length;
  const left = [...rows].filter(([key, row]) => {
    const item = byKey.get(key);
    return item === undefined
      ? listedIn(row.place) < (byPlace[row.place] ?? 0)
      : item.checkedAt === row.checkedAt || now - row.at < JUDGED_WITHIN_MS;
  });
  return left.length === rows.size ? rows : new Map(left);
}

/**
 * Keeps the rows disconnected here.
 *
 * @param listed - the rows the report lists now, as a new list each render
 * @param byPlace - how many it counts in each place; absent before it answers
 * @param refetch - asks the report again
 * @returns the rows to leave out, and what to call once one is disconnected
 */
export function useDisconnectedRows(
  listed: readonly ReportedRow[],
  byPlace: Readonly<Record<string, number>> | undefined,
  refetch: () => void
): {
  readonly disconnected: DisconnectedRows;
  readonly leaveOut: (row: ReportedRow) => void;
} {
  const [disconnected, setDisconnected] = useState<DisconnectedRows>(
    () => new Map()
  );
  // `listed` is a new list each render, so this runs after every one: time
  // alone can settle a row, the report's answer being the same as before.
  useEffect(() => {
    if (byPlace === undefined || disconnected.size === 0) return;
    setDisconnected(rows => unsettled(rows, listed, byPlace, Date.now()));
  }, [listed, byPlace, disconnected]);
  // `refetch` is a new function each render, which must not restart the wait.
  const ask = useRef(refetch);
  useEffect(() => {
    ask.current = refetch;
  });
  // A new object for each Disconnect, so the wait is counted from the last.
  const [later, setLater] = useState({ checks: 0 });
  useEffect(() => {
    if (later.checks === 0) return undefined;
    const timer = setTimeout(() => {
      setLater({ checks: later.checks - 1 });
      ask.current();
    }, JUDGED_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [later]);
  const leaveOut = useCallback(({ key, item }: ReportedRow) => {
    const { place, checkedAt } = item;
    setDisconnected(rows =>
      new Map(rows).set(key, { place, checkedAt, at: Date.now() })
    );
    setLater({ checks: LATER_CHECKS });
  }, []);
  return { disconnected, leaveOut };
}
