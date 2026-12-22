/**
 * The work the translation queue may be asked for, and the state a queue field
 * can be in.
 *
 * Its own module, importing nothing, because the admin puts these values on
 * the wire and offers a filter for each, as `translation-filter-states` does
 * for the language filter. A copy written in the admin instead would agree
 * with the server only on the day it was written: a work the server stops
 * accepting would stay on offer, and the queue would answer with an empty
 * page rather than an error.
 *
 * Deliberately NOT a member of `TRANSLATION_FILTER_STATES`: that tuple is the
 * public `_translated` filter's vocabulary, which answers for a LANGUAGE, and
 * the queue asks per FIELD — the predicates differ, so the vocabularies stay
 * apart even where one of the words (`missing`) appears in both.
 *
 * @module domains/i18n/translation-queue-states
 */

export const TRANSLATION_QUEUE_WORK = ["missing", "outOfDate", "all"] as const;

export type TranslationQueueWork = (typeof TRANSLATION_QUEUE_WORK)[number];

/** The queue's condition, as the list read takes it (`translationQueueFilter`). */
export interface TranslationQueueWorkFilter {
  /** The language the work is missing in, or out of date for. */
  locale: string;
  /** Which work to keep. */
  work: TranslationQueueWork;
}

/** One translatable field of one document, as the queue's answer lists it. */
export interface QueueField {
  /** The field's API name, as the translation page addresses it. */
  name: string;
  /** The field's label, as its schema declares it, for a person reading the list. */
  label: string;
  state: QueueFieldState;
  /**
   * Where the value in the worked-on language came from, where that is
   * recorded. Absent for a missing field, and where nothing is recorded.
   */
  origin?: string;
  /** The language that value was made from, where recorded. */
  sourceLocale?: string;
}

/**
 * The state a queue unit can be in: its text is absent in the worked-on language while the
 * default language holds one, or its record says the text it was made from moved since.
 *
 * @experimental
 */
export type QueueUnitState = "missing" | "outOfDate";

/**
 * One translatable text of one document, at any depth: a top-level field's text, or one inside
 * a group, a repeater row or a component, named by its path. The units are the document's
 * translation units (as the units read answers them) that are missing or out of date.
 *
 * @experimental
 */
export interface QueueUnit {
  /** The text's path: the way down to it from the document's field, a row by its saved id. */
  path: string;
  /** The labels of the fields on the way down, for a person reading the list. */
  label: string;
  state: QueueUnitState;
  /** Where the text in the worked-on language came from, where that is recorded. */
  origin?: string;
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
  /**
   * Each missing or out-of-date text of the document, at any depth, by the same reading the
   * document's translation units are read by.
   *
   * @experimental
   */
  units?: QueueUnit[];
}

/**
 * How many texts each filter holds for the caller: the units a walk through every page of that
 * filter would show them, counted from those units and nothing else. `exact` is false where the
 * walk stopped short (a cap on the documents read, or a source that could not be read), and the
 * numbers are then a floor.
 *
 * A floor is not a total: it can be `{ all: 0 }` while work exists further back. A screen shows a
 * count whose `exact` is false as not fully counted, never as nothing to do.
 *
 * @experimental
 */
export interface QueueCounts {
  all: number;
  missing: number;
  outOfDate: number;
  exact: boolean;
}

/**
 * The queue's page. `nextCursor` travels the state back, so the request after
 * this one continues where it ended; its absence says this page was the last.
 */
export interface TranslationQueueResponse {
  items: QueueDocument[];
  meta: {
    /**
     * Each filter's count of texts, on the first page of a run (a request with no cursor).
     *
     * @experimental
     */
    counts?: QueueCounts;
    /** Documents left across every source whose count ran, including this page's. */
    total: number;
    limit: number;
    /** The cursor for the next page; absent when this page was the last. */
    nextCursor?: string;
    /** Sources this answer did not consult, named rather than dropped. */
    notConsulted?: string[];
    /** Sources that cannot answer the staleness half of the question, named separately. */
    unanswerable?: string[];
    unanswerableRemedy?: "migrate" | "sync";
  };
}

/**
 * One translatable field's state in the language being worked on.
 *
 * `mayBeOutOfDate` is a translation written before per-field origins were
 * recorded, on a document the language-level answer says is out of date: the
 * document needs review, but which of its fields moved cannot be told, so the
 * queue claims less than it knows rather than more.
 */
export const QUEUE_FIELD_STATES = [
  "missing",
  "outOfDate",
  "mayBeOutOfDate",
] as const;

export type QueueFieldState = (typeof QUEUE_FIELD_STATES)[number];
