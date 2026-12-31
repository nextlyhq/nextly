/**
 * The stored texts that a change leaves otherwise than they were, or takes away, and how much of
 * each is left.
 *
 * Told by comparing what is stored with what is to be saved, never from how the change was given: a
 * text that is cleared, one given anew as Markdown or as it is stored, one whose parts are edited
 * until nothing is left of it, and one in a row that is removed, in something that is emptied or in
 * a value with no fields of its own. What the change doesn't hold is what it doesn't touch, or a
 * field kept from the person, which the save keeps.
 *
 * @module operations/core/content/gone-texts
 * @experimental
 */
import { isRichTextValue, type RichTextNode } from "@nextlyhq/blocks-engine";

import { nodeLooks } from "../../../domains/rich-text/looks";
import { wordsOf } from "../../../domains/rich-text/words";
import {
  isItem,
  pathOf,
  rowId,
  type Item,
  type Steps,
} from "../../../domains/schema/describe/input-places";
import type { SensitiveFieldSource } from "../../../domains/webhooks/sensitive-fields";
import { canonicalJson } from "../../../shared/lib/canonical-json";

import { fieldsIn } from "./whole-groups";

/** A plain text of this many characters is somebody's writing, as a rich text is; a shorter one is a value. */
export const LONG_TEXT = 200;

/** A stored text that the entry would hold otherwise, or not at all. */
export interface GoneText {
  /** Where the change is made: the text's own place, or that of what it goes with. */
  readonly path: string;
  /** As it is stored: a rich text, or a long plain one. */
  readonly text: unknown;
  /** What is to be saved in its place; null where it goes with what it is in. */
  readonly now: unknown;
  /** Whether the change names the text itself, so that the person knows of it. */
  readonly isNamed: boolean;
}

type Fields = readonly SensitiveFieldSource[];

const isText = (value: unknown): boolean =>
  typeof value === "string"
    ? value.length >= LONG_TEXT
    : isRichTextValue(value);

// ============================================================
// Which texts
// ============================================================

/** Every text in `value`, at any depth. */
function* textsIn(value: unknown): Generator<unknown> {
  if (isText(value)) yield value;
  else if (Array.isArray(value) || isItem(value)) {
    for (const held of Object.values(value)) yield* textsIn(held);
  }
}

/** Every text in `was`, which goes with it at `path`. */
function* goneWith(was: unknown, path: string): Generator<GoneText> {
  for (const text of textsIn(was)) {
    yield { path, text, now: null, isNamed: false };
  }
}

/** The texts of the rows `was`, compared with `now`, the list as it is to be saved. */
function* inRows(
  was: readonly unknown[],
  now: readonly unknown[],
  fields: Fields,
  at: Steps,
  removeRows: readonly string[]
): Generator<GoneText> {
  const kept = new Map(now.map((row, index) => [rowId(row), index]));
  for (const row of was) {
    const id = rowId(row);
    const index = id === undefined ? undefined : kept.get(id);
    if (index !== undefined) {
      yield* inItem(row, now[index], fields, [...at, index], removeRows);
      continue;
    }
    const asked = removeRows.indexOf(id ?? "");
    yield* goneWith(row, asked === -1 ? pathOf(at) : `removeRows[${asked}]`);
  }
}

/** The texts of the fields of `was`, compared with those `now` holds. */
function* inItem(
  was: unknown,
  now: unknown,
  fields: Fields,
  at: Steps,
  removeRows: readonly string[]
): Generator<GoneText> {
  if (!isItem(was) || !isItem(now)) return;
  for (const { name, fields: inner } of fieldsIn(fields, was)) {
    const [held, next] = [was[name], now[name]];
    if (held === undefined || held === null || next === undefined) continue;
    const place = [...at, name];
    if (inner === undefined || isRichTextValue(held)) {
      yield* inValue(held, next, pathOf(place));
    } else if (next === null) {
      yield* goneWith(held, pathOf(place));
    } else if (Array.isArray(next)) {
      if (Array.isArray(held))
        yield* inRows(held, next, inner, place, removeRows);
    } else {
      // One item that may be of several field groups is stored as a list of it.
      const one: unknown = Array.isArray(held) ? held[0] : held;
      yield* inItem(one, next, inner, place, removeRows);
    }
  }
}

/** Everything that is said in `value`, as JSON writes it: each rich text, and each string of any length. */
function* saidIn(value: unknown): Generator<string> {
  if (typeof value === "string" || isRichTextValue(value)) {
    yield canonicalJson(value) ?? "";
  } else if (Array.isArray(value) || isItem(value)) {
    for (const held of Object.values(value)) yield* saidIn(held);
  }
}

/**
 * The texts of a value with no declared fields in it: a text itself, or whatever JSON holds. Each is
 * compared with what stands in its own place, so that what is left beside it doesn't speak for it. A
 * list's items are found by their IDs, or else by their order; what was said elsewhere already and
 * has only moved up into the place of a text is not in its stead.
 */
function* inValue(
  was: unknown,
  now: unknown,
  path: string
): Generator<GoneText> {
  const after = canonicalJson(now) ?? "";
  const before = new Set(saidIn(was));
  const compared = function* (
    held: unknown,
    next: unknown
  ): Generator<GoneText> {
    if (isText(held)) {
      if (after.includes(canonicalJson(held) ?? "")) return;
      const isMoved = before.has(canonicalJson(next) ?? "");
      yield { path, text: held, now: isMoved ? null : next, isNamed: true };
    } else if (Array.isArray(held)) {
      const rows: unknown[] = Array.isArray(next) ? next : [];
      for (const [index, row] of held.entries()) {
        const id = rowId(row);
        yield* compared(
          row,
          id === undefined ? rows[index] : rows.find(each => rowId(each) === id)
        );
      }
    } else if (isItem(held)) {
      for (const [name, inner] of Object.entries(held)) {
        const isThere = isItem(next) && Object.hasOwn(next, name);
        yield* compared(inner, isThere ? next[name] : null);
      }
    }
  };
  yield* compared(was, now);
}

/** The texts of `stored`, an entry of `fields`, that saving `data` over it changes or takes away. */
export const goneTexts = (
  stored: Item,
  data: Item,
  fields: Fields,
  removeRows: readonly string[]
): GoneText[] => [...inItem(stored, data, fields, [], removeRows)];

// ============================================================
// How much of one is left
// ============================================================

/** Every node of a rich text, one that holds others before them. */
function* nodesOf(node: unknown): Generator<RichTextNode> {
  if (!isItem(node)) return;
  yield node as unknown as RichTextNode;
  const { children } = node;
  if (Array.isArray(children))
    for (const each of children) yield* nodesOf(each);
}

/** What says nothing by itself. */
const SAYS_NOTHING: ReadonlySet<string> = new Set(["linebreak", "tab"]);

/** The words of a value, and each block of a rich text that holds none, such as an image. */
function* piecesOf(value: unknown): Generator<string> {
  if (typeof value === "string") yield* wordsOf(value.toLowerCase());
  else if (isRichTextValue(value)) {
    for (const node of nodesOf(value.root)) {
      if (typeof node.text === "string") yield* piecesOf(node.text);
      else if (!Array.isArray(node.children) && !SAYS_NOTHING.has(node.type)) {
        yield `block ${canonicalJson(node)}`;
      }
    }
  } else if (Array.isArray(value) || isItem(value)) {
    for (const held of Object.values(value)) yield* piecesOf(held);
  }
}

function counted(all: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const each of all) counts.set(each, (counts.get(each) ?? 0) + 1);
  return counts;
}

/** Whether `value` says anything: a word, or a block such as an image. */
export const saysAnything = (value: unknown): boolean =>
  piecesOf(value).next().done !== true;

/** How much of `text` is in `now`, from 0 for nothing to 1 for all of it, by its words and blocks. */
export function shareLeft(text: unknown, now: unknown): number {
  const left = counted(piecesOf(now));
  let [all, found] = [0, 0];
  for (const [piece, times] of counted(piecesOf(text))) {
    all += times;
    found += Math.min(times, left.get(piece) ?? 0);
  }
  return all === 0 ? 1 : found / all;
}

/** The looks of a rich text that Markdown has no writing for, and its blocks that hold no words. */
function* looksOf(value: unknown): Generator<string> {
  if (!isRichTextValue(value)) return;
  for (const node of nodesOf(value.root)) {
    for (const look of nodeLooks(node)) {
      yield `${look.formatting} ${look.setting}`;
    }
  }
  for (const piece of piecesOf(value)) {
    if (piece.startsWith("block ")) yield piece;
  }
}

/** Whether `text` has a look, or a block such as an image, that `now` has less of. */
export function losesLooks(text: unknown, now: unknown): boolean {
  const left = counted(looksOf(now));
  return [...counted(looksOf(text))].some(
    ([look, times]) => times > (left.get(look) ?? 0)
  );
}
