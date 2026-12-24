/**
 * The value a copy of an entry is given where its source's would collide:
 * "Spring sale (Copy)", then "Spring sale (Copy 2)", and so on, the first
 * one free.
 *
 * One answer for every copy that needs a name of its own: a duplicate's
 * title-like field and its required unique text, and a plugin naming a copy
 * apart from the documents beside it. Two spellings of "a copy" would drift,
 * and a second duplicate would then collide with the first.
 *
 * @module domains/collections/copy-value
 */

/**
 * How many numbered copies are asked before a time-stamped one is used, as a
 * generated slug is de-duplicated: a free value is found in one read for the
 * first copy, and a long run of copies still ends.
 */
const NUMBERED_COPIES = 50;

/**
 * The `n`th copy's value of `value`: "X (Copy)" for the first, "X (Copy n)"
 * after it.
 *
 * @experimental
 */
export function copyValue(value: string, n = 1): string {
  return n <= 1 ? `${value} (Copy)` : `${value} (Copy ${String(n)})`;
}

/**
 * The first copy value of `value` that `isTaken` answers is free, asked in
 * turn: "X (Copy)", "X (Copy 2)", … After the numbered copies, one stamped
 * with the time, which the store's own unique index still judges.
 *
 * `isTaken` is the caller's own question, read where the value must be free:
 * a collection's unique column for a duplicate, the names of a collection's
 * templates for the page builder.
 *
 * @experimental
 */
export async function firstFreeCopyValue(
  value: string,
  isTaken: (candidate: string) => Promise<boolean>
): Promise<string> {
  for (let n = 1; n <= NUMBERED_COPIES; n += 1) {
    const candidate = copyValue(value, n);
    if (!(await isTaken(candidate))) return candidate;
  }
  return copyValue(value, Date.now());
}
