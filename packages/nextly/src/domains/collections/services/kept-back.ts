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

interface KeptBack {
  /** The one field the update sends. */
  readonly field: string;
  /** The entry as its writer reads it. */
  readonly shown: Fields;
  /** What was kept back, once the rules have judged the update. */
  names?: readonly string[];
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
  about: { readonly field: string; readonly shown: Fields }
): () => readonly string[] {
  const record: KeptBack = { ...about };
  asked.set(context, record);
  return () => record.names ?? [];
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
  if (!record || record.names !== undefined) {
    return applyFieldWriteAccess(rules);
  }
  record.stored = rules.entry?.[record.field];
  const refused = await fieldWritesRefused(rules, () =>
    Promise.resolve({ ...record.shown })
  );
  const names = [...refused]
    .filter(path => path.split(".")[0] === record.field)
    .map(path => asShown(path, record.shown));
  record.names = [...new Set(names)];
}

/**
 * Refuse, before anything is written, an update that was asked about where the rules kept back all it
 * would have changed.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the parts, never a value.
 */
export function refuseNothingLeft(
  context: Record<string, unknown> | undefined,
  left: Fields
): void {
  const record = context && asked.get(context);
  if (!record?.names?.length) return;
  const { field, names, stored } = record;
  if (
    Object.hasOwn(left, field) &&
    !sameStoredValue(stored, left[field], "json")
  ) {
    return;
  }
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `You may not change ${names.join(", ")}, and nothing else was left to save. Nothing was saved.`,
    logContext: { reason: "update-kept-back-whole", field, names },
  });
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
