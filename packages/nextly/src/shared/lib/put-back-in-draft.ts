/**
 * What the field rules put back from the live document into a save that is held over a waiting
 * change, taken from that change instead.
 *
 * A save is judged against the live document first (`keepDeniedAtStored`), and only then is it
 * known to be held. The waiting change may have removed a row that the live document still has, so
 * a row put back from live would undo that removal, and a row its writer sent from the live
 * document is one the waiting change knows nothing about.
 *
 * @module shared/lib/put-back-in-draft
 */

import { isRecord, rowId, rowPairing } from "./denied-change";
import { detachData } from "./detach";

/** What the first pass kept at live: `storedProvenance` of the save, and the live document. */
export interface PutBackFromLive {
  live: Record<string, unknown>;
  paths: ReadonlySet<string>;
  values: ReadonlyMap<string, unknown>;
}

/**
 * Lay what was put back from live on the waiting change, in place in `draft`.
 *
 * A row or a value the writer did not send is as `pending` holds it, and gone where `pending` does
 * not hold it. A row the writer did send, which live has and `pending` does not, keeps every value
 * of live's its writer may not change; those rows are answered, since judged against `pending` they
 * would be new ones and lose those values.
 */
export function takePutBackFromPending(
  draft: Record<string, unknown>,
  pending: Record<string, unknown>,
  putBack: PutBackFromLive
): WeakSet<object> {
  const sentFromLive = new WeakSet<object>();
  inRecord(draft, pending, putBack.live, "", { putBack, sentFromLive });
  return sentFromLive;
}

interface Walk {
  putBack: PutBackFromLive;
  sentFromLive: WeakSet<object>;
}

function inRecord(
  draft: Record<string, unknown>,
  pending: Record<string, unknown> | undefined,
  live: Record<string, unknown> | undefined,
  prefix: string,
  walk: Walk
): void {
  for (const key of Object.keys(draft)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const held = valueIn(pending, key);
    if (!walk.putBack.paths.has(path)) {
      draft[key] = inValue(draft[key], held, valueIn(live, key), path, walk);
    } else if (held === undefined) {
      delete draft[key];
    } else {
      draft[key] = detachData(held);
    }
  }
}

function inValue(
  value: unknown,
  pending: unknown,
  live: unknown,
  path: string,
  walk: Walk
): unknown {
  if (Array.isArray(value)) {
    return inList(value, listOf(pending), listOf(live), path, walk);
  }
  if (isRecord(value)) {
    inRecord(value, recordOf(pending), recordOf(live), path, walk);
  }
  return value;
}

function inList(
  rows: readonly unknown[],
  pending: readonly unknown[],
  live: readonly unknown[],
  prefix: string,
  walk: Walk
): unknown[] {
  const inPending = rowPairing(rows, pending);
  const inLive = rowPairing(rows, live);
  const named = new Set(pending.map(rowId).filter(id => id !== undefined));
  // Live rows saved before rows had ids are told by their place, which says something only of a
  // list read from live: one naming a row of the waiting change was read from that.
  const readFromLive =
    live.some(row => rowId(row) !== undefined) ||
    !rows.some(row => named.has(rowId(row) ?? ""));
  const heldAt: number[] = [];
  const out = rows.flatMap((row, index) => {
    const path = `${prefix}[${index}]`;
    const at = inPending(index);
    if (wasPutBack(row, path, walk.putBack)) {
      if (at !== undefined) heldAt.push(at);
      return [];
    }
    if (!isRecord(row)) return [row];
    const liveAt = inLive(index);
    if (at === undefined && liveAt !== undefined && readFromLive) {
      walk.sentFromLive.add(row);
      return [row];
    }
    inRecord(
      row,
      at === undefined ? undefined : recordOf(pending[at]),
      liveAt === undefined ? undefined : recordOf(live[liveAt]),
      path,
      walk
    );
    return [row];
  });
  // At the place the waiting change has it, which need not be where live does.
  for (const at of heldAt.sort((a, b) => a - b)) {
    out.splice(Math.min(at, out.length), 0, detachData(pending[at]));
  }
  return out;
}

/** Whether the first pass put this whole row back: the row at its path, and by its id where it has one. */
function wasPutBack(
  row: unknown,
  path: string,
  { paths, values }: PutBackFromLive
): boolean {
  if (!paths.has(path)) return false;
  const id = rowId(values.get(path));
  return id === undefined || id === rowId(row);
}

const valueIn = (record: Record<string, unknown> | undefined, key: string) =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;
const recordOf = (value: unknown) => (isRecord(value) ? value : undefined);
const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];
