/**
 * An entry's translations in a write: which language a value is kept to, and the written
 * translations merged back into the answer.
 */

import { isBlank } from "../../../i18n/companion-join";
import type { SharedStructureWritten } from "../../../i18n/runtime/companion-io";
import { toCamelCase } from "../collection-utils";

/** One key for a set of languages, whatever order they were read in. */
export function languageSetKey(languages: readonly string[]): string {
  return [...languages].sort().join(",");
}

/**
 * Whether a write upserts its language's translation row: one write and
 * publish of every language alike, so the two cannot disagree on when a
 * promoted language's row is written.
 *
 * A write of one language always does, when it has columns to write. A write
 * of every language never does on its own account: it moves every row that
 * exists, and inventing a status-only row for a language with none would
 * manufacture the record whose absence means "not translated", a published
 * translation with no content. A PROMOTED pending change is the exception,
 * since an author wrote those values and the write publishes them; without
 * it the promotion consumes the change and the edit reaches no read path.
 *
 * Gated on the translated CONTENT the change carries, not on the companion
 * columns (which also hold the structural `_status` the write sets) nor on the
 * mere presence of translated keys: a pending change stores a whole-document
 * snapshot, so a language never translated appears in it with every
 * translated field null, and counting keys would read those nulls as
 * authorship. An EXISTING row takes its authored write unconditionally, clears
 * included: refusing one would leave the old translation live while the
 * promotion deletes the change that asked for it. An ABSENT row is brought
 * into being only by content genuinely translated, by `isBlank`'s definition,
 * under which an empty string is not translated.
 */
export function upsertsTranslation(args: {
  localizedUpdate: {
    companionData: Record<string, unknown>;
    localizedFieldValues: Record<string, unknown>;
  };
  /** Whether the write moves every language at once. */
  everyLanguage: boolean;
  /** Whether the values are a promoted pending change's. */
  promoted: boolean;
  /** Whether the language's row exists, read before the write. */
  rowExists: boolean;
}): boolean {
  const { localizedUpdate } = args;
  return (
    (!args.everyLanguage ||
      (args.promoted &&
        (args.rowExists ||
          Object.values(localizedUpdate.localizedFieldValues).some(
            value => !isBlank(value)
          )))) &&
    Object.keys(localizedUpdate.companionData).length > 0
  );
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

/**
 * A language's split as a publish of every language reads and writes it, kept
 * to the language its pending change is stored under. The split resolves a
 * language the app no longer configures to the default, whose row would then
 * be read as that language's and take its translated values.
 */
export function keptToLanguage<T extends { writeLocale: string }>(
  split: T | null,
  locale: string | null
): T | null {
  return split !== null && locale !== null && split.writeLocale !== locale
    ? { ...split, writeLocale: locale }
    : split;
}

/**
 * `data` with the translated values `split` wrote laid back as written (`localizedFieldValues`):
 * each the split took off it, and a repeater or group keeping one structure with its text, where
 * the split left the structure alone. A value written as `undefined` is none, as a key left out is.
 * `data` as it is where there is no split.
 */
export function withWrittenTranslations(
  data: Record<string, unknown>,
  split:
    | {
        localizedFieldValues?: Record<string, unknown>;
        sharedStructures?: readonly SharedStructureWritten[];
      }
    | null
    | undefined
): Record<string, unknown> {
  const written = split?.localizedFieldValues;
  if (!written) return data;
  const structureColumns = new Map(
    (split.sharedStructures ?? []).map(({ field, column }) => [field, column])
  );
  const out = { ...data };
  for (const [field, value] of Object.entries(written)) {
    const column = structureColumns.get(field);
    // Held under the field's name; a column of another spelling goes with it.
    if (column !== undefined && column !== field) delete out[column];
    if (column !== undefined || value !== undefined) out[field] = value;
  }
  return out;
}

/**
 * `data` with the status the caller's write moves its language to, where the split moved it off
 * the payload to the language's row: a held change folded into the write is judged, by the rules
 * and the validators, as the language it is going live, or offline, in, as the same write over
 * nothing held is. `data` as it is where it names a status of its own, as a write in the default
 * language does.
 */
export function withLanguageStatus(
  data: Record<string, unknown>,
  split: { companionData?: Record<string, unknown> } | null | undefined
): Record<string, unknown> {
  const status = split?.companionData?._status;
  return typeof status !== "string" || Object.hasOwn(data, "status")
    ? data
    : { ...data, status };
}

/**
 * A promotion's split, its language going to the status the caller's write names. A pending change
 * holds no status of its own for it to come from, and the caller's was moved off the payload to the
 * language's row (`splitLocalizedWriteData`) before the change was folded into it.
 */
export function withStatusWritten<
  T extends { companionData: Record<string, unknown> },
>(
  split: T | null,
  callerSplit: { companionData?: Record<string, unknown> } | null | undefined
): T | null {
  const status = callerSplit?.companionData?._status;
  return split === null || typeof status !== "string"
    ? split
    : { ...split, companionData: { ...split.companionData, _status: status } };
}

/**
 * Lay a write's translated values back onto the row it returns, by field name: each value as the
 * translation row holds it, and for a repeater or group keeping one structure in every language,
 * whose translation row holds its text alone (keyed by row id), the value as written, its rows
 * and their ids with this language's text, as a read of the language returns it. `_status` is the
 * translation row's own column, no field of the entry.
 */
export function mergeWrittenTranslations(
  row: Record<string, unknown>,
  split: {
    companionData: Record<string, unknown>;
    localizedFieldValues?: Record<string, unknown>;
    sharedStructures?: readonly SharedStructureWritten[];
  }
): void {
  const structured = new Map(
    (split.sharedStructures ?? []).map(written => [written.column, written])
  );
  for (const [column, value] of Object.entries(split.companionData)) {
    if (column === "_status") continue;
    const written = structured.get(column);
    if (
      written &&
      split.localizedFieldValues &&
      Object.hasOwn(split.localizedFieldValues, written.field)
    ) {
      row[written.field] = split.localizedFieldValues[written.field];
      continue;
    }
    row[toCamelCase(column)] = value;
  }
}
