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
import type {
  QueueField,
  TranslationQueueWork,
} from "../translation-queue-states";

import { byMostRecentlyUpdated } from "./translation-worklist-service";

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
export function decodeQueueCursor(
  raw: string | null | undefined
): QueueCursor | null {
  if (raw === null || raw === undefined || raw === "") return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    const c = parsed as Partial<QueueCursor>;
    if (
      c.v !== 1 ||
      typeof c.collections !== "object" ||
      c.collections === null
    ) {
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
      singlesDone: c.singlesDone.filter(
        (s): s is string => typeof s === "string"
      ),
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
  const byTime = byMostRecentlyUpdated(a, b);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether `at` stands strictly after `position` in the queue's order — the seek test. */
export function standsAfter(
  row: { updatedAt: string; id: string },
  position: readonly [string, string]
): boolean {
  return byQueueOrder(row, { updatedAt: position[0], id: position[1] }) > 0;
}

/**
 * Which fields of one document are the work asked for.
 *
 * Read off the values every language's read carried (`_allLocales`) and the per-field
 * answer the translation overview carries (`_translations[locale].fields`), so the queue
 * classifies by the SAME populate the translation page and the language badges read —
 * one implementation, and none of it re-derived here.
 *
 * - `missing`: the default language holds a value and this one holds none. A blank
 *   source is not missing work.
 * - `outOfDate`: the recorded provenance says the source moved since the value was made
 *   from it.
 * - `mayBeOutOfDate`: the document's language is out of date by its language-level
 *   answer, but the field has no recorded origin to tell it by — a translation from
 *   before origins were recorded. Claimed, because the document needs review; hedged,
 *   because which of its fields moved cannot be told.
 *
 * Every state is held to one reading rule. A field the caller cannot read in a language
 * is absent from `_allLocales` for THAT language while the fields beside it carry it,
 * and it is listed under no work when it is withheld in this language, in the default
 * one, or, for a value with a recorded origin, in the language it was made from. A
 * language nobody wrote has its key absent from every field, which withholds nothing:
 * its fields are still work. The queue names no field its caller may not see.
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
  provenance:
    | Readonly<
        Record<
          string,
          { origin?: string; sourceLocale?: string; outOfDate?: boolean }
        >
      >
    | undefined;
  /**
   * The fields of this language a held draft stands in, with the draft's own
   * answer. A drafted field is not missing work — someone has text waiting to
   * go live there — and it is judged by its draft's record rather than by the
   * live value the read shows.
   */
  drafted:
    | Readonly<
        Record<
          string,
          { origin?: string; sourceLocale?: string; outOfDate?: boolean }
        >
      >
    | undefined;
  /** Whether the document's language is out of date by its language-level answer. */
  documentOutOfDate: boolean;
  /** Each field's label, by name, from its schema. */
  labelOf: (name: string) => string;
}): QueueField[] {
  const {
    work,
    locale,
    defaultLocale,
    perLanguage,
    provenance,
    drafted,
    documentOutOfDate,
    labelOf,
  } = args;
  // Whether the read reached each language at all. A language never written
  // has no companion row, so its key is absent from EVERY field; a field a
  // read rule refuses in one language has its key absent from THAT FIELD
  // alone, while the fields beside it carry the language. The two absences
  // mean opposite things -- "no value anywhere" is missing work, "withheld
  // here" is work the caller may not see -- and key presence alone cannot
  // tell them apart. The fields beside the one in question are what does.
  const reached = (code: string): boolean =>
    Object.values(perLanguage).some(values => Object.hasOwn(values, code));
  const targetRead = reached(locale);
  const defaultRead = reached(defaultLocale);
  const fields: QueueField[] = [];
  for (const [name, values] of Object.entries(perLanguage)) {
    if (name === "id") continue;
    const source = values[defaultLocale];
    const target = values[locale];
    const readableHere = !targetRead || Object.hasOwn(values, locale);
    const readableThere = !defaultRead || Object.hasOwn(values, defaultLocale);
    // Every state names the field, so every state needs it readable in the
    // language worked on and in the default one; a record says nothing
    // about what the caller may see.
    const readable = readableHere && readableThere;
    const recorded = drafted?.[name] ?? provenance?.[name];
    // A value made from another language has that language for its source,
    // and the field is held to the same test there.
    const madeFrom = recorded?.sourceLocale;
    const readableAtOrigin =
      typeof madeFrom !== "string" ||
      !reached(madeFrom) ||
      Object.hasOwn(values, madeFrom);
    const draftedHere = Object.hasOwn(drafted ?? {}, name);
    const missing =
      readable &&
      !draftedHere &&
      !isBlank(source) &&
      (target === undefined || isBlank(target));
    const told = readable && readableAtOrigin && recorded?.outOfDate === true;
    // A document out of date by its language-level answer names its
    // TRANSLATED fields as maybe behind: a field this language holds no
    // value of is missing work or nothing, never "may be out of date".
    const mayBe =
      readable &&
      !missing &&
      !told &&
      documentOutOfDate &&
      recorded === undefined &&
      !isBlank(target);
    const inAnswer =
      (work === "missing" && missing) ||
      (work === "outOfDate" && (told || mayBe)) ||
      (work === "all" && (missing || told || mayBe));
    if (!inAnswer) continue;
    const field: QueueField = {
      name,
      label: labelOf(name),
      state: missing ? "missing" : told ? "outOfDate" : "mayBeOutOfDate",
    };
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
