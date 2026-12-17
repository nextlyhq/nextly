/**
 * Every value in a plan that its target column cannot store as given.
 *
 * The import engine knows where each value of an entry will be written (which table, which
 * column, which language row); this takes those values with their target columns and returns one
 * finding per value that would be refused or changed, naming the entry and the field. The plan
 * lists them; `skip-list.ts` decides from them what may be applied.
 */
import { checkValue, type ValueVerdict } from "./check-value";
import type { TargetColumn } from "./column-limits";

/** An entry a plan would write: a collection's or a Single's slug, and the entry's id. */
export interface EntryRef {
  readonly collection: string;
  readonly id: string;
}

/** One value a plan would write, and the column it would be written to. */
export interface PlannedValue {
  readonly entry: EntryRef;
  /** The field's path in the entry, as a plan names it (`publishedAt`, `seo.title`). */
  readonly field: string;
  /** The language row it is written to, for a translated field. */
  readonly language?: string;
  readonly column: TargetColumn;
  readonly value: unknown;
}

/** A value the target cannot store as given, and where it is. */
export interface ValueLimitFinding extends ValueVerdict {
  readonly entry: EntryRef;
  readonly field: string;
  readonly language?: string;
}

/** The findings for `values`, in the order the values came. */
export function findValueLimits(
  values: Iterable<PlannedValue>
): ValueLimitFinding[] {
  const findings: ValueLimitFinding[] = [];
  for (const planned of values) {
    const verdict = checkValue(planned.column, planned.value);
    if (verdict === null) continue;
    findings.push({
      ...verdict,
      entry: planned.entry,
      field: planned.field,
      ...(planned.language !== undefined ? { language: planned.language } : {}),
    });
  }
  return findings;
}
