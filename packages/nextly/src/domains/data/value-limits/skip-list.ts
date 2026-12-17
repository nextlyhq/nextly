/**
 * What a plan may apply, given the values its target cannot store.
 *
 * An entry holding a value the database would refuse or store changed (an error) is not applied
 * until the person chooses to skip such entries; then each is skipped whole, every language with
 * it, and listed with its reasons, and the rest are applied. Nothing is skipped silently: the
 * choice skips exactly the entries the plan names, and the answer lists them.
 *
 * A warning (a value stored with less precision) never holds an entry back, but it is always in
 * the answer, so the result can show every value stored changed. No value is changed without
 * being listed.
 *
 * This answers and refuses nothing itself: the import engine turns a blocked answer into its
 * refusal, in the words and code its door uses.
 */
import type { EntryRef, ValueLimitFinding } from "./find-value-limits";

/** The person's choice about entries with values the target cannot store. */
export interface SkipChoice {
  /** Skip every entry with such a value and apply the rest. Off unless chosen. */
  readonly skipEntriesWithErrors: boolean;
}

/** An entry with values the target cannot store, and those values. */
export interface EntryErrors {
  readonly entry: EntryRef;
  readonly errors: readonly ValueLimitFinding[];
}

export type StorableDecision =
  | {
      /** Nothing may be applied: these entries hold errors and the person has not chosen to skip. */
      readonly outcome: "blocked";
      readonly entries: readonly EntryErrors[];
      /** Every warning in the plan, for it to show beside the errors. */
      readonly warnings: readonly ValueLimitFinding[];
    }
  | {
      /** Every entry may be applied except those skipped. */
      readonly outcome: "apply";
      readonly skipped: readonly EntryErrors[];
      /** The warnings on entries that will be applied: each a value stored changed. */
      readonly warnings: readonly ValueLimitFinding[];
    };

/** What may be applied, from a plan's findings and the person's choice. */
export function decideStorable(
  findings: readonly ValueLimitFinding[],
  choice: SkipChoice
): StorableDecision {
  const withErrors = new Map<
    string,
    { entry: EntryRef; errors: ValueLimitFinding[] }
  >();
  for (const finding of findings) {
    if (finding.severity !== "error") continue;
    const key = entryKey(finding.entry);
    const held = withErrors.get(key);
    if (held) held.errors.push(finding);
    else withErrors.set(key, { entry: finding.entry, errors: [finding] });
  }
  const entries: EntryErrors[] = [...withErrors.values()];
  const warnings = findings.filter(finding => finding.severity === "warning");

  if (entries.length > 0 && !choice.skipEntriesWithErrors) {
    return { outcome: "blocked", entries, warnings };
  }
  return {
    outcome: "apply",
    skipped: entries,
    // A skipped entry stores nothing, so its warnings would describe a change that never happens.
    warnings: warnings.filter(
      warning => !withErrors.has(entryKey(warning.entry))
    ),
  };
}

/**
 * Whether an applying decision skips an entry, as one lookup built once: an import asks it for
 * every entry it writes.
 */
export function skipsOf(
  decision: Extract<StorableDecision, { outcome: "apply" }>
): (entry: EntryRef) => boolean {
  const keys = new Set(
    decision.skipped.map(skipped => entryKey(skipped.entry))
  );
  return entry => keys.has(entryKey(entry));
}

/** One key per entry: the slug and id, joined by a character neither can hold. */
function entryKey(entry: EntryRef): string {
  return `${entry.collection}\u0000${entry.id}`;
}
