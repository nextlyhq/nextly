/**
 * Which row of a list is which: the one pairing every write path asks of two lists, stored and
 * sent, or live and held.
 *
 * Rows pair by their own id, and by nothing else:
 * - a sent row naming an id the stored list carries is that stored row, whatever its place;
 * - a sent row with an id the stored list does not carry is a NEW row, judged as a create, so it
 *   takes no value of any stored row;
 * - a sent row with no id is a NEW row too, unless a caller that knows the rows' fields asks
 *   whether it is IDENTICAL to a stored row no sent row names (`identicalStoredRow`, the one rule
 *   besides ids). The saves ask it once, before anything else pairs rows, and give such a row
 *   the stored row's id, so every later step pairs by id alone;
 * - a stored row no sent row names is removed.
 * Order alone is never an edit: a row that only moved is the same row.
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

/** Whether a sent row holds exactly what a stored row does, the ids rows are given set aside. */
export type SameRow = (sent: unknown, stored: unknown) => boolean;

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
  keyOf: RowKey = rowId,
  /**
   * What makes a row sent without an id identical to a stored one (`identicalStoredRow`), from a
   * caller that knows the rows' fields, so a field its writer may not read is never compared.
   * Absent, rows pair by id alone, and a row sent without one is new.
   */
  same?: SameRow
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
  // A row sent without an id, identical to a stored row no sent row names, is that row.
  pairs.created = pairs.created.filter(sentIndex => {
    if (same === undefined || keyOf(sent[sentIndex]) !== undefined) return true;
    const at = identicalStoredRow(
      sent[sentIndex],
      sentIndex,
      stored,
      index => !named.has(index),
      same
    );
    if (at === undefined) return true;
    named.add(at);
    pairs.kept.push([at, sentIndex]);
    return false;
  });
  pairs.kept.sort((a, b) => a[1] - b[1]);
  pairs.deleted = [...stored.keys()].filter(index => !named.has(index));
  return pairs;
}

/**
 * The second rule, besides ids: a row sent without an id is the IDENTICAL stored row, at any
 * position, not named by a sent id. The stored row at its own place is tried first, else the
 * first such one in order: the position does not matter, since the two rows are the same. It is
 * safe because nothing can move: every value the row carries is the stored row's (`same`, as
 * `sameApartFromIds` with the rows' fields judges it: equal once the ids rows are given are set aside, and
 * never on a field its writer may not read; a value the row
 * leaves out, one its writer may not read among them, is not compared, and the save judges
 * leaving it out as it judges any omission), so pairing them changes no value of any row. A row sent back unchanged without its id keeps its id and is not doubled beside the stored
 * row the field rules keep, while a changed row, or a new one, is new. Naming a repeater's rows
 * (`nameUnchangedRepeaterRows`, `assignRepeaterRowIds`) and a field-group list's instances
 * (`giveUnchangedInstancesTheirIds`) ask this rule, and keeping a row's passwords
 * (`carryStoredPasswords`) the same comparison. `free` says which stored rows no sent row has
 * named yet.
 */
export function identicalStoredRow(
  sentRow: unknown,
  sentIndex: number,
  stored: readonly unknown[],
  free: (storedIndex: number) => boolean,
  same: SameRow
): number | undefined {
  // A row carrying no value of its own is a new, blank row, never merged into a stored one.
  if (!carriesAValue(sentRow)) return undefined;
  if (
    sentIndex < stored.length &&
    free(sentIndex) &&
    same(sentRow, stored[sentIndex])
  ) {
    return sentIndex;
  }
  const at = stored.findIndex(
    (row, index) => index !== sentIndex && free(index) && same(sentRow, row)
  );
  return at === -1 ? undefined : at;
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
  return key => (key === undefined ? undefined : byKey.get(key)?.shift());
}

/** The keys a row carries that are no value of its own: its id, its kind, and when it was written. */
const NOT_VALUES = new Set([
  "id",
  "_componentType",
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
]);

/** Whether a row carries a value besides its id, the kind of field group it names, and its times. */
function carriesAValue(row: unknown): boolean {
  return (
    typeof row === "object" &&
    row !== null &&
    Object.entries(row).some(
      ([key, value]) => !NOT_VALUES.has(key) && value !== undefined
    )
  );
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
