/**
 * The entry a check of a change was made against, for core's own change of a draft to be composed on:
 * each value as it is stored, before a read hook changes it or leaves it out, without what the caller
 * may not read.
 *
 * Kept beside the answer of `nextly.fields.check` and never in it: a site can mask a value by a read
 * hook alone, and whoever asks for a check would be handed what it masks. Nothing exports this from
 * the package, so only core's modules can ask.
 *
 * @module domains/schema/describe/checked-entry
 */
type Entry = Readonly<Record<string, unknown>>;

const CHECKED_AGAINST = new WeakMap<object, Entry>();

/** `answer`, with the entry it was made against kept beside it. */
export function checkedAgainst<T extends object>(answer: T, entry: Entry): T {
  CHECKED_AGAINST.set(answer, entry);
  return answer;
}

/** The entry `answer` was made against; undefined for a new one. */
export const entryCheckedBy = (answer: object): Entry | undefined =>
  CHECKED_AGAINST.get(answer);
