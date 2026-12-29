/**
 * What an update's own field rules kept back of what it sent, told to the caller that asks.
 *
 * An update leaves out, without a word, a field its writer may not change, and keeps a refused value
 * inside a group or a list as it is stored. A caller that must say so asks here first: its record is
 * found by the context object of its one write, as a conditional write's is (`expectStoredValue`), so
 * no write its hooks make carries it. An update nobody asked about is made as it is.
 *
 * @module domains/collections/services/kept-back
 */
import { NextlyError } from "../../../errors/nextly-error";
import {
  applyFieldWriteAccess,
  fieldWritesRefused,
} from "../../../shared/lib/field-level-registry";
import { nestedRows } from "../../../shared/lib/field-level-registry/registry";
import { sameStoredValue } from "../../../shared/lib/same-stored-value";

type Fields = Readonly<Record<string, unknown>>;
type OwnRules = Parameters<typeof applyFieldWriteAccess>[0];

interface AskedOf {
  /** The one field the update sends. */
  readonly field: string;
  /** The entry as its writer reads it. */
  readonly shown: Fields;
  /** The fields inside it that a row needs, by path: a draft is saved without asking for them. */
  readonly required: ReadonlySet<string>;
}

interface KeptBack extends AskedOf {
  /** The paths the rules refused, once they have judged the update. */
  refused?: readonly string[];
  /** The field's stored value, which the rules judged the update over. */
  stored?: unknown;
}

const asked = new WeakMap<object, KeptBack>();

/**
 * Ask what the update made with `context`, sending `field` alone, keeps back. The answer is read once
 * the update is made: each part by its name (`items.price`), or by the name of what holds it where
 * the writer isn't shown it.
 */
export function askKeptBack(
  context: Record<string, unknown>,
  about: AskedOf
): () => readonly string[] {
  const record: KeptBack = { ...about };
  asked.set(context, record);
  return () => namesOf(record.refused ?? [], record.shown);
}

/**
 * The entity's own field rules applied to an update in place, telling whoever asked of it. Told by the
 * first ask alone, which is of the update as it was sent: a later one is of the document with its
 * stored values put back, which nobody sent.
 */
export async function applyOwnFieldRules(
  rules: OwnRules,
  context: Record<string, unknown> | undefined
): Promise<void> {
  const record = context && asked.get(context);
  if (!record || record.refused !== undefined) {
    return applyFieldWriteAccess(rules);
  }
  record.stored = rules.entry?.[record.field];
  const refused = await fieldWritesRefused(rules, () =>
    Promise.resolve({ ...record.shown })
  );
  record.refused = [...refused].filter(
    path => path.split(".")[0] === record.field
  );
}

/**
 * Refuse, before anything is written, an update that was asked about where the rules kept back all it
 * would have changed, or took from a row it adds a value the row needs.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the parts, never a value.
 */
export function refuseKeptBackWhole(
  context: Record<string, unknown> | undefined,
  left: Fields
): void {
  const record = context && asked.get(context);
  if (!record?.refused?.length) return;
  const { field, refused, required, shown, stored } = record;
  const needed = refused.filter(
    path => required.has(path) && lacksAt(path, left)
  );
  const nothingLeft =
    !Object.hasOwn(left, field) || sameStoredValue(stored, left[field], "json");
  if (needed.length === 0 && !nothingLeft) return;
  const names = namesOf(nothingLeft ? refused : needed, shown);
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `You may not change ${names.join(", ")}, and ${nothingLeft ? "nothing else was left to save" : "a new row needs it"}. Nothing was saved.`,
    logContext: { reason: "update-kept-back-whole", field, refused },
  });
}

/** Whether a row that would hold the field at `path` is left without a value there. */
function lacksAt(path: string, left: Fields): boolean {
  const above = path.split(".");
  const name = above.pop() ?? path;
  const rows = above.reduce(
    (level, each) => level.flatMap(row => nestedRows(row[each])),
    [left]
  );
  return rows.some(row => row[name] === undefined || row[name] === null);
}

/** The names `paths` are told by, each once (`asShown`). */
function namesOf(paths: readonly string[], shown: Fields): string[] {
  return [...new Set(paths.map(path => asShown(path, shown)))];
}

/** `path` as far as `shown` holds it: a part its writer isn't shown goes by what holds it. */
function asShown(path: string, shown: Fields): string {
  const [field = path, ...inside] = path.split(".");
  const names = [field];
  let level = nestedRows(shown[field]);
  for (const name of inside) {
    const holding = level.filter(row => Object.hasOwn(row, name));
    if (holding.length === 0) break;
    names.push(name);
    level = holding.flatMap(row => nestedRows(row[name]));
  }
  return names.join(".");
}
