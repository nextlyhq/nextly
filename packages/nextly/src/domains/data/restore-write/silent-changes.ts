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

/** What a restore over a document the target holds removes of it. */
export interface Removals {
  /** The fields whose held values the write removes where it is not given them. */
  fieldNames: Iterable<string>;
  /** Those of them that are field groups, removed instance by instance. */
  wholes?: ReadonlySet<string>;
}

/** A document the target holds, and what a restore over it removes. */
export interface OverHeld {
  /** The document as the target holds it in this language. */
  held: Record<string, unknown>;
  removals: Removals;
}

/**
 * The given values with each field the write removes in place: each of
 * `removals.fieldNames` the held document has a value for and the given
 * values lack or give as nothing, as `removed` makes it.
 */
function withRemoved(
  values: Record<string, unknown>,
  over: OverHeld,
  removed: (name: string, held: unknown) => unknown
): Record<string, unknown> {
  const judged: Record<string, unknown> = { ...values };
  for (const name of over.removals.fieldNames) {
    if (values[name] !== undefined && values[name] !== null) continue;
    if (holdsNothing(over.held[name])) continue;
    judged[name] = removed(name, over.held[name]);
  }
  return judged;
}

/**
 * The given values of a document the target holds, as field access judges
 * them, twice. As written: each value the write removes is nothing, as it
 * stores it, so a rule reading the document reads what it will hold. And
 * with each removed container in its empty form (`emptyLike`), the field
 * groups (`wholes`) as nothing, so the pass judges the held values inside
 * them: it looks inside no container given as nothing. Of that second form
 * only what lies inside a container is taken: a container's own rule is
 * judged on what it will hold, in the first. Only the judgment sees these;
 * the write stores the values as given.
 */
function judgedForms(
  values: Record<string, unknown>,
  over: OverHeld
): Record<string, unknown>[] {
  const wholes = over.removals.wholes ?? new Set<string>();
  return [
    withRemoved(values, over, () => null),
    withRemoved(values, over, (name, held) =>
      wholes.has(name) ? null : emptyLike(held)
    ),
  ];
}

/** The value at a dot-joined path of `value`; undefined where there is none. */
function valueAt(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const key of path === "" ? [] : path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/**
 * Each path at which `after` does not hold what `before` held: a value
 * changed or removed, or one added, which is how the update's pass puts back
 * a held value a container's given value left out. Inside a container,
 * nothing on both sides, one of them an absent key and the other an empty
 * one, is no difference: the container is written whole, and stores the same
 * nothing either way. At the top level a field the pass takes out keeps the
 * held value, which `unchangedAtTop` weighs.
 */
function differingPaths(before: unknown, after: unknown): string[] {
  const empty = (path: string, side: unknown) => {
    const held = valueAt(side, path);
    return held === undefined || held === null;
  };
  return [
    ...new Set([
      ...changedPaths(before, after),
      ...changedPaths(after, before),
    ]),
  ].filter(
    path => !path.includes(".") || !(empty(path, before) && empty(path, after))
  );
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

/**
 * Every path of `values` either pass would change, one refusal each. Over a
 * document the target holds (`over`), field access judges the values as the
 * write leaves that document (`judgedForms`).
 */
export async function silentChangeIssues(
  values: Record<string, unknown>,
  locale: string | null,
  passes: SilentPasses,
  /** What is restored, as the refusal names it. */
  noun: "entry" | "Single",
  over?: OverHeld
): Promise<RestoreIssue[]> {
  const forms = over ? judgedForms(values, over) : [values];
  const hashed = detachData(forms[0]);
  await passes.hashPasswords(hashed);
  const refused = new Set<string>();
  for (const [index, form] of forms.entries()) {
    const allowed = detachData(form);
    await passes.applyFieldAccess(allowed);
    for (const path of differingPaths(form, allowed)) {
      // The emptied form speaks for what is inside a container alone.
      if (index > 0 && !path.includes(".")) continue;
      if (!unchangedAtTop(path, form, allowed, over?.held)) refused.add(path);
    }
  }
  return [
    ...changedPaths(forms[0], hashed).map(path => ({
      path,
      code: "PASSWORD_NOT_RESTORED",
      message: `A password is never restored. Leave it out, and set it again once the ${noun} is back.`,
      locale,
    })),
    ...[...refused].map(path => ({
      path,
      code: "FIELD_NOT_WRITABLE",
      message: "The person this restore runs for may not set this field.",
      locale,
    })),
  ];
}
