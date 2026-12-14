/**
 * "Translation out of date": the For-you item the people who translated a document get when a
 * change to its source leaves their language behind.
 *
 * The item is about one language of one document, so its subject names both
 * ({@link translationSubjectId}): its link opens the document in that language, and its identity
 * is one item per person, document and language, which a later change replaces. It keeps the
 * language codes and a digest of the source values the language is behind, and nothing of the
 * document: the document and the languages are named when the item is shown, the document by its
 * title in the changed language as the reader may read it then ({@link readableHeadings}). A person who may no longer
 * read it is told nothing that names it, and a document deleted since is said to be gone.
 *
 * Recorded and marked read by the translation records (`provenance/out-of-date-notices`), once
 * the change that moved the source, or brought the language up to date, has committed.
 *
 * @experimental
 *
 * @module domains/i18n/translation-out-of-date-notice
 */
import { z } from "zod";

import { runDetachedFromRequest } from "../../auth/caller-scope";
import {
  bootedHeadingRegistries,
  headingKey,
  readableHeadings,
  type DocumentRef as HeadingRef,
} from "../../services/dashboard/readable-headings";
import {
  DOCUMENT_GONE,
  documentNoticeLinks,
  documentOf,
  documentSubjectId,
  liveSingleId,
  noticeReader,
  type DocumentSubject,
} from "../../services/lib/document-notices";
import { defineNoticeKind, type NoticeToJudge } from "../notices/notice-kinds";

import { appLocalization } from "./configured-locales";

/** What a translation item is about: one language of one document. */
export const TRANSLATION_SUBJECT_TYPE = "document-language";

/**
 * The one occurrence a translation item has: the item is the language's standing state, so a
 * later change of its source replaces it rather than adding another.
 */
export const TRANSLATION_OUT_OF_DATE_OCCURRENCE = "out-of-date";

/**
 * One language of a document as an item's subject: the language, then the document as every
 * document notice names it. The language goes first because a document's id may hold a colon and
 * a language code never does, so the code is everything before the first.
 */
export function translationSubjectId(
  document: DocumentSubject,
  locale: string
): string {
  return `${locale}:${documentSubjectId(document)}`;
}

/** A subject read back into its language and the document's subject; null for one naming none. */
export function translationSubjectOf(
  subjectId: string
): { locale: string; documentSubjectId: string } | null {
  const at = subjectId.indexOf(":");
  if (at <= 0) return null;
  const rest = subjectId.slice(at + 1);
  if (documentOf(rest) === null) return null;
  return { locale: subjectId.slice(0, at), documentSubjectId: rest };
}

/** What a translation item keeps, and what showing it fills in. */
const translationNoticeData = z.object({
  /** The language that is behind, by its code. */
  locale: z.string().min(1),
  /** The language whose change left it behind, by its code. */
  source: z.string().min(1),
  /**
   * A digest of the source values the language is behind: a later change of them is a changed
   * repeat, which brings the item back on top unread, and the same values again change nothing.
   */
  behind: z.string().min(1),
  /**
   * What the item last told the person their text is behind, by path: each source value as it
   * stood then (its fingerprint and write time), or null where the source held none. A later change
   * is news only where it differs from this; values brought up to date since simply drop out.
   */
  announced: z.record(z.string(), z.string().nullable()).optional(),
  /**
   * The document's title in the changed language as the reader may read it, filled in when the
   * item is shown to them; never stored, so no title outlives what they may read.
   */
  document: z.string().optional(),
  /** The two languages by the names the site gives them, filled in when the item is shown. */
  language: z.string().optional(),
  sourceLanguage: z.string().optional(),
});

export type TranslationNoticeData = z.infer<typeof translationNoticeData>;

/** A language by the name the site gives it now; its code where it gives none. */
function languageName(code: string): string {
  const configured = appLocalization()?.locales.find(
    locale => locale.code === code
  );
  return configured?.label ?? code;
}

/**
 * Each item's document, read in the language whose change the item reports, as the heading read
 * keys it: the item names the document by the title that changed ("About us" needs Urdu updated),
 * as the agreed Inbox row does. None for a subject naming no document.
 */
function headingRefOf(
  notice: NoticeToJudge<TranslationNoticeData>
): HeadingRef | null {
  const subject = translationSubjectOf(notice.subjectId);
  if (subject === null) return null;
  const document = documentOf(subject.documentSubjectId);
  if (document === null) return null;
  return {
    kind: document.kind,
    slug: document.slug,
    entryId: document.entryId,
    locale: notice.data.source,
  };
}

/**
 * `named` without the Singles whose document is gone, asked without creating it
 * ({@link liveSingleId}): reading a Single's heading would make its document again, and showing an
 * item must never write content.
 */
async function withoutGoneSingles<T extends { ref: HeadingRef }>(
  named: readonly T[]
): Promise<T[]> {
  const live = new Map<string, string | null>();
  for (const { ref } of named) {
    if (ref.kind === "single" && !live.has(ref.slug)) {
      live.set(ref.slug, await liveSingleId(ref.slug));
    }
  }
  return named.filter(
    ({ ref }) => ref.kind !== "single" || live.get(ref.slug) === ref.entryId
  );
}

/**
 * The items among `notices` whose document `userId` may read now in the language whose change the
 * item reports, each with the document's title as they read it there and both languages named. None for an account
 * that is gone or deactivated. Detached from any request: the question is the reader's, whoever's
 * request shows the item.
 */
async function readableTranslationNotices(
  userId: string,
  notices: readonly NoticeToJudge<TranslationNoticeData>[]
): Promise<Map<string, TranslationNoticeData>> {
  const user = await noticeReader(userId);
  if (user === null) return new Map();
  const named = await withoutGoneSingles(
    notices.flatMap(notice => {
      const ref = headingRefOf(notice);
      return ref === null ? [] : [{ notice, ref }];
    })
  );
  const headings = await runDetachedFromRequest(() =>
    readableHeadings(
      named.map(each => each.ref),
      { user },
      bootedHeadingRegistries()
    )
  );
  const shown = new Map<string, TranslationNoticeData>();
  for (const { notice, ref } of named) {
    const heading = headings.get(headingKey(ref));
    if (heading === undefined) continue;
    shown.set(notice.id, {
      ...notice.data,
      document: heading.title,
      language: languageName(notice.data.locale),
      sourceLanguage: languageName(notice.data.source),
    });
  }
  return shown;
}

/**
 * Each item's page: its document's edit page, opened in the item's language. A document deleted
 * since has none, and the item says so.
 */
async function translationNoticeLinks(
  subjectIds: readonly string[]
): Promise<Map<string, string>> {
  const subjects = subjectIds.flatMap(subjectId => {
    const subject = translationSubjectOf(subjectId);
    return subject === null ? [] : [{ subjectId, ...subject }];
  });
  const pages = await documentNoticeLinks([
    ...new Set(subjects.map(subject => subject.documentSubjectId)),
  ]);
  const links = new Map<string, string>();
  for (const { subjectId, locale, documentSubjectId: document } of subjects) {
    const page = pages.get(document);
    if (page !== undefined) {
      links.set(subjectId, `${page}?locale=${encodeURIComponent(locale)}`);
    }
  }
  return links;
}

/** What the item says, as the Inbox lists it and its summary email names it. */
export function translationNoticeTitle(data: TranslationNoticeData): string {
  const document =
    data.document === undefined ? "A document" : `“${data.document}”`;
  return `${document} needs ${data.language ?? data.locale} updated after the ${data.sourceLanguage ?? data.source} change`;
}

export const TRANSLATION_OUT_OF_DATE_NOTICE =
  defineNoticeKind<TranslationNoticeData>({
    key: "translations.out-of-date",
    // What someone's change means for the reader's own work: listed in For you.
    intent: "activity",
    label: "Translations out of date",
    subjectType: TRANSLATION_SUBJECT_TYPE,
    // A translator catches up on a day's changes at once: one summary a day, not an email per
    // change of the source.
    channels: { inApp: true, email: true, emailTiming: "daily" },
    data: translationNoticeData,
    render: data => ({ title: translationNoticeTitle(data) }),
    link: translationNoticeLinks,
    readable: readableTranslationNotices,
    goneText: DOCUMENT_GONE,
  });
