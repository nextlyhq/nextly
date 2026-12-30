// Whether a column can convert, judged from the rows it holds.
//
// One rule for every path that changes a saved column, so a repair, the development push and a
// Schema Builder type change judge the same column the same way. A difference whose type and
// nullability both change, or whose rows hold values of more than one kind, takes the worst class
// that holds (blocked over lossy over safe), and every reason is named with its rows, so the owner
// can deal with all of them before the next run. Rows are named by their key, never by their value.
//
// @module domains/schema/value-conversion/judge-column

import { keeps, lateWriteCanChange, valueJudgeFor } from "./judge-value";
import type {
  AffectedRows,
  RowKey,
  ColumnConversion,
  ConversionClass,
  ConversionJudgement,
  ConversionReason,
  ConversionReasonKind,
  StoredValue,
} from "./types";

/** How many keys a reason names before it gives only the count. */
export const AFFECTED_ROWS_BOUND = 20;

/** The class each reason gives. A value is cleared with consent, never cut, changed or invented. */
const CLASS_OF: Record<ConversionReasonKind, ConversionClass> = {
  "not-json": "lossy",
  "kept-unreadable": "lossy",
  "too-long": "blocked",
  "stored-differently": "blocked",
  "null-under-not-null": "blocked",
  "unreadable-reference-list": "blocked",
  "no-conversion": "blocked",
  "late-write": "blocked",
  "cleared-under-not-null": "blocked",
  "not-a-number": "lossy",
  "not-a-date": "lossy",
  "not-an-email": "lossy",
  "not-an-option": "lossy",
  "not-a-boolean": "lossy",
  "non-finite": "lossy",
  object: "lossy",
  "kind-never-held": "lossy",
  "column-refuses": "lossy",
  "field-refuses": "lossy",
  rounded: "blocked",
  "out-of-range": "blocked",
  "no-time-or-offset": "blocked",
  "several-items": "blocked",
  "item-not-held": "blocked",
  "pair-blocked": "blocked",
  "link-not-carried": "blocked",
  // What a column carries that the new type cannot keep blocks it, whatever the rows hold.
  "cannot-carry": "blocked",
  repeated: "blocked",
  "needs-rewrite": "blocked",
  // A value stored in the new type's form loses nothing: it is counted, never consented to.
  "new-form": "safe",
};

const RANK: Record<ConversionClass, number> = { safe: 0, lossy: 1, blocked: 2 };

/** The class one reason gives: the one table every path that judges a column reads. */
export function reasonClass(kind: ConversionReasonKind): ConversionClass {
  return CLASS_OF[kind];
}

export interface JudgeColumnOptions {
  /**
   * Called for every row a reason names, past the bound the judgement keeps, so a caller that acts
   * on the rows (clearing exactly the values a lossy conversion names) reads them from this one
   * judgement rather than judging them a second way.
   */
  noteRow?: (kind: ConversionReasonKind, key: RowKey) => void;
}

/**
 * The class of `conversion` over `values`, with every reason and the rows that give it.
 *
 * Reasons the pair of types gives come first, then each reason a row gives, in the order its first
 * row was read. `values` may be a list or pages read one after another; each value is judged once
 * and only its key is kept.
 *
 * A value that would be cleared is cleared to null. Where the new column does not allow a null,
 * clearing it would leave one the column refuses, so a value would have to be invented: that row
 * also gives the blocking `cleared-under-not-null`, beside the reason it would be cleared for.
 */
export async function judgeColumn(
  conversion: ColumnConversion,
  values: Iterable<StoredValue> | AsyncIterable<StoredValue>,
  options: JudgeColumnOptions = {}
): Promise<ConversionJudgement> {
  const judge = valueJudgeFor(conversion);
  if (judge === null) return withClass([reason("no-conversion")]);

  const typeReasons = lateWriteCanChange(conversion)
    ? [reason("late-write")]
    : [];
  // Every value keeps its reading and a null is allowed, so no row can give a reason: the rows are
  // not read at all.
  if (judge === keeps && conversion.to.nullable) return withClass(typeReasons);
  const rowReasons = new Map<ConversionReasonKind, AffectedRows>();
  const note = (kind: ConversionReasonKind, value: StoredValue) => {
    const rows = rowReasons.get(kind) ?? { first: [], count: 0 };
    if (rows.first.length < AFFECTED_ROWS_BOUND) rows.first.push(value.key);
    rows.count += 1;
    rowReasons.set(kind, rows);
    options.noteRow?.(kind, value.key);
  };

  for await (const value of values) {
    const { text } = value;
    if (text === null) {
      if (!conversion.to.nullable) note("null-under-not-null", value);
      continue;
    }
    const kind = judge({ ...value, text });
    if (kind === null) continue;
    note(kind, value);
    if (CLASS_OF[kind] === "lossy" && !conversion.to.nullable) {
      note("cleared-under-not-null", value);
    }
  }

  return withClass([
    ...typeReasons,
    ...[...rowReasons].map(([kind, rows]) => ({ ...reason(kind), rows })),
  ]);
}

function reason(kind: ConversionReasonKind): ConversionReason {
  return { kind, class: CLASS_OF[kind] };
}

/** `reasons` under the worst class any of them gives, or safe when there are none. */
function withClass(reasons: ConversionReason[]): ConversionJudgement {
  const worst = reasons.reduce<ConversionClass>(
    (current, next) =>
      RANK[next.class] > RANK[current] ? next.class : current,
    "safe"
  );
  return { class: worst, reasons };
}
