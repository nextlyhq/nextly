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
 * Over a document the target holds already, the field-access pass is the one
 * an update runs: the document's own rules, its field groups' (inline, and
 * their instances in their own tables), with every denied value inside a
 * container kept as the document holds it. A value the pass keeps or puts
 * back differs from the one given, and is refused; a value given back as the
 * document holds it changes nothing, and is not.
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

/** Whether a held value holds nothing a restore could remove. */
function holdsNothing(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0)
  );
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

/**
 * A held value as a restore that removes it is judged: a group as given with
 * none of its fields, a list as given with none of its rows, anything else as
 * nothing. The update's pass looks inside no container given as nothing, but
 * an empty one it judges as it judges any update leaving values out of a
 * container: a held value no update may change is put back, and so differs.
 */
function emptyLike(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  return isRecord(value) ? {} : null;
}

/**
 * The given values of a document the target holds, as field access judges
 * them: each of `fieldNames` the held document has a value for and the given
 * values lack or give as nothing is judged as its empty form (`emptyLike`),
 * since the write puts the given document in place of the held one and so
 * removes what it held. A field group (`wholes`) is judged as nothing: the
 * update's pass judges a removed instance against the one held. Only the
 * judgment sees this; the write stores the values as given.
 */
export function withRemovals(
  fieldNames: Iterable<string>,
  values: Record<string, unknown>,
  held: Record<string, unknown>,
  wholes: ReadonlySet<string> = new Set()
): Record<string, unknown> {
  const judged: Record<string, unknown> = { ...values };
  for (const name of fieldNames) {
    if (values[name] !== undefined && values[name] !== null) continue;
    if (holdsNothing(held[name])) continue;
    judged[name] = wholes.has(name) ? null : emptyLike(held[name]);
  }
  return judged;
}

/**
 * Each path at which `after` does not hold what `before` held: a value
 * changed or removed, or one added, which is how the update's pass puts back
 * a held value a container's given value left out.
 */
function differingPaths(before: unknown, after: unknown): string[] {
  return [
    ...new Set([
      ...changedPaths(before, after),
      ...changedPaths(after, before),
    ]),
  ];
}

/**
 * Whether a refused path changes nothing the document holds: a field the
 * document's own rules removed from the update at its top level, given with
 * the value the document holds. Inside a container the update's pass keeps
 * the held value itself, so a value given back unchanged differs nowhere.
 */
function unchangedAtTop(
  path: string,
  values: Record<string, unknown>,
  allowed: Record<string, unknown>,
  held: Record<string, unknown> | undefined
): boolean {
  if (held === undefined || path.includes(".") || path in allowed) {
    return false;
  }
  return deepEqual(
    storedForm(values[path]) ?? null,
    storedForm(held[path]) ?? null
  );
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
    ...differingPaths(values, allowed)
      .filter(path => !unchangedAtTop(path, values, allowed, held))
      .map(path => ({
        path,
        code: "FIELD_NOT_WRITABLE",
        message: "The person this restore runs for may not set this field.",
        locale,
      })),
  ];
}
