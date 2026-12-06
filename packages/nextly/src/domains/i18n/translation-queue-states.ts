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

/** The queue's filter, as the reserved key carries it. */
export interface TranslationQueueWorkFilter {
  /** The language the work is missing in, or out of date for. */
  locale: string;
  /** Which work to keep. */
  work: TranslationQueueWork;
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
