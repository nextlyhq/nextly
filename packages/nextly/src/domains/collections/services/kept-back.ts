/**
 * What an update's field rules kept back of what it sent, told to the caller that asks.
 *
 * An update leaves out, without a word, a value its writer may not set, and puts back one they may not
 * take away. A caller that must say so asks here first: its record is found by the context object of
 * its one write, as a conditional write's is (`expectStoredValue`), so no write its hooks make carries
 * it. An update nobody asked about is made as it is.
 *
 * @module domains/collections/services/kept-back
 */
import { NextlyError } from "../../../errors/nextly-error";
import { canonicalJson } from "../../../shared/lib/canonical-json";
import { detachData } from "../../../shared/lib/detach";
import {
  isNestedRow,
  nestedRows,
} from "../../../shared/lib/field-level-registry/registry";
import { pairRowsById, storedIndexOf } from "../../../shared/lib/row-pairing";

type Fields = Readonly<Record<string, unknown>>;

interface AskedOf {
  /** The one field the update sends. */
  readonly field: string;
  /** The entry as its writer reads it. */
  readonly shown: Fields;
  /** The fields inside it that a row needs, by path: a draft is saved without asking for them. */
  readonly required: ReadonlySet<string>;
}

interface KeptBack extends AskedOf {
  /** What was kept back, once the rules have judged the update. */
  names?: readonly string[];
}

const asked = new WeakMap<object, KeptBack>();

/**
 * Ask what the update made with `context`, sending `field` alone, keeps back. The answer is read once
 * the update is made: each part by its name (`items.price`), a list by its own where a row was put
 * back, and by the name of what holds it where the writer isn't shown it.
 */
export function askKeptBack(
  context: Record<string, unknown>,
  about: AskedOf
): () => readonly string[] {
  const record: KeptBack = { ...about };
  asked.set(context, record);
  return () => record.names ?? [];
}

/**
 * Run an update's field-access pass over `data`, in place, and tell whoever asked what it kept back:
 * what it took out of the data, and each value it answers as the row's own (`storedPaths`) that the
 * data held otherwise, or not at all.
 *
 * @throws NextlyError (`FORBIDDEN`), before anything is written, naming the parts and never a value,
 *   where that is all the update would have changed, and where a row it adds lost a value it needs.
 */
export async function tellingKeptBack<T>(
  context: Record<string, unknown> | undefined,
  data: Fields,
  pass: () => Promise<T>
): Promise<T> {
  const record = context && asked.get(context);
  if (!record) return pass();
  const { field, shown } = record;
  const sent = detachData({ [field]: data[field] });
  const answer = await pass();
  const own = (answer as { storedPaths?: ReadonlySet<string> }).storedPaths;
  const found: Found = {
    storedPaths: own ?? new Set(),
    required: record.required,
    told: new Set(),
    needed: new Set(),
  };
  const level = { place: "", name: "", added: false, own: false };
  const read = compared(
    {
      ...level,
      sent,
      left: Object.hasOwn(data, field) ? { [field]: data[field] } : {},
      shown: { [field]: shown[field] },
    },
    found
  ) as Fields;
  record.names = namesOf(found.told, shown);
  if (record.names.length === 0) return answer;
  const nothingLeft =
    !Object.hasOwn(data, field) || alike(read[field], shown[field]);
  if (nothingLeft || found.needed.size > 0) {
    const names = nothingLeft ? record.names : namesOf(found.needed, shown);
    throw new NextlyError({
      code: "FORBIDDEN",
      publicMessage: `You may not change ${names.join(", ")}, and ${nothingLeft ? "nothing else was left to save" : "a new row needs it"}. Nothing was saved.`,
      logContext: { reason: "update-kept-back-whole", field, names },
    });
  }
  return answer;
}

/** What one comparison finds, and what it is made by. */
interface Found {
  readonly storedPaths: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
  /** The path of each part kept back, by names alone. */
  readonly told: Set<string>;
  /** Those of them that a row the update adds needs. */
  readonly needed: Set<string>;
}

/** One value of the update at one place: as it was sent, as it is left, and as its writer is shown it. */
interface Level {
  readonly sent: unknown;
  readonly left: unknown;
  readonly shown: unknown;
  /** Where it stands in what is left (`items[1].price`), as `storedPaths` spells it. */
  readonly place: string;
  /** The names that lead to it (`items.price`). */
  readonly name: string;
  /** Whether it is in a row the update adds. */
  readonly added: boolean;
  /** Whether all of it is the row's own, put back where the update left it out. */
  readonly own: boolean;
}

/** Compares one value at every depth, answering what is left of it as its writer would read it. */
function compared(level: Level, found: Found): unknown {
  if (Array.isArray(level.left)) return comparedRows(level, level.left, found);
  if (!isNestedRow(level.left)) return level.left;
  const left = level.left;
  const sent = isNestedRow(level.sent) ? level.sent : {};
  const shown = isNestedRow(level.shown) ? level.shown : {};
  const read: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(sent), ...Object.keys(left)])) {
    const place = level.place ? `${level.place}.${key}` : key;
    const name = level.name ? `${level.name}.${key}` : key;
    if (!Object.hasOwn(left, key)) {
      if (alike(sent[key], undefined)) continue;
      found.told.add(name);
      if (level.added && found.required.has(name)) found.needed.add(name);
      continue;
    }
    const own = level.own || found.storedPaths.has(place);
    // Left out by the update and put back, in whole or in part: each part of it is told by itself, so
    // one its writer isn't shown says nothing of itself.
    const isShown = Object.hasOwn(shown, key);
    const putBack =
      own &&
      isShown &&
      alike(sent[key], undefined) &&
      nestedRows(left[key]).length > 0;
    if (!own || putBack) {
      read[key] = compared(
        {
          ...level,
          sent: sent[key],
          left: left[key],
          shown: shown[key],
          place,
          name,
          own: putBack,
        },
        found
      );
      continue;
    }
    // The row's own value. One its writer isn't shown is kept unasked where they sent none, and
    // told of whatever they sent, so the answer never says whether they sent the value it holds.
    if (isShown ? !alike(sent[key], shown[key]) : Object.hasOwn(sent, key)) {
      found.told.add(name);
    }
    if (isShown) read[key] = shown[key];
  }
  return read;
}

/**
 * {@link compared} for a list: a row the rules put back is told by the list's name, and every other
 * row is the update's own, in its order. Which of them its writer is shown already, and which are
 * added, is the one pairing's answer (`pairRowsById`); a row put back is one of those it left out.
 */
function comparedRows(
  level: Level,
  left: readonly unknown[],
  found: Found
): unknown[] {
  const sent: unknown[] = Array.isArray(level.sent) ? level.sent : [];
  const shown: unknown[] = Array.isArray(level.shown) ? level.shown : [];
  const placeOf = (at: number) => `${level.place}[${at}]`;
  const isPutBack = (_: unknown, at: number) =>
    level.own || found.storedPaths.has(placeOf(at));
  const pairs = pairRowsById(shown, sent);
  const shownAt = storedIndexOf(pairs);
  const leftOut = pairs.deleted.map(at => shown[at]);
  const leftOutAt = storedIndexOf(
    pairRowsById(leftOut, left.filter(isPutBack))
  );
  let nextSent = 0;
  let nextPutBack = 0;
  return left.map((row, at) => {
    if (isPutBack(row, at)) {
      found.told.add(level.name);
      const was = leftOutAt(nextPutBack++);
      return was === undefined ? row : leftOut[was];
    }
    const from = nextSent++;
    const was = shownAt(from);
    return compared(
      {
        sent: sent[from],
        left: row,
        shown: was === undefined ? undefined : shown[was],
        place: placeOf(at),
        name: level.name,
        added: level.added || was === undefined,
        own: false,
      },
      found
    );
  });
}

/** Whether two values are the same as JSON holds them, one left empty the same as one left out. */
function alike(one: unknown, other: unknown): boolean {
  return (
    canonicalJson(withoutEmpty(one)) === canonicalJson(withoutEmpty(other))
  );
}

function withoutEmpty(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toJSON();
  if (Array.isArray(value))
    return value.map(each => withoutEmpty(each) ?? null);
  if (!isNestedRow(value)) return value;
  const held = Object.entries(value).flatMap(([key, each]) => {
    const kept = withoutEmpty(each);
    return kept === undefined ? [] : [[key, kept] as const];
  });
  return held.length === 0 ? undefined : Object.fromEntries(held);
}

/** The names `paths` are told by, each once (`asShown`). */
function namesOf(paths: Iterable<string>, shown: Fields): string[] {
  return [...new Set([...paths].map(path => asShown(path, shown)))];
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
