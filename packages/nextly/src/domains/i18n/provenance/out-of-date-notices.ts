/**
 * Who hears that a translation is out of date, and when the item about it is over.
 *
 * After a write that puts one language of a document live, the document's out-of-date records are
 * read once: each person whose values in another language that language's change left behind, while
 * they may still update that language of the document, gets a "Translation out of date" item. After
 * any such write, or a review that marks a translation right against its source, each language the
 * translation overview no longer calls out of date has its item marked read, for everyone who has it.
 *
 * Done once the change has committed (`afterCommit`), on the pool: a change rolled back tells
 * nobody, and the access questions asked here never wait behind the write's own transaction. A
 * failure is logged, never thrown: the change it reports has already been made, and telling
 * people about it must never undo it. One person's failure leaves the others told, and telling
 * and marking read fail apart.
 *
 * @experimental
 *
 * @module domains/i18n/provenance/out-of-date-notices
 */
import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { runDetachedFromRequest } from "../../../auth/caller-scope";
import { runAsPrincipal } from "../../../auth/principal-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { container } from "../../../di/container";
import { getNextlyLogger } from "../../../observability/logger";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../schemas/translation-provenance";
import { noticeReader } from "../../../services/lib/document-notices";
import { noticesReadyFor } from "../../../services/lib/notices-ready";
import { afterCommit } from "../../../shared/lib/run-adapter-transaction";
import type { NoticesService } from "../../notices/notices-service";
import { appLocalization } from "../configured-locales";
import {
  mayUpdateIn,
  readDocumentIn,
  type TranslatedDocument,
} from "../pipeline/document-access";
import {
  TRANSLATION_OUT_OF_DATE_NOTICE,
  TRANSLATION_OUT_OF_DATE_OCCURRENCE,
  translationSubjectId,
  translationSubjectOf,
} from "../translation-out-of-date-notice";

import { outOfDateRecordsOf, type OutOfDateRecord } from "./field-status";
import type { SourceDocument } from "./source-text";

/** What changed: one language of one document, and who changed it, where a person or key did. */
export interface TranslationChange {
  document: SourceDocument;
  /** The language the change put live, or the translation a review marked right. */
  locale: string;
  changedBy?: RequestActor;
  /**
   * A review that marked a translation right: it changed no value, so it tells nobody, and only
   * marks read what it brought up to date.
   */
  reviewOnly?: boolean;
}

/**
 * Settle the document's translation items once the change that called this has committed: held
 * until then where it runs inside a transaction, run now where none is open.
 *
 * @experimental
 */
export async function settleTranslationNoticesAfterCommit(
  change: TranslationChange
): Promise<void> {
  if (!container.has("adapter")) return;
  await afterCommit(container.get<DrizzleAdapter>("adapter"), () =>
    settleTranslationNotices(change)
  );
}

/** Logs a failure of this work, which is never thrown. */
function logFailure(stage: string, error: unknown): void {
  getNextlyLogger().error({
    kind: "translation-notice-failed",
    stage,
    message: error instanceof Error ? error.message : String(error),
  });
}

/** {@link settleTranslationNoticesAfterCommit}'s work. */
async function settleTranslationNotices(
  change: TranslationChange
): Promise<void> {
  let notices: NoticesService | null;
  try {
    notices = await noticesReadyFor(TRANSLATION_OUT_OF_DATE_NOTICE);
  } catch (error) {
    logFailure("ready", error);
    return;
  }
  if (notices === null) return;
  const overview = memoized(() => translationOverviewOf(change));
  if (change.reviewOnly !== true) {
    try {
      // Detached from the request and from any plugin principal the change was made as: each
      // translator is judged on their own authority, never the changer's.
      await runDetachedFromRequest(() =>
        runAsPrincipal(null, () => tellTranslators(notices, change, overview))
      );
    } catch (error) {
      logFailure("tell", error);
    }
  }
  try {
    await markCaughtUp(notices, change);
  } catch (error) {
    logFailure("mark-read", error);
  }
}

/** `load` run at most once, and only when first asked. */
function memoized<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return () => (loaded ??= load());
}

/** Each language's state as the translation overview gives it: its status, and whether it is behind. */
type TranslationOverview = ReadonlyMap<
  string,
  { status?: unknown; stale?: unknown }
>;

/**
 * The document's translation overview, as the translation pages read it, as the site itself: the
 * one answer to "is this language out of date" (`languageOutOfDateSql`, by its records or, where
 * they cannot say, its language-level stamp), and each language's draft or published state. Empty
 * for a document that is gone.
 */
async function translationOverviewOf(
  change: TranslationChange
): Promise<TranslationOverview> {
  const read = await readDocumentIn(
    translatedDocument(change.document),
    { overrideAccess: true },
    change.locale,
    { everyLanguage: true }
  );
  const languages = read?._translations;
  if (typeof languages !== "object" || languages === null) return new Map();
  return new Map(
    Object.entries(languages as Record<string, unknown>).flatMap(
      ([locale, state]) =>
        typeof state === "object" && state !== null
          ? [[locale, state as { status?: unknown; stale?: unknown }]]
          : []
    )
  );
}

/**
 * Whether the change put its language live for readers: published, or saved where the document has
 * no draft and published states (each save is its publish). A save of a document never published
 * also writes live values, but they are a draft to everyone: it tells nobody.
 */
function changeIsPublished(
  change: TranslationChange,
  overview: TranslationOverview
): boolean {
  if (!overview.has(change.locale)) return false;
  const status = overview.get(change.locale)?.status;
  return status === undefined || status === "published";
}

/** The codes of the languages the site has now. */
function siteLanguages(): string[] {
  return (appLocalization()?.locales ?? []).map(locale => locale.code);
}

/** The values each person wrote that one language's change left behind, by language. */
type BehindByLanguage = Map<string, Map<string, Set<string>>>;

/**
 * Each language the change left behind, with each person who wrote a value of it the change left
 * out of date, and which values: out-of-date records made from the changed language. A value
 * written by no known person (before origins were recorded, by an import, a key or a plugin's
 * person) tells nobody, and neither does a language the site no longer has: Settings keeps a
 * removed language's content and records, but nobody edits it, and its item could never be
 * opened in it or marked read.
 */
function translatorsByLanguage(
  change: TranslationChange,
  records: readonly OutOfDateRecord[]
): BehindByLanguage {
  const languages = new Set(siteLanguages());
  const behind: BehindByLanguage = new Map();
  for (const record of records) {
    if (record.sourceLocale !== change.locale) continue;
    if (record.locale === change.locale) continue;
    if (!languages.has(record.locale)) continue;
    if (record.actorKind !== "user" || record.actorId === null) continue;
    const people = behind.get(record.locale) ?? new Map<string, Set<string>>();
    const paths = people.get(record.actorId) ?? new Set<string>();
    paths.add(record.fieldPath);
    people.set(record.actorId, paths);
    behind.set(record.locale, people);
  }
  return behind;
}

/** One live value of the changed language: its fingerprint and when it was written. */
interface SourceValue {
  fingerprint: string;
  writtenAt: number | null;
}

/** The changed language's live values of the document, by path, read once. */
async function sourceValuesOf(
  adapter: DrizzleAdapter,
  change: TranslationChange
): Promise<Map<string, SourceValue>> {
  const rows = await adapter.select<{
    fieldPath: string;
    valueFingerprint: string;
    writtenAt: unknown;
  }>(TRANSLATION_PROVENANCE_TABLE, {
    columns: ["fieldPath", "valueFingerprint", "writtenAt"],
    where: {
      and: [
        { column: "scopeKind", op: "=", value: change.document.scopeKind },
        { column: "scopeSlug", op: "=", value: change.document.scopeSlug },
        { column: "entryId", op: "=", value: change.document.entryId },
        { column: "locale", op: "=", value: change.locale },
        { column: "partState", op: "=", value: "live" },
      ],
    },
  });
  return new Map(
    rows.map(row => [
      row.fieldPath,
      {
        fingerprint: row.valueFingerprint,
        writtenAt: writtenTime(row.writtenAt),
      },
    ])
  );
}

/**
 * What one person's text is behind, as their item tells them: each path's source value, by the
 * language it is in, its fingerprint and when it was written, or null where the source holds none
 * any more. One item covers a person's whole language, whatever each of its texts was made from,
 * so it keeps every source's entries: a change of one source never drops another's.
 */
type Announcement = Record<string, string | null>;

/**
 * The source values `paths` are behind now, as an item announces them. A save that leaves a value
 * as it was keeps its record, so it announces the same; a value written again announces anew, even
 * one back to a text announced before (a change undone, then made again).
 */
function announcementOf(
  change: TranslationChange,
  sources: ReadonlyMap<string, SourceValue>,
  paths: ReadonlySet<string>
): Announcement {
  return Object.fromEntries(
    [...paths].sort().map(path => {
      const value = sources.get(path);
      return [
        path,
        value === undefined
          ? null
          : `${change.locale}:${value.fingerprint}@${value.writtenAt ?? ""}`,
      ];
    })
  );
}

/** A digest of an announcement, the part of an item's snapshot that says it is new. */
function announcementDigest(
  change: TranslationChange,
  announcement: Announcement
): string {
  return createHash("sha256")
    .update(JSON.stringify([change.locale, announcement]))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Whether `now` says anything the person's item did not: a value they are behind that it never
 * announced, or one that has changed since it did. Values brought up to date since drop out of
 * `now` and say nothing, nor does a value someone else's text is behind.
 */
function announcesNews(
  now: Announcement,
  announced: Announcement | undefined
): boolean {
  if (announced === undefined) return true;
  return Object.entries(now).some(
    ([path, value]) =>
      !Object.hasOwn(announced, path) || announced[path] !== value
  );
}

/** A record's write time as one value on every dialect: drivers give a Date, a string or a number. */
function writtenTime(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

/** The document as the update gate asks of it. */
function translatedDocument(document: SourceDocument): TranslatedDocument {
  return document.scopeKind === "collection"
    ? { kind: "collection", slug: document.scopeSlug, id: document.entryId }
    : { kind: "single", slug: document.scopeSlug };
}

/**
 * Whether the person `userId` may still update `locale` of the document: their account active,
 * and the update gate letting them, as their own save in that language would be judged.
 */
async function mayStillTranslate(
  userId: string,
  document: SourceDocument,
  locale: string
): Promise<boolean> {
  const user = await noticeReader(userId);
  if (user === null) return false;
  return mayUpdateIn(translatedDocument(document), { user }, locale);
}

/**
 * The people of one language to tell, each with what their item announces once told: those with no
 * item yet (a document published only now, a person who could not update it before), and those
 * whose item has not announced what they are behind now. Someone whose item already says it hears
 * nothing more, however many of their values were brought up to date since, and whatever else
 * changed: their item is about the values they are behind, and only a new one is news. A person
 * told keeps what their item announced of every other value, made from another language included,
 * with this change's values laid over it.
 */
async function peopleToTell(
  notices: NoticesService,
  change: TranslationChange,
  locale: string,
  people: ReadonlyMap<string, ReadonlySet<string>>,
  sources: ReadonlyMap<string, SourceValue>
): Promise<Array<[string, Announcement]>> {
  const now = [...people].map(([userId, paths]): [string, Announcement] => [
    userId,
    announcementOf(change, sources, paths),
  ]);
  const items = await notices.recordedData(
    TRANSLATION_OUT_OF_DATE_NOTICE,
    now.map(([userId]) => ({
      userId,
      subjectId: translationSubjectId(change.document, locale),
      occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    }))
  );
  return now.flatMap(
    ([userId, announcement], at): Array<[string, Announcement]> => {
      const announced = items[at]?.data?.announced;
      return announcesNews(announcement, announced)
        ? [[userId, { ...announced, ...announcement }]]
        : [];
    }
  );
}

/**
 * Who the change left behind, by language, with the changed language's live values their items
 * announce; null where nobody is, or the changed language is not published.
 */
async function translatorsBehind(
  change: TranslationChange,
  overview: () => Promise<TranslationOverview>
): Promise<{
  behind: BehindByLanguage;
  sources: Map<string, SourceValue>;
} | null> {
  const adapter = container.get<DrizzleAdapter>("adapter");
  const records = await outOfDateRecordsOf(
    adapter.getDrizzle<never>(),
    adapter.dialect,
    change.document
  );
  const behind = translatorsByLanguage(change, records);
  if (behind.size === 0 || !changeIsPublished(change, await overview())) {
    return null;
  }
  return { behind, sources: await sourceValuesOf(adapter, change) };
}

/**
 * Give each translator of a language the change left behind their item, where their account is
 * active and they may still update that language of the document, as their own save would be
 * judged, and only once the changed language is published. The person who made the change is not
 * told of it. One person's failure is logged and leaves the others told.
 */
async function tellTranslators(
  notices: NoticesService,
  change: TranslationChange,
  overview: () => Promise<TranslationOverview>
): Promise<void> {
  const found = await translatorsBehind(change, overview);
  if (found === null) return;
  const { behind, sources } = found;
  const actor =
    change.changedBy?.type === "user" ? (change.changedBy.id ?? null) : null;
  for (const [locale, people] of behind) {
    for (const [userId, announced] of await peopleToTell(
      notices,
      change,
      locale,
      people,
      sources
    )) {
      if (userId === actor) continue;
      try {
        await tellOne(notices, change, { userId, locale, actor }, announced);
      } catch (error) {
        logFailure("tell-person", error);
      }
    }
  }
}

/**
 * Give one translator their item about one language, where they may still update it, announcing
 * what their text is behind.
 */
async function tellOne(
  notices: NoticesService,
  change: TranslationChange,
  to: { userId: string; locale: string; actor: string | null },
  announced: Announcement
): Promise<void> {
  if (!(await mayStillTranslate(to.userId, change.document, to.locale))) {
    return;
  }
  await notices.record({
    kind: TRANSLATION_OUT_OF_DATE_NOTICE,
    userId: to.userId,
    subjectId: translationSubjectId(change.document, to.locale),
    occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    data: {
      locale: to.locale,
      source: change.locale,
      behind: announcementDigest(change, announced),
      announced,
    },
    actor: to.actor,
  });
}

/**
 * Mark read, for everyone, the item of each of the site's languages the translation overview no
 * longer calls out of date. The overview is read only where such an item is still unread, and read
 * afresh, after `asOf`: every item recorded by then, this settlement's own and one a concurrent
 * change recorded, is judged against a state at least as new as it, so neither a language caught up
 * meanwhile keeps an unread item nor a language left behind meanwhile loses one. An item recorded
 * after `asOf` is left to the settlement of the change that recorded it.
 */
async function markCaughtUp(
  notices: NoticesService,
  change: TranslationChange
): Promise<void> {
  const asOf = new Date();
  const locales = siteLanguages();
  await notices.markReadForSubjects({
    kind: TRANSLATION_OUT_OF_DATE_NOTICE,
    subjectIds: locales.map(locale =>
      translationSubjectId(change.document, locale)
    ),
    occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    recordedBy: asOf,
    over: async unread => {
      const languages = await translationOverviewOf(change);
      return new Set(
        unread.filter(subjectId => {
          const locale = translationSubjectOf(subjectId)?.locale;
          return (
            locale !== undefined &&
            languages.has(locale) &&
            languages.get(locale)?.stale !== true
          );
        })
      );
    },
  });
}
