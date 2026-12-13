/**
 * The values a person's write would change without a word, refused by name
 * for a restore, which stores what it is given.
 *
 * A person's write passes each value through two passes that may change it
 * in silence: field access drops a value its writer may not set, and a
 * password is stored as its hash. Each seam hands over its own two passes, so
 * a collection entry and a Single are judged by the passes their own writes
 * run, and this asks which paths each pass changed on a copy.
 *
 * Over a document the target holds already, field access judges an update:
 * a value it may not set is refused only where it would change what the
 * document holds (`held`), as an update that sends a value back unchanged
 * changes nothing.
 *
 * @module domains/data/restore-write/silent-changes
 */
import { deepEqual } from "../../../shared/lib/deep-equal";
import { detachData } from "../../../shared/lib/detach";
import { storedForm } from "../../versions/restored-from";

import { changedPaths } from "./changed-paths";
import type { RestoreIssue } from "./types";

/** The two passes, each changing the copy it is handed in place. */
export interface SilentPasses {
  hashPasswords(data: Record<string, unknown>): Promise<void>;
  applyFieldAccess(data: Record<string, unknown>): Promise<void>;
}

/** Whether `value` is a plain record of named values, not a list or a date. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** Whether a held value holds nothing a restore could remove. */
function holdsNothing(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * A held value as a restore leaves it when it is given none: a record keeps
 * its keys, each emptied, so the rule on each of them is judged; anything
 * else is null.
 */
function emptiedLike(value: unknown): unknown {
  if (!isRecord(value)) return null;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, emptiedLike(inner)])
  );
}

/** The row of `held` a given row is, by its id; undefined for a new row. */
function heldRowOf(row: unknown, held: readonly unknown[]): unknown {
  if (!isRecord(row) || typeof row.id !== "string") return undefined;
  return held.find(candidate => isRecord(candidate) && candidate.id === row.id);
}

/**
 * `given` with each value of `held` it lacks set to empty, at every depth: a
 * group's fields, and the fields of each list row the held list has too,
 * matched by the row's id.
 */
function withRemovals(given: unknown, held: unknown): unknown {
  if (Array.isArray(given) && Array.isArray(held)) {
    return given.map(row => withRemovals(row, heldRowOf(row, held)));
  }
  if (!isRecord(given) || !isRecord(held)) return given;
  const judged: Record<string, unknown> = { ...given };
  for (const [key, value] of Object.entries(held)) {
    if (key in given) judged[key] = withRemovals(given[key], value);
    else if (!holdsNothing(value)) judged[key] = emptiedLike(value);
  }
  return judged;
}

/**
 * `held` laid out as `given` is, so a value is compared with the one it
 * replaces at the same path: each list row of `given` beside the held row
 * with its id (none for a new row), at every depth.
 */
function alignedWith(given: unknown, held: unknown): unknown {
  if (Array.isArray(given) && Array.isArray(held)) {
    return given.map(row => alignedWith(row, heldRowOf(row, held)));
  }
  if (!isRecord(given) || !isRecord(held)) return held;
  const aligned: Record<string, unknown> = { ...held };
  for (const key of Object.keys(given)) {
    aligned[key] = alignedWith(given[key], held[key]);
  }
  return aligned;
}

/**
 * A restored document in one language as field access judges it over the
 * document the target holds (`held`): `values`, the given values with each
 * value the held document has that the given one lacks set to empty, among
 * `fieldNames` and at every depth of a group or a list row; and `held`, laid
 * out as the given values are (`alignedWith`), for each refusal to be
 * compared with the value it replaces. The write puts the given document in
 * place of the held one, so those values are removed, and the rules on each
 * judge the removal as a change to empty.
 */
export function judgedOverHeld(
  fieldNames: Iterable<string>,
  values: Record<string, unknown>,
  held: Record<string, unknown>
): { values: Record<string, unknown>; held: Record<string, unknown> } {
  const judged: Record<string, unknown> = { ...values };
  for (const name of fieldNames) {
    if (name in values) {
      judged[name] = withRemovals(values[name], held[name]);
    } else if (!holdsNothing(held[name])) {
      judged[name] = emptiedLike(held[name]);
    }
  }
  return {
    values: judged,
    held: alignedWith(judged, held) as Record<string, unknown>,
  };
}

/** The value at a dot-joined path of `value`, or undefined. */
function valueAt(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const key of path.split(".")) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/** Every path of `values` either pass would change, one refusal each. */
export async function silentChangeIssues(
  values: Record<string, unknown>,
  locale: string | null,
  passes: SilentPasses,
  /** What is restored, as the refusal names it. */
  noun: "entry" | "Single",
  /** The document as the target holds it in this language, where it holds one. */
  held?: Record<string, unknown>
): Promise<RestoreIssue[]> {
  const hashed = detachData(values);
  await passes.hashPasswords(hashed);
  const allowed = detachData(values);
  await passes.applyFieldAccess(allowed);
  return [
    ...changedPaths(values, hashed).map(path => ({
      path,
      code: "PASSWORD_NOT_RESTORED",
      message: `A password is never restored. Leave it out, and set it again once the ${noun} is back.`,
      locale,
    })),
    ...changedPaths(values, allowed)
      .filter(
        path =>
          held === undefined ||
          !deepEqual(
            storedForm(valueAt(values, path)) ?? null,
            storedForm(valueAt(held, path)) ?? null
          )
      )
      .map(path => ({
        path,
        code: "FIELD_NOT_WRITABLE",
        message: "The person this restore runs for may not set this field.",
        locale,
      })),
  ];
}
