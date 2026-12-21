/**
 * What one language holds of a document, read on its save's transaction: for the hooks after it,
 * and for what it answers.
 *
 * A translated field's value lives in the language's own row. The text inside a repeater or a
 * group lives there too, apart from its rows, which are one for every language. So the document's
 * row, which a save answers with, has the rows of one this save didn't write without their text,
 * and a caller that sends it back would take the stored text away.
 *
 * @module domains/i18n/stored-translation
 */
import { parsedValue } from "../../shared/lib/json-column-value";

import { populateCompanionFields } from "./companion-join";
import type { LocalizedFieldRef, SelectableDb } from "./companion-join/refs";
import type { CompanionReadiness } from "./runtime/companion-readiness";
import { withComponentShapes } from "./runtime/component-shapes";
import {
  assembleStoredValue,
  changedTexts,
  withTextsAt,
} from "./shared-structure";

/** A document's translated fields in one language. */
export interface StoredTranslation {
  fields: readonly LocalizedFieldRef[];
  /** Each by its name, `undefined` where the language holds none; no repeater or group. */
  values: Record<string, unknown>;
  /** The repeaters and groups, each with the text the language holds inside it. */
  inside: readonly { field: LocalizedFieldRef; text: unknown }[];
}

export const NO_TRANSLATION: StoredTranslation = {
  fields: [],
  values: {},
  inside: [],
};

/** The {@link StoredTranslation} of `id` in `language`, with no other language filling in. */
export async function readStoredTranslation(args: {
  db: SelectableDb;
  companion: { table: unknown; localizedFields: LocalizedFieldRef[] };
  readiness: CompanionReadiness | undefined;
  id: unknown;
  language: string;
}): Promise<StoredTranslation> {
  const { db, companion, id } = args;
  const fields = companion.localizedFields;
  const row: Record<string, unknown> = { id };
  const [held] =
    (await populateCompanionFields({
      db,
      companionTable: companion.table,
      readiness: args.readiness,
      localizedFields: fields,
      rows: [row],
      localeChain: [args.language],
    })) ?? [];
  // A field the read filled is set on `row`, its value `undefined` where the
  // language holds none; nothing is set where there was nothing to read.
  const values: Record<string, unknown> = {};
  for (const { name } of fields) {
    if (name in row) values[name] = row[name];
  }
  const containers = fields.filter(field => field.sharedStructure);
  if (held === undefined || containers.length === 0) {
    return { fields, values, inside: [] };
  }
  const shaped = await withComponentShapes(containers, db);
  return {
    fields,
    values,
    inside: shaped.map(field => ({ field, text: held[field.column] })),
  };
}

/** `translation` without what the save wrote itself (`columns`), which its answer has already. */
export function besideWritten(
  translation: StoredTranslation,
  columns: Readonly<Record<string, unknown>> = {}
): StoredTranslation {
  const wrote = ({ column }: LocalizedFieldRef) =>
    Object.hasOwn(columns, column);
  const written = new Set(
    translation.fields.filter(wrote).map(field => field.name)
  );
  return {
    ...translation,
    values: Object.fromEntries(
      Object.entries(translation.values).filter(([name]) => !written.has(name))
    ),
    inside: translation.inside.filter(({ field }) => !wrote(field)),
  };
}

/** Each container of `inside` as an answer holds it, taken before the hooks reshape it. */
export type TextsBeforeHooks = ReadonlyMap<string, unknown>;

/**
 * Each container of `inside` as `answer` holds it now: taken before the hooks run, so that
 * {@link answerWithTexts} can tell what a hook put into the answer from what the save left there.
 * A copy of the parsed value, since a hook may change the answer's values in place.
 */
export function textsBeforeHooks(
  answer: Record<string, unknown>,
  inside: StoredTranslation["inside"]
): TextsBeforeHooks {
  const before = new Map<string, unknown>();
  for (const { field } of inside) {
    if (field.sharedStructure) {
      before.set(field.name, structuredClone(parsedValue(answer[field.name])));
    }
  }
  return before;
}

/**
 * Puts the text of `inside` into the rows `answer` has, each by its row's id. Asked after the
 * hooks, which are handed what they always were, and before what the caller may not read is taken
 * out of the answer. What a hook put into a container stays its answer: a text that differs from
 * `before`, a blank one included, is kept, and so are the rows the hook left; only the texts no
 * hook changed are filled.
 */
export function answerWithTexts(
  answer: Record<string, unknown>,
  inside: StoredTranslation["inside"],
  before: TextsBeforeHooks
): void {
  for (const { field, text } of inside) {
    const rows = answer[field.name];
    const shape = field.sharedStructure;
    if (!shape || typeof rows !== "object" || rows === null) continue;
    const hooks = changedTexts(rows, before.get(field.name), shape);
    const filled = assembleStoredValue(rows, [text], shape);
    answer[field.name] =
      hooks === undefined ? filled : withTextsAt(filled, hooks, shape);
  }
}

/**
 * The entry `row` as written in a language: its main row with the language's
 * translated values, `translation`, laid over it. Every installation keeps its
 * translatable fields in the per-language table, so the main row alone holds
 * no title, slug or other text field the write did not name. A field the
 * language holds no value for is `undefined` in `translation`, and never hides
 * a value the main row still holds.
 */
export function withTranslation(
  row: Record<string, unknown>,
  translation: Record<string, unknown>
): Record<string, unknown> {
  const entry = { ...row };
  for (const [name, value] of Object.entries(translation)) {
    if (value !== undefined || !(name in entry)) entry[name] = value;
  }
  return entry;
}
