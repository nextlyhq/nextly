/**
 * The translation queue — one language's missing and out-of-date fields, across every
 * localized source the caller may read, one document at a time.
 *
 * The worklist service beside this one answers "which DOCUMENTS need me"; the queue answers
 * "which FIELDS", so its rows carry the fields and its paging must survive a save: a
 * document that leaves the list as it is translated must not shift the page under the
 * reader. Everything shapeless — the cursor's encoding, the merge across sources, the
 * per-field classification — lives here as pure functions, and the endpoint
 * (`api/translation-queue`) only fans out, reusing the worklist's fan-out helpers where
 * they answer the same question.
 *
 * @module domains/i18n/services/translation-queue-service
 */

import { isBlank } from "../companion-join";
import {
  type QueueFieldState,
  type TranslationQueueWork,
} from "../translation-queue-states";

/** One page's documents per source, and where each source's next page starts. */
export interface QueueCursor {
  /** Bumped when the shape changes in a way an old cursor cannot be read as. */
  v: 1;
  /**
   * Each collection's position: the `updatedAt` and `id` of the last row it contributed to
   * the page just served. Absent for a source nothing was taken from — its rows are re-read
   * from its start, which is where they still are. `null` for one read to its end.
   */
  collections: Record<string, [string, string] | null>;
  /**
   * Singles whose one row the queue has already served. A Single has no list to seek
   * through, so a served one is remembered by name instead of by position.
   */
  singlesDone: string[];
}

/**
 * The cursor as it travels on the wire: JSON of a {@link QueueCursor}, base64url-encoded.
 *
 * Opaque by design. A caller who reads a shape into it builds on it; one who treats it as a
 * token survives any change to the shape that still decodes, and a cursor that does not
 * decode reads as its absence — the first page — rather than as an error, for the same
 * reason a stale link to page nine reads as page one everywhere else in this admin.
 */
export function encodeQueueCursor(cursor: QueueCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** The cursor a request carries, or `null` where it names none that can be read. */
export function decodeQueueCursor(raw: string | null | undefined): QueueCursor | null {
  if (raw === null || raw === undefined || raw === "") return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const c = parsed as Partial<QueueCursor>;
    if (c.v !== 1 || typeof c.collections !== "object" || c.collections === null) {
      return null;
    }
    if (!Array.isArray(c.singlesDone)) return null;
    // Every position is an [updatedAt, id] pair of strings, or null for a source read to
    // its end. One malformed entry starts that source over rather than failing the page:
    // the positions are advisory, and a restart rereads what a crash would have reread.
    const collections: QueueCursor["collections"] = {};
    for (const [slug, at] of Object.entries(c.collections)) {
      if (
        Array.isArray(at) &&
        at.length === 2 &&
        typeof at[0] === "string" &&
        typeof at[1] === "string"
      ) {
        collections[slug] = [at[0], at[1]];
      } else if (at === null) {
        collections[slug] = null;
      }
    }
    return {
      v: 1,
      collections,
      singlesDone: c.singlesDone.filter((s): s is string => typeof s === "string"),
    };
  } catch {
    return null;
  }
}

/**
 * Whether `source` stands after `target` in the queue's order: most recently touched
 * first, and the id breaking every tie, ascending — the same order the read is sorted
 * by, where the id breaks ties the sort key leaves (`sort-order.ts` appends it). A merge
 * sorted by anything else would interleave a page differently than its own next page
 * reads, and a row could be served twice, or never.
 *
 * Timestamps are compared as instants, not strings: the dialects hand back different
 * spellings of the same moment (PostgreSQL a `Date`, SQLite its stored text), and an
 * instant comparison is the one that means the same thing everywhere. Unparseable sorts
 * last, as the worklist's own order does.
 */
export function byQueueOrder(
  a: { updatedAt: string; id: string },
  b: { updatedAt: string; id: string }
): number {
  const at = Date.parse(a.updatedAt);
  const bt = Date.parse(b.updatedAt);
  const aOk = Number.isFinite(at);
  const bOk = Number.isFinite(bt);
  if (aOk && bOk && at !== bt) return bt - at;
  if (aOk !== bOk) return aOk ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether `at` stands strictly after `position` in the queue's order — the seek test. */
export function standsAfter(
  row: { updatedAt: string; id: string },
  position: readonly [string, string]
): boolean {
  return byQueueOrder(row, { updatedAt: position[0], id: position[1] }) > 0;
}

/** One translatable field of one document, as the queue lists it. */
export interface QueueField {
  /** The field's API name, as the translation page addresses it. */
  name: string;
  /** The field's label, as its schema declares it, for a person reading the list. */
  label: string;
  state: QueueFieldState;
  /**
   * Where the value in the worked-on language came from, where that is recorded. Absent
   * for a missing field (there is no value to have come from anywhere) and where nothing
   * is recorded (a translation from before origins were recorded).
   */
  origin?: string;
  /** The language that value was made from, where recorded. */
  sourceLocale?: string;
}

/** One document's work in one language, as the queue's answer carries it. */
export interface QueueDocument {
  kind: "collection" | "single";
  collection: string;
  collectionLabel: string;
  id: string;
  title: string;
  updatedAt: string;
  fields: QueueField[];
}

/**
 * Which fields of one document are the work asked for.
 *
 * Read off the values every language's read carried (`_allLocales`) and the per-field
 * answer the translation overview carries (`_translations[locale].fields`), so the queue
 * classifies by the SAME populate the translation page and the language badges read —
 * one implementation, and none of it re-derived here.
 *
 * - `missing`: the default language holds a value and this one holds none. A field the
 *   caller cannot read in either language is absent from `_allLocales` for that language
 *   and is therefore never listed: the queue names no field its caller may not see, and
 *   a blank source is not missing work.
 * - `outOfDate`: the recorded provenance says the source moved since the value was made
 *   from it.
 * - `mayBeOutOfDate`: the document's language is out of date by its language-level
 *   answer, but the field has no recorded origin to tell it by — a translation from
 *   before origins were recorded. Claimed, because the document needs review; hedged,
 *   because which of its fields moved cannot be told.
 *
 * A document left with no field in the answer has no work here: the caller drops it from
 * the page.
 */
export function classifyQueueFields(args: {
  work: TranslationQueueWork;
  /** The language being worked on. */
  locale: string;
  defaultLocale: string;
  /** Each translatable field's values by language, as the read kept them. */
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The per-field provenance the overview recorded for `locale`, where it did. */
  provenance: Readonly<Record<string, { origin?: string; sourceLocale?: string; outOfDate?: boolean }>> | undefined;
  /**
   * The fields of this language a held draft stands in, with the draft's own
   * answer. A drafted field is not missing work — someone has text waiting to
   * go live there — and it is judged by its draft's record rather than by the
   * live value the read shows.
   */
  drafted: Readonly<Record<string, { origin?: string; sourceLocale?: string; outOfDate?: boolean }>> | undefined;
  /** Whether the document's language is out of date by its language-level answer. */
  documentOutOfDate: boolean;
  /** Each field's label, by name, from its schema. */
  labelOf: (name: string) => string;
}): QueueField[] {
  const { work, locale, defaultLocale, perLanguage, provenance, drafted, documentOutOfDate, labelOf } =
    args;
  const fields: QueueField[] = [];
  for (const [name, values] of Object.entries(perLanguage)) {
    if (name === "id") continue;
    const source = values[defaultLocale];
    const target = values[locale];
    const keyMissing =
      !Object.hasOwn(values, defaultLocale) || !Object.hasOwn(values, locale);
    const recorded = drafted?.[name] ?? provenance?.[name];
    const draftedHere = Object.hasOwn(drafted ?? {}, name);
    const missing =
      !keyMissing &&
      !draftedHere &&
      !isBlank(source) &&
      (target === undefined || isBlank(target));
    const told = recorded?.outOfDate === true;
    const mayBe = !missing && !told && documentOutOfDate && recorded === undefined;
    const inAnswer =
      (work === "missing" && missing) ||
      (work === "outOfDate" && (told || mayBe)) ||
      (work === "all" && (missing || told || mayBe));
    if (!inAnswer) continue;
    const field: QueueField = { name, label: labelOf(name), state: missing ? "missing" : told ? "outOfDate" : "mayBeOutOfDate" };
    if (!missing && recorded?.origin !== undefined) {
      field.origin = recorded.origin;
      if (typeof recorded.sourceLocale === "string") {
        field.sourceLocale = recorded.sourceLocale;
      }
    }
    fields.push(field);
  }
  return fields;
}
