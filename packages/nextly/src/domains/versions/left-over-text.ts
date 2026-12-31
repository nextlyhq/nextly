/**
 * Text an earlier release left in the part of a pending change every language shares.
 *
 * A field offering several field groups holds one instance. A restore used to keep that instance
 * whole in the shared part, its text included, and name it in no language's, at the top of a
 * document and inside any group or row alike. Whose text it is, the change doesn't say. So it is
 * shown to no language and put live in none, and the version it came from still holds it.
 *
 * A publish that passed it over would answer that everything is live while the restored text is
 * not. So it is refused while a language's pending change holds no text of its own there, and that
 * language's next save, or its discard, settles it.
 *
 * @module domains/versions/left-over-text
 */

import { parsedValue } from "../../shared/lib/json-column-value";
import { isPlainObject } from "../../shared/lib/plain-copy";
import { instanceHeld, namesNoInstance } from "../field-groups/one-instance";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";
import { isBlank } from "../i18n/blank-value";
import { configuredLocales } from "../i18n/configured-locales";
import { heldOverlayOn } from "../i18n/held-text";
import {
  holdsInstances,
  rowKeys,
  sameShare,
  shapeOfRow,
  splitSharedStructure,
  type SharedStructureShape,
} from "../i18n/shared-structure";

type Values = Record<string, unknown>;
type Structured = ReadonlyMap<string, SharedStructureShape>;

/** One part of a pending change, as it is stored: the shared one under no language. */
interface StoredPart {
  readonly locale: string | null;
  readonly snapshot: unknown;
}

/** A field whose left-over text keeps a language's pending change from going live. */
export interface LeftOverText {
  readonly field: string;
  readonly locale: string;
}

/** Where a field's shared part holds text: in one instance, or in a group or a row inside it. */
interface TextPlace {
  /** The names and row ids leading there, as a language's share of the field is keyed. */
  readonly path: readonly string[];
  /** The field group of the nearest instance around it. */
  readonly kind: string;
  /** The id of each instance on the way there, where it has one. */
  readonly ids: readonly (string | undefined)[];
  readonly texts: Values;
}

const valuesOf = (snapshot: unknown): Values => {
  const values = parsedValue(snapshot);
  return isPlainObject(values) ? values : {};
};

/**
 * `value`, a field's shared part, with each place inside an instance that could hold text as
 * `each` answers it. An instance names its field group only where its field offers several, so no
 * text of any other field is touched: a value kept whole from before its container kept its
 * languages apart still reads as it did.
 *
 * A value held as JSON text is read at every step, as the split and the assembly read it. One
 * `each` changes comes back as values, which both read too; one it changes nothing in comes back
 * exactly as it came.
 */
function atEachPlace(
  value: unknown,
  shape: SharedStructureShape,
  each: (
    values: Values,
    at: Omit<TextPlace, "texts">,
    texts: readonly string[]
  ) => Values,
  path: readonly string[] = [],
  around?: string,
  ids: readonly (string | undefined)[] = []
): unknown {
  const level = (
    values: Values,
    own: SharedStructureShape,
    at: readonly string[],
    kind: string | undefined,
    within: readonly (string | undefined)[]
  ): Values => {
    let next =
      kind === undefined
        ? values
        : each(values, { path: at, kind, ids: within }, own.texts);
    for (const [name, inner] of Object.entries(own.inner)) {
      if (!Object.hasOwn(next, name)) continue;
      const held = atEachPlace(
        next[name],
        inner,
        each,
        [...at, name],
        kind,
        within
      );
      if (held !== next[name]) next = { ...next, [name]: held };
    }
    return next;
  };
  const read = parsedValue(value);
  if (shape.kind === "group") {
    const held = instanceHeld(read);
    if (!isPlainObject(held)) return value;
    const kind =
      (holdsInstances(shape) ? readFieldGroupType(held) : undefined) ?? around;
    // An instance sent under no id, an empty one included, is placed by its path.
    const id =
      typeof held.id === "string" && !namesNoInstance(held)
        ? held.id
        : undefined;
    const next = level(held, shapeOfRow(held, shape), path, kind, [...ids, id]);
    return next === held ? value : next;
  }
  if (!Array.isArray(read)) return value;
  const keys = rowKeys(read);
  const rows = read.map((row: unknown, index) => {
    const key = keys[index];
    return isPlainObject(row) && key !== undefined
      ? level(row, shapeOfRow(row, shape), [...path, key], around, ids)
      : row;
  });
  return rows.every((row, index) => row === read[index]) ? value : rows;
}

/** Every place inside an instance of `value`, a field's shared part, text could be in. */
function placesIn(
  value: unknown,
  shape: SharedStructureShape
): Omit<TextPlace, "texts">[] {
  const places: Omit<TextPlace, "texts">[] = [];
  atEachPlace(value, shape, (values, at) => {
    places.push(at);
    return values;
  });
  return places;
}

/** Every place `value`, a field's shared part, holds text in. */
function textPlaces(value: unknown, shape: SharedStructureShape): TextPlace[] {
  const places: TextPlace[] = [];
  atEachPlace(value, shape, (values, at, names) => {
    const texts = Object.fromEntries(
      names.flatMap(name =>
        isBlank(values[name]) ? [] : [[name, values[name]]]
      )
    );
    if (Object.keys(texts).length > 0) places.push({ ...at, texts });
    return values;
  });
  return places;
}

/**
 * Whether two places are one: of the same field group, on the same path, and in the same instance
 * at every level where both name one. Another instance put in a place has text of its own; one
 * that names no id, as an earlier release's may not, is placed by its path.
 */
const samePlace = (a: Omit<TextPlace, "texts">, b: Omit<TextPlace, "texts">) =>
  a.kind === b.kind &&
  a.path.length === b.path.length &&
  a.path.every((step, index) => step === b.path[index]) &&
  a.ids.every(
    (id, index) =>
      id === undefined || b.ids[index] === undefined || id === b.ids[index]
  );

/** The fields whose shared part, `shared`, still holds text. */
export function leftOverFields(
  shared: Values,
  structured: Structured
): string[] {
  return [...structured]
    .filter(([name, shape]) => textPlaces(shared[name], shape).length > 0)
    .map(([name]) => name);
}

/** `shared` without the text it holds, which is every reader's and every publish's view of it. */
export function withoutLeftOver(
  shared: Values,
  structured: Structured
): Values {
  const fields = leftOverFields(shared, structured);
  if (fields.length === 0) return shared;
  return {
    ...shared,
    ...Object.fromEntries(
      fields.map(name => [
        name,
        atEachPlace(
          shared[name],
          structured.get(name)!,
          (values, _at, texts) =>
            texts.some(key => !isBlank(values[key]))
              ? Object.fromEntries(
                  Object.entries(values).filter(([key]) => !texts.includes(key))
                )
              : values
        ),
      ])
    ),
  };
}

/** What a language's share of a field, `share`, holds at `place`, or `undefined` for nothing. */
function shareAt(share: unknown, { path }: Pick<TextPlace, "path">): unknown {
  return path.reduce<unknown>(
    (level, step) =>
      isPlainObject(level) && Object.hasOwn(level, step)
        ? level[step]
        : undefined,
    share
  );
}

/** Whether a language's share at a place holds nothing: none at all, or an entry with no text in it. */
const holdsNothing = (share: unknown): boolean =>
  share === undefined ||
  (isPlainObject(share) && Object.keys(share).length === 0);

/**
 * The languages of `parts` the site has whose pending change holds nothing at `place`. A language's
 * share keeps a field group instance's text by the instance's id (`heldOverlayOf`): it is read as
 * the text of the instances `structure`, the shared part's value of the field, holds.
 */
function languagesWithout(
  field: string,
  place: TextPlace,
  parts: readonly StoredPart[],
  shape: SharedStructureShape,
  structure: unknown
): string[] {
  const configured = configuredLocales();
  return parts.flatMap(({ locale, snapshot }) =>
    locale !== null &&
    // A language the site no longer has can be neither saved nor discarded: it holds no one up.
    configured?.has(locale) !== false &&
    holdsNothing(
      shareAt(heldOverlayOn(valuesOf(snapshot)[field], structure, shape), place)
    )
      ? [locale]
      : []
  );
}

/**
 * What keeps a document's pending change from going live: each field with left-over text, and each
 * language waiting without a text of its own there. Text some language already has live is no lost
 * change and keeps nothing back.
 *
 * Read on every publish that takes a shared part, so the other parts and the live documents are
 * read only where that part holds text at all.
 *
 * @param shared The shared part, as stored; none where the document keeps none waiting.
 * @param source.parts Every part of the pending change, as stored.
 * @param source.liveIn The live document in a language.
 */
export async function leftOverText(
  shared: StoredPart | undefined,
  source: {
    readonly keys: { readonly structured: Structured };
    readonly parts: () => Promise<readonly StoredPart[]>;
    readonly liveIn: (locale: string) => Promise<Values>;
  }
): Promise<LeftOverText[]> {
  if (!shared) return [];
  const held = valuesOf(shared.snapshot);
  const { structured } = source.keys;
  const fields = leftOverFields(held, structured);
  if (fields.length === 0) return [];
  const parts = await source.parts();
  const kept = new Map<string, LeftOverText>();
  for (const field of fields) {
    const shape = structured.get(field)!;
    for (const place of textPlaces(held[field], shape)) {
      const waiting = languagesWithout(field, place, parts, shape, held[field]);
      if (waiting.length === 0) continue;
      if (await isLive(field, shape, place, waiting, source.liveIn)) continue;
      for (const locale of waiting) {
        kept.set(`${locale} ${field}`, { field, locale });
      }
    }
  }
  return [...kept.values()];
}

/**
 * Whether some language has the text of `place` live there already, in the same instance: another
 * one put there has text of its own, and the waiting change's would not go live in it.
 */
async function isLive(
  field: string,
  shape: SharedStructureShape,
  place: TextPlace,
  waiting: readonly string[],
  liveIn: (locale: string) => Promise<Values>
): Promise<boolean> {
  for (const locale of configuredLocales() ?? waiting) {
    const live = splitSharedStructure((await liveIn(locale))[field], shape);
    if (!placesIn(live.structure, shape).some(at => samePlace(place, at))) {
      continue;
    }
    const there = shareAt(live.overlay, place);
    const texts = Object.keys(place.texts).map(name => [
      name,
      isPlainObject(there) ? there[name] : undefined,
    ]);
    if (sameShare(place.texts, Object.fromEntries(texts))) return true;
  }
  return false;
}

/**
 * `next`, the shared part a save in `locale` stores, with the text `before` still held for a
 * language that waits without one of its own: the save settled its own language, not that one. The
 * text goes with the instance it belongs to, where the save took that out or chose another kind.
 */
export function keepingLeftOver(
  next: Values,
  before: { readonly locale: string; readonly parts: readonly StoredPart[] },
  structured: Structured
): Values {
  const stored = before.parts.find(part => part.locale === null);
  const shared = valuesOf(stored?.snapshot);
  const others = before.parts.filter(part => part.locale !== before.locale);
  return {
    ...next,
    ...Object.fromEntries(
      leftOverFields(shared, structured).flatMap(name => {
        if (!Object.hasOwn(next, name)) return [];
        const shape = structured.get(name)!;
        const kept = textPlaces(shared[name], shape).filter(
          place =>
            languagesWithout(name, place, others, shape, shared[name]).length >
            0
        );
        const value = atEachPlace(next[name], shape, (values, at) => {
          const left = kept.find(place => samePlace(place, at));
          return left ? { ...values, ...left.texts } : values;
        });
        return [[name, value]];
      })
    ),
  };
}
