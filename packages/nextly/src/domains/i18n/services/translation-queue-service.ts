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
import type { TranslationUnit } from "../pipeline/document-units";
import { unitProvenancePath, type UnitAddress } from "../pipeline/unit-address";
import { unitValueIn, unitWithheld } from "../pipeline/unit-value";
import type {
  QueueCounts,
  QueueDocument,
  QueueField,
  QueueUnit,
  QueueUnitState,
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

/**
 * A translation unit's state in the queue, or `null` where it is no work asked for.
 *
 * - `outOfDate`: its record says the text it was made from moved since.
 * - `missing`: it holds no text in the worked-on language while the default language holds one,
 *   by the same non-blank rule the per-field classification reads. A blank source is not missing
 *   work.
 *
 * The unit itself comes from the units read, which lists only the texts the caller may read; the
 * default-language text is the caller's too ({@link defaultTextOf}).
 */
export function queueUnitState(
  unit: Pick<TranslationUnit, "value" | "outOfDate">,
  defaultText: unknown,
  work: TranslationQueueWork,
  /** Whether a draft stands in for the text's field in the worked-on language. */
  drafted = false
): QueueUnitState | null {
  // A text a draft holds is not missing: someone has words waiting to go live there.
  const state: QueueUnitState | null =
    unit.outOfDate === true
      ? "outOfDate"
      : !drafted && isBlank(unit.value) && !isBlank(defaultText)
        ? "missing"
        : null;
  if (state === null) return null;
  return work === "all" || work === state ? state : null;
}

/**
 * The text at `address` in the default language, as the caller's read of every language holds
 * it (`perLanguage`, the read's `_allLocales`): nothing where the read left it out, so a text the
 * caller may not read there is never a source to be missing from.
 */
export function defaultTextOf(
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  defaultLocale: string,
  address: UnitAddress
): unknown {
  const field = address[0].field;
  const values = perLanguage[field];
  if (values === undefined || !Object.hasOwn(values, defaultLocale)) {
    return undefined;
  }
  const held = { [field]: values[defaultLocale] };
  if (unitWithheld(held, address)) return undefined;
  const at = unitValueIn(held, address);
  return at.found ? at.value : undefined;
}

/** A schema field, as far as its name, label and nested fields are read here. */
interface SchemaField {
  name?: unknown;
  label?: unknown;
  fields?: unknown;
}

/**
 * The labels of the fields on the way down to a unit, joined: "SEO › Description". A row or a
 * block on the way names no label of its own; a field the schema does not name is shown by its
 * name.
 */
export function unitLabel(
  fields: readonly unknown[] | undefined,
  address: UnitAddress
): string {
  const labels: string[] = [];
  let level: readonly unknown[] = fields ?? [];
  for (const segment of address) {
    if (!("field" in segment)) continue;
    const found = level.find(
      (f): f is SchemaField =>
        typeof f === "object" &&
        f !== null &&
        (f as SchemaField).name === segment.field
    );
    const label = found?.label;
    labels.push(
      typeof label === "string" && label.trim() !== "" ? label : segment.field
    );
    level = Array.isArray(found?.fields) ? (found.fields as unknown[]) : [];
  }
  return labels.join(" › ");
}

/**
 * The queue's units of one document: its translation units that are the work asked for, each
 * with its state and label. The units are the units read's own answer, so the queue lists no text
 * that read would not, and every text that read marks missing or out of date.
 */
/**
 * A held draft's record of one field, as the held-draft read gives it: the field's own answer,
 * and, for a field whose texts are recorded one by one, each text's answer by its path.
 */
export interface DraftFieldRecord {
  origin?: string;
  /** The language the draft's value was made from; absent for a value written originally. */
  sourceLocale?: string;
  outOfDate?: boolean;
  texts?: Readonly<
    Record<
      string,
      { origin?: string; sourceLocale?: string; outOfDate?: boolean }
    >
  >;
}

/**
 * Where a text came from and whether it is out of date, as the draft that stands in for its
 * field records them: the text's own record where the draft records its texts one by one, else
 * the field's. A text the draft has no record of has no answer from it. The live value's record
 * does not stand in for a draft's, so a text's work agrees with its field's, which the same
 * draft decides.
 */
export function draftedUnitRecord(
  draft: DraftFieldRecord,
  address: UnitAddress
): { origin?: string; sourceLocale?: string; outOfDate?: boolean } {
  if (draft.texts === undefined) return draft;
  return draft.texts[unitProvenancePath(address)] ?? {};
}

/**
 * Whether the caller's read holds the text at `address` in language `code`: its field kept in
 * that language, and the text not withheld inside it. The read's own verdict, as
 * {@link defaultTextOf} reads it, so no rule is decided twice.
 */
function textReadableIn(
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  code: string,
  address: UnitAddress
): boolean {
  const field = address[0].field;
  const values = perLanguage[field];
  if (values === undefined || !Object.hasOwn(values, code)) return false;
  return !unitWithheld({ [field]: values[code] }, address);
}

/**
 * A held draft's out-of-date mark on a text, as the caller is shown it. The draft is read for a
 * caller who may update the document in the worked-on language, who need not be one who may read
 * the languages it is judged against. So the mark stands only where the caller may read the
 * text in the default language and in the language the draft was made from: the rule the
 * per-field list holds a drafted field to (`readable` and `readableAtOrigin` in
 * {@link classifyQueueFields}). Elsewhere the text is told as no work, so a caller learns nothing
 * of a source they may not see. A text's own record names its source language, else its field's.
 */
export function draftOutOfDateShown(args: {
  draft: DraftFieldRecord;
  record: { sourceLocale?: string; outOfDate?: boolean };
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  defaultLocale: string;
  address: UnitAddress;
}): boolean | undefined {
  if (args.record.outOfDate !== true) return args.record.outOfDate;
  const madeFrom = args.record.sourceLocale ?? args.draft.sourceLocale;
  const readable =
    textReadableIn(args.perLanguage, args.defaultLocale, args.address) &&
    (typeof madeFrom !== "string" ||
      textReadableIn(args.perLanguage, madeFrom, args.address));
  return readable ? true : undefined;
}

export function queueUnitsOf(args: {
  units: readonly TranslationUnit[];
  work: TranslationQueueWork;
  defaultLocale: string;
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  fields: readonly unknown[] | undefined;
  /**
   * The top-level fields a draft stands in for in the worked-on language, each with the draft's
   * record of it that the caller is shown (empty where none is): a text in one is judged by the
   * draft's record ({@link draftedUnitRecord}), never the live value's.
   */
  drafted?: Readonly<Record<string, DraftFieldRecord>>;
}): {
  units: QueueUnit[];
  byField: Map<string, QueueUnitState[]>;
  /** The top-level fields holding any text the caller may read, work or none. */
  readableFields: Set<string>;
} {
  const out: QueueUnit[] = [];
  const byField = new Map<string, QueueUnitState[]>();
  const readableFields = new Set<string>();
  for (const unit of args.units) {
    const field = unit.address[0].field;
    readableFields.add(field);
    const draft = args.drafted?.[field];
    const record =
      draft === undefined ? unit : draftedUnitRecord(draft, unit.address);
    // The live record is the units read's own, as the translation page shows it; a held
    // draft's is held to the languages it is judged against (see `draftOutOfDateShown`).
    const outOfDate =
      draft === undefined
        ? unit.outOfDate
        : draftOutOfDateShown({
            draft,
            record,
            perLanguage: args.perLanguage,
            defaultLocale: args.defaultLocale,
            address: unit.address,
          });
    const state = queueUnitState(
      { value: unit.value, outOfDate },
      defaultTextOf(args.perLanguage, args.defaultLocale, unit.address),
      args.work,
      draft !== undefined
    );
    if (state === null) continue;
    byField.set(field, [...(byField.get(field) ?? []), state]);
    out.push({
      path: unit.path,
      label: unitLabel(args.fields, unit.address),
      state,
      // A missing text has no value here to have come from anywhere: the
      // record a text without one of its own inherits is its field's.
      ...(state === "missing" || record.origin === undefined
        ? {}
        : { origin: record.origin }),
    });
  }
  return { units: out, byField, readableFields };
}

/** The field types whose value holds texts of their own: a group, a row, a component, blocks. */
const NESTING_TYPES = new Set(["group", "repeater", "component", "json"]);

/**
 * Whether a kind's fields hold translatable texts below the top level: a group, a repeater, a
 * component or a blocks field among them.
 *
 * The queue's SQL condition compares each top-level field's value whole, so a text missing inside
 * one of these, beside others that are written, is invisible to it. For such a kind the queue
 * reads its documents without that condition and lets each document's units decide its work. A
 * kind counted here that holds no nested text costs reads, never a wrong answer.
 */
export function hasNestedTexts(
  fields: readonly unknown[] | undefined
): boolean {
  return (fields ?? []).some(
    field =>
      typeof field === "object" &&
      field !== null &&
      NESTING_TYPES.has(String((field as { type?: unknown }).type))
  );
}

/**
 * The most documents one count reads before it stops and says its numbers are a floor. Counting
 * reads each candidate document as the caller, so its cost grows with the site; past this many,
 * the count is marked inexact and the pages go on as before.
 */
export const QUEUE_COUNT_CAP = 500;

/**
 * The most rows one page reads from a source while it looks for documents with work: past this
 * many it stops, whatever it found, and the cursor goes on from the last row read. A kind whose
 * texts nest is read without the queue's SQL condition, so many of its rows can hold no work.
 */
export const QUEUE_PAGE_READ_BUDGET = 500;

/** The rows one step of a count reads from a source. */
export const QUEUE_COUNT_PAGE = 100;

/** The texts of `documents` by state, added to `counts`. */
export function tallyQueueUnits(
  counts: Pick<QueueCounts, "missing" | "outOfDate">,
  documents: readonly QueueDocument[]
): void {
  for (const document of documents) {
    for (const unit of document.units ?? []) {
      if (unit.state === "missing") counts.missing += 1;
      else counts.outOfDate += 1;
    }
  }
}

/**
 * The queue's fields, with each field whose texts nest held to its units: listed only where one
 * of its texts the caller may read is work, in the state those texts give, and with no record of
 * the field's own. The per-field classification reads a nested field's value and record whole, so
 * a change to a text inside it the caller may not read would mark the whole field out of date and
 * tell them that text moved. A top-level text's field stays as that classification answers it.
 * A nested field only maybe out of date keeps that hedge, which comes from the document's language
 * where no record names which text moved, but only where it holds a text the caller may read:
 * listed with none, it would say there is work they cannot see.
 */
export function fieldsHeldToUnits(
  fields: readonly QueueField[],
  schemaFields: readonly unknown[] | undefined,
  byField: ReadonlyMap<string, readonly QueueUnitState[]>,
  readableFields: ReadonlySet<string>
): QueueField[] {
  const nests = (name: string) =>
    (schemaFields ?? []).some(
      field =>
        typeof field === "object" &&
        field !== null &&
        (field as { name?: unknown }).name === name &&
        NESTING_TYPES.has(String((field as { type?: unknown }).type))
    );
  const out: QueueField[] = [];
  for (const field of fields) {
    if (!nests(field.name)) {
      out.push(field);
      continue;
    }
    if (field.state === "mayBeOutOfDate") {
      if (readableFields.has(field.name)) out.push(field);
      continue;
    }
    const states = byField.get(field.name);
    if (states === undefined || states.length === 0) continue;
    out.push({
      name: field.name,
      label: field.label,
      state: states.includes("missing") ? "missing" : "outOfDate",
    });
  }
  return out;
}
