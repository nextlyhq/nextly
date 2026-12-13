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

/**
 * What a restore over a document the target holds empties of it in one
 * language: each of `fieldNames` the held document has a value for that the
 * given values have none for, as null. The write puts the given document in
 * place of the held one, so those values are removed, and the field rules
 * judge the removal as a change to empty.
 */
export function emptiedByRestore(
  fieldNames: Iterable<string>,
  values: Record<string, unknown>,
  held: Record<string, unknown>
): Record<string, null> {
  const emptied: Record<string, null> = {};
  for (const name of fieldNames) {
    if (name in values) continue;
    const value = held[name];
    const empty =
      value === null ||
      value === undefined ||
      (Array.isArray(value) && value.length === 0);
    if (!empty) emptied[name] = null;
  }
  return emptied;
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
