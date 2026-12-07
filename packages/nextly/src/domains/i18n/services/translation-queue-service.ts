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
 * The read's own answer to "may the caller read field `name` in language `code`", for
 * one row of a read of every language (`translations: "all"`).
 *
 * That read puts every language it reads on every translatable field it keeps, `null`
 * where the language holds no value (`populateCompanionFieldsAllLocales`), then judges
 * each language's values as a read in that language and keeps only what the judgement
 * keeps (`judgeEachLanguage`): a value a field read rule refuses there is removed from
 * that field alone, and a language the collection's read rule refuses for the row is
 * removed from every field (`withholdLanguages`). What a field still holds is that
 * decision, made on the row itself, so a rule that reads the row's values is answered
 * as the read answered it. A language a field does not hold is one the caller may not
 * read it in, whatever the fields beside it hold.
 */
export function readableInRead(
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): (name: string, code: string) => boolean {
  return (name, code) => {
    const values = perLanguage[name];
    return values !== undefined && Object.hasOwn(values, code);
  };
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
 *   because which of its fields moved cannot be told. So is a value recorded as of
 *   unknown origin whose source moved since.
 *
 * Every state is held to one reading rule, the read's own (`mayRead`): a field is
 * listed under no work when the read withheld it in this language, in the default one,
 * or, for a value with a recorded origin, in the language it was made from. Each field
 * is judged on its own verdict, never on the fields beside it, so a language withheld
 * from every field withholds every field. The queue names no field its caller may not
 * see.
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
  /**
   * Whether the caller may read field `name` in language `code`, as the read
   * that produced `perLanguage` decided it ({@link readableInRead}).
   */
  mayRead: (name: string, code: string) => boolean;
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
    mayRead,
    provenance,
    drafted,
    documentOutOfDate,
    labelOf,
  } = args;
  const fields: QueueField[] = [];
  for (const [name, values] of Object.entries(perLanguage)) {
    if (name === "id") continue;
    const source = values[defaultLocale];
    const target = values[locale];
    // Every state names the field, so every state needs it readable in the
    // language worked on and in the default one; a record says nothing
    // about what the caller may see.
    const readable = mayRead(name, locale) && mayRead(name, defaultLocale);
    const recorded = drafted?.[name] ?? provenance?.[name];
    // A value made from another language has that language for its source,
    // and the field is held to the same test there.
    const madeFrom = recorded?.sourceLocale;
    const readableAtOrigin =
      typeof madeFrom !== "string" || mayRead(name, madeFrom);
    const draftedHere = Object.hasOwn(drafted ?? {}, name);
    const missing =
      readable &&
      !draftedHere &&
      !isBlank(source) &&
      (target === undefined || isBlank(target));
    const behind = readable && readableAtOrigin && recorded?.outOfDate === true;
    // A value of unknown origin held to a source that moved since is behind
    // no more surely than one with no record: maybe, not known to be.
    const told = behind && recorded?.origin !== "unknown";
    // A document out of date by its language-level answer names its
    // TRANSLATED fields as maybe behind: a field this language holds no
    // value of is missing work or nothing, never "may be out of date".
    const mayBe =
      readable &&
      !missing &&
      !told &&
      !isBlank(target) &&
      (behind || (documentOutOfDate && recorded === undefined));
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
