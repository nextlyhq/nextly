/**
 * Which row of a list is which: the one pairing every write path asks of two lists, stored and
 * sent, or live and held.
 *
 * Rows pair by their own id, and by nothing else:
 * - a sent row naming an id the stored list carries is that stored row, whatever its place;
 * - a sent row with no id, or with an id the stored list does not carry, is a NEW row, judged as
 *   a create, so it takes no value of any stored row;
 * - a stored row no sent row names is removed.
 * Order alone is never an edit: a row that only moved is the same row. A row is never told by
 * what it holds: that answer would turn on values, some of which its writer may not read.
 *
 * Position decides only where the stored list carries no id at all: rows stored before rows were
 * given ids, which every write now gives them (`assignRepeaterRowIds`). There is nothing else to
 * pair on, and a row there is the one at its place. So the stored side must be passed as
 * `stored`: a sent list without ids, over stored rows with them, is all new rows.
 *
 * @module shared/lib/row-pairing
 */

/** How the rows of a sent list stand to the rows of the stored one. */
export interface RowPairs {
  /** Each stored row a sent row names, as `[storedIndex, sentIndex]`, in the sent list's order. */
  kept: Array<readonly [number, number]>;
  /** The indices of the sent rows no stored row is: new rows. */
  created: number[];
  /** The indices of the stored rows no sent row names: removed rows. */
  deleted: number[];
}

/** A row's identity: a key of its own, or none. */
export type RowKey = (row: unknown) => string | undefined;

/**
 * A row's own identity, where it carries one: a non-empty string `id`. An empty `id` names no
 * row, so a row sending one is a row sent without an id.
 */
export function rowId(row: unknown): string | undefined {
  return typeof row === "object" &&
    row !== null &&
    !Array.isArray(row) &&
    typeof (row as { id?: unknown }).id === "string" &&
    (row as { id: string }).id !== ""
    ? (row as { id: string }).id
    : undefined;
}

/** Half of a surrogate pair with no other half: no text encoding keeps it. */
const HALF_PAIR =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Whether a row id holds a control character (C0, DEL or C1), which some stores refuse in a JSON
 * value and which makes an id unreadable, or half of a surrogate pair, which no text encoding
 * keeps. Asked of the rows a write gives ids (`assignRepeaterRowIds`), which refuses one its writer
 * introduced rather than give the row another id behind its sender's back, which a later resend of
 * it would double.
 */
export function isMalformedRowId(id: string): boolean {
  for (let index = 0; index < id.length; index += 1) {
    const code = id.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return HALF_PAIR.test(id);
}

/**
 * The rows of `sent` paired with the rows of `stored`, by the rule in the module comment. `keyOf`
 * is a row's identity: its own `id` unless the caller pairs by another key, as a restore pairs a
 * list's rows by the key their translations are stored under.
 *
 * A repeated id names the stored rows carrying it in turn: the first sent row naming it is the
 * first stored row carrying it, and a sent row repeating it more often than the stored list holds
 * it is new.
 */
export function pairRowsById(
  stored: readonly unknown[],
  sent: readonly unknown[],
  keyOf: RowKey = rowId
): RowPairs {
  if (!stored.some(row => keyOf(row) !== undefined)) {
    return pairByPlace(stored.length, sent.length);
  }
  const claim = storedClaims(stored, keyOf);
  const pairs: RowPairs = { kept: [], created: [], deleted: [] };
  for (const [sentIndex, row] of sent.entries()) {
    const storedIndex = claim(keyOf(row));
    if (storedIndex === undefined) pairs.created.push(sentIndex);
    else pairs.kept.push([storedIndex, sentIndex]);
  }
  const named = new Set(pairs.kept.map(([storedIndex]) => storedIndex));
  pairs.deleted = [...stored.keys()].filter(index => !named.has(index));
  return pairs;
}

/**
 * Hands out the stored rows by key, each once and in order: the first claim of a key gets the
 * first stored row carrying it, the next claim the next, and a claim past them, or of no key, none.
 */
function storedClaims(
  stored: readonly unknown[],
  keyOf: RowKey
): (key: string | undefined) => number | undefined {
  const byKey = new Map<string, number[]>();
  for (const [index, row] of stored.entries()) {
    const key = keyOf(row);
    if (key === undefined) continue;
    const indices = byKey.get(key) ?? [];
    indices.push(index);
    byKey.set(key, indices);
  }
  // A cursor per key rather than taking the first index off its list, which would move the rest
  // and make a list of many repeats of one id quadratic.
  const claimed = new Map<string, number>();
  return key => {
    if (key === undefined) return undefined;
    const indices = byKey.get(key);
    if (indices === undefined) return undefined;
    const next = claimed.get(key) ?? 0;
    claimed.set(key, next + 1);
    return indices[next];
  };
}

/**
 * The one rule besides ids, for a stored list that carries no id at all: rows saved before every
 * write gave repeater rows ids. With nothing else to pair on, the sent row at each place is the
 * stored row there, rows past the stored list's end are new, and stored rows past the sent list's
 * end are removed. A list carrying any id never comes here.
 */
function pairByPlace(storedLength: number, sentLength: number): RowPairs {
  const both = Math.min(storedLength, sentLength);
  const range = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
  return {
    kept: range(0, both).map(i => [i, i] as const),
    created: range(both, sentLength),
    deleted: range(both, storedLength),
  };
}

/**
 * Where each sent row's stored row sits, by {@link pairRowsById}: its index in `stored`, or
 * `undefined` for a new row. A view of the pairs, for a caller walking the sent list.
 */
export function storedIndexOf(
  pairs: RowPairs
): (sentIndex: number) => number | undefined {
  const of = new Map(pairs.kept.map(([stored, sent]) => [sent, stored]));
  return sentIndex => of.get(sentIndex);
}
