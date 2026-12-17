/**
 * The paths at which a pass over a value changed what it held.
 *
 * The restore write runs two passes a person's write runs, field access and
 * password hashing, over a copy of each restored value, and asks this which
 * paths they changed. A person's write lets them change it in silence: field
 * access drops a value its writer may not set, and a password is stored as
 * its hash. A restore must store what it was given, so each changed path is
 * refused by name instead.
 *
 * A key the pass only added (a repeater row's id) changes nothing that was
 * given, so it is not named.
 *
 * @module domains/data/restore-write/changed-paths
 */

/** Whether `value` is a plain record whose keys are its contents. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** Whether two leaves hold the same value: dates by the moment they hold. */
function sameLeaf(before: unknown, after: unknown): boolean {
  if (before instanceof Date && after instanceof Date) {
    return before.getTime() === after.getTime();
  }
  return Object.is(before, after);
}

/** Each path, dot-joined, at which `after` no longer holds what `before` held. */
export function changedPaths(
  before: unknown,
  after: unknown,
  at: readonly string[] = []
): string[] {
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.flatMap((item, index) =>
      index < after.length
        ? changedPaths(item, after[index], [...at, String(index)])
        : [[...at, String(index)].join(".")]
    );
  }
  if (isRecord(before) && isRecord(after)) {
    return Object.keys(before).flatMap(key =>
      Object.prototype.hasOwnProperty.call(after, key)
        ? changedPaths(before[key], after[key], [...at, key])
        : [[...at, key].join(".")]
    );
  }
  return sameLeaf(before, after) ? [] : [at.join(".")];
}
