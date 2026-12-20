/**
 * Text an earlier release left in the part of a pending change every language shares.
 *
 * A field offering several field groups holds one instance. A restore used to keep that instance
 * whole in the shared part, its text included, and name it in no language's. Whose text it is, the
 * change doesn't say. So it is shown to no language and put live in none, and the version it came
 * from still holds it.
 *
 * A publish that passed it over would answer that everything is live while the restored text is
 * not. So it is refused while a language's pending change holds no text of its own for the field,
 * and that language's next save, or its discard, settles it.
 *
 * @module domains/versions/left-over-text
 */

import { parsedValue } from "../../shared/lib/json-column-value";
import { isPlainObject } from "../../shared/lib/plain-copy";
import { instanceHeld } from "../field-groups/one-instance";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";
import { configuredLocales } from "../i18n/configured-locales";
import {
  assembleSharedStructure,
  holdsText,
  sameShare,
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

const valuesOf = (snapshot: unknown): Values => {
  const values = parsedValue(snapshot);
  return isPlainObject(values) ? values : {};
};

/** The kind of the one instance a value holds; none for a value that names none. */
const kindOf = (value: unknown): string | undefined =>
  readFieldGroupType(instanceHeld(value));

/**
 * The fields whose one instance still holds text in `shared`, the shared part's values. An
 * instance names its kind only where the field offers several, so no other field is taken for one.
 */
export function leftOverFields(shared: Values, structured: Structured) {
  return [...structured]
    .filter(
      ([name, shape]) =>
        shape.kind === "group" &&
        Object.hasOwn(shared, name) &&
        kindOf(shared[name]) !== undefined &&
        holdsText(shared[name], shape)
    )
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
        splitSharedStructure(shared[name], structured.get(name)!).structure,
      ])
    ),
  };
}

/** The languages of `parts` the site has whose pending change names `field` nowhere. */
function languagesWithout(field: string, parts: readonly StoredPart[]) {
  const configured = configuredLocales();
  return parts.flatMap(({ locale, snapshot }) =>
    locale !== null &&
    // A language the site no longer has can be neither saved nor discarded: it holds no one up.
    configured?.has(locale) !== false &&
    !Object.hasOwn(valuesOf(snapshot), field)
      ? [locale]
      : []
  );
}

/**
 * What keeps a document's pending change from going live: each field with left-over text, and each
 * language waiting without a text of its own for it. Text some language already has live is no
 * lost change and keeps nothing back.
 *
 * @param parts Every part of the pending change, as stored.
 * @param liveIn The live document in a language, read only where text was left over.
 */
export async function leftOverText(
  parts: readonly StoredPart[],
  source: {
    readonly keys: { readonly structured: Structured };
    readonly liveIn: (locale: string) => Promise<Values>;
  }
): Promise<LeftOverText[]> {
  const stored = parts.find(part => part.locale === null);
  if (!stored) return [];
  const shared = valuesOf(stored.snapshot);
  const { structured } = source.keys;
  const kept: LeftOverText[] = [];
  for (const field of leftOverFields(shared, structured)) {
    const waiting = languagesWithout(field, parts);
    if (waiting.length === 0) continue;
    const shape = structured.get(field)!;
    const textOf = (value: unknown) =>
      splitSharedStructure(value, shape).overlay ?? {};
    const left = textOf(shared[field]);
    let live = false;
    for (const locale of configuredLocales() ?? waiting) {
      live ||= sameShare(left, textOf((await source.liveIn(locale))[field]));
    }
    if (!live) kept.push(...waiting.map(locale => ({ field, locale })));
  }
  return kept;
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
  const fields = leftOverFields(shared, structured).filter(
    name =>
      kindOf(next[name]) === kindOf(shared[name]) &&
      languagesWithout(name, others).length > 0
  );
  return {
    ...next,
    ...Object.fromEntries(
      fields.map(name => {
        const shape = structured.get(name)!;
        const { overlay } = splitSharedStructure(shared[name], shape);
        return [name, assembleSharedStructure(next[name], [overlay], shape)];
      })
    ),
  };
}
