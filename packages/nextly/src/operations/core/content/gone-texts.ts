/**
 * The texts a change takes away without naming parts of them: one that is cleared, one given as it
 * is stored in place of another, and those in a row that is removed or in something that is emptied.
 *
 * Told by comparing what is stored with what is to be saved, never from how the change was given, so
 * no way of giving one is left out. What the change doesn't hold is what it doesn't touch, or a
 * field kept from the person, which the save keeps.
 *
 * @module operations/core/content/gone-texts
 * @experimental
 */
import { isRichTextValue } from "@nextlyhq/blocks-engine";

import {
  isItem,
  pathOf,
  rowId,
  type Item,
  type Steps,
} from "../../../domains/schema/describe/input-places";
import { canonicalJson } from "../../../shared/lib/canonical-json";

/** A plain text of this many characters is somebody's writing, as a rich text is; a shorter one is a value. */
export const LONG_TEXT = 200;

/** A text that wouldn't be in the entry any more. */
export interface GoneText {
  /** Where the change takes it away: its own place, or that of what it is in. */
  readonly path: string;
  /** As it is stored: a rich text, or a long plain one. */
  readonly text: unknown;
  /** Whether the change names the text itself, so that the person knows of it. */
  readonly isNamed: boolean;
}

const isText = (value: unknown): boolean =>
  typeof value === "string" ? value.length >= LONG_TEXT : isRichTextValue(value);

/** Every text in `value`, at any depth. */
function* textsIn(value: unknown): Generator<unknown> {
  if (isText(value)) yield value;
  else if (Array.isArray(value) || isItem(value)) {
    for (const held of Object.values(value)) yield* textsIn(held);
  }
}

/** The texts of the rows `was` that `now`, the list as it is to be saved, has not. */
function* goneFromRows(
  was: readonly unknown[],
  now: readonly unknown[],
  at: Steps,
  removeRows: readonly string[]
): Generator<GoneText> {
  const kept = new Map(now.map((row, index) => [rowId(row), index]));
  for (const row of was) {
    const id = rowId(row);
    const index = id === undefined ? undefined : kept.get(id);
    if (index !== undefined) {
      yield* goneFrom(row, now[index], [...at, index], removeRows);
      continue;
    }
    const asked = removeRows.indexOf(id ?? "");
    const path = asked === -1 ? pathOf(at) : `removeRows[${asked}]`;
    for (const text of textsIn(row)) yield { path, text, isNamed: false };
  }
}

/** The texts of `was`, stored at `at`, that `now`, what is to be saved there, has not. */
function* goneFrom(
  was: unknown,
  now: unknown,
  at: Steps,
  removeRows: readonly string[]
): Generator<GoneText> {
  if (now === undefined) return;
  if (isText(was)) {
    if (canonicalJson(was) === canonicalJson(now)) return;
    yield { path: pathOf(at), text: was, isNamed: true };
  } else if (now === null) {
    for (const text of textsIn(was)) {
      yield { path: pathOf(at), text, isNamed: false };
    }
  } else if (Array.isArray(now)) {
    if (Array.isArray(was)) yield* goneFromRows(was, now, at, removeRows);
  } else if (isItem(now)) {
    // One item that may be of several field groups is stored as a list of it.
    const one: unknown = Array.isArray(was) ? was[0] : was;
    if (!isItem(one)) return;
    for (const [name, held] of Object.entries(one)) {
      yield* goneFrom(held, now[name], [...at, name], removeRows);
    }
  }
}

/** The texts of `stored`, an entry, that saving `data` over it would take away. */
export function goneTexts(
  stored: Item,
  data: Item,
  removeRows: readonly string[]
): GoneText[] {
  return Object.keys(data).flatMap(name => [
    ...goneFrom(stored[name], data[name], [name], removeRows),
  ]);
}
