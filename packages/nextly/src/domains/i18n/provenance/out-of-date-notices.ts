/**
 * Who hears that a translation is out of date, and when the item about it is over.
 *
 * After a write that puts languages of a document live, the document's out-of-date records are
 * read once: each person whose values in another language those changes left behind, while they
 * may still update that language of the document, gets a "Translation out of date" item. After
 * any such write, or a review that marks a translation right against its source, each language the
 * translation overview no longer calls out of date has its item marked read, for everyone who has
 * it.
 *
 * A changed language counts only where readers are served it once the write commits, as the read
 * path decides (`readPartIsLive`): the document's state, a due release's decision, and a
 * language's own state where it keeps one. Telling happens at a write and nowhere else: a release
 * that comes due reveals a draft to readers but tells nobody by itself. Its translators hear of a
 * change at the next save that changes or publishes that change's language (a settlement judges
 * only the languages its own write changed or put live, so a save of another language does not
 * tell of it), or when the release's run writes the published status, which settles as any
 * publish does.
 *
 * Done once the change has committed (`afterCommit`), on the pool: a change rolled back tells
 * nobody, and the access questions asked here never wait behind the write's own transaction. A
 * failure is logged, never thrown: the change it reports has already been made, and telling
 * people about it must never undo it. One person's failure leaves the others told, and telling
 * and marking read fail apart.
 *
 * A change of several languages of one document (publishing every language, a save to every
 * language) runs inside {@link settleTogether}, and its languages are settled in one pass, however
 * many there are: the records, the source values and the translation overview are each read once.
 *
 * @experimental
 *
 * @module domains/i18n/provenance/out-of-date-notices
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { runDetachedFromRequest } from "../../../auth/caller-scope";
import { runAsPrincipal } from "../../../auth/principal-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { getService } from "../../../di";
import { container } from "../../../di/container";
import { getNextlyLogger } from "../../../observability/logger";
import { loadNextModule, requireNextApi } from "../../../runtime/next-api";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../schemas/translation-provenance";
import { noticeReader } from "../../../services/lib/document-notices";
import { noticesReadyFor } from "../../../services/lib/notices-ready";
import { afterCommit } from "../../../shared/lib/run-adapter-transaction";
import { API_KEYS_TABLE } from "../../auth/api-key-expiry-notice";
import type { NoticesService } from "../../notices/notices-service";
import { releaseVisibilityFor } from "../../releases/release-visibility";
import { readPartIsLive } from "../../versions/part-liveness";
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

import { decidedOnce } from "./decided-once";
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
 * One change waiting for its transaction: confirmed once the part of the transaction that made it
 * has committed, and never where that part, or the transaction around it, rolled back.
 */
interface PendingChange {
  change: TranslationChange;
  confirmed: boolean;
}

/**
 * The changes one {@link settleTogether} gathers, in the order they were made, settled together
 * once they have committed. Closed once its settlement is queued: a change made after that, by
 * work the gathered change started and did not wait for, is settled on its own. Settled once its
 * pass has taken the changes confirmed by then: one that joined in time but commits later, in a
 * transaction of work it did not wait for, is settled on its own once it commits.
 */
interface Batch {
  changes: PendingChange[];
  closed: boolean;
  settled: boolean;
}

/** The batch the calling flow's changes join, while a {@link settleTogether} is gathering them. */
const gathering = new AsyncLocalStorage<Batch>();

/** The batch the calling flow's changes join now, if one is gathering. */
function openBatch(): Batch | undefined {
  const batch = gathering.getStore();
  return batch !== undefined && !batch.closed ? batch : undefined;
}

/**
 * Settle the document's translation items once the change that called this has committed: held
 * until then where it runs inside a transaction, run now where none is open. Inside a
 * {@link settleTogether} the change joins the batch it gathers instead, settled with the rest.
 *
 * Sends no statement: the change it reports may still be in its transaction.
 *
 * @experimental
 */
export async function settleTranslationNoticesAfterCommit(
  change: TranslationChange
): Promise<void> {
  if (!container.has("adapter")) return;
  const adapter = container.get<DrizzleAdapter>("adapter");
  const joined = openBatch();
  const batch = joined ?? { changes: [], closed: false, settled: false };
  const pending: PendingChange = { change, confirmed: false };
  batch.changes.push(pending);
  // Held to the commit of the part that made the change, and dropped by the adapter where that
  // part or the transaction around it rolls back: the batch settles only what was kept. A change
  // that commits after its batch has settled is settled on its own, then.
  await afterCommit(adapter, async () => {
    pending.confirmed = true;
    if (batch.settled) {
      await settleWaitingAtMost({
        changes: [pending],
        closed: true,
        settled: false,
      });
    }
  });
  if (joined === undefined) await settleOnceCommitted(adapter, batch);
}

/**
 * Run `work`, a change of several languages of one document, so that the languages it settles
 * ({@link settleTranslationNoticesAfterCommit}) are settled in one pass once it commits. A
 * `settleTogether` inside another joins the outer one, which settles them all.
 *
 * The pass follows `work` whatever its outcome, and settles only the changes that committed:
 * `work` may have committed before it failed (an after-hook that throws once its transaction is
 * done), and a change rolled back is never confirmed. Inside a transaction the pass is held to its
 * commit and sends nothing now; outside one, it runs here, after `work`, before this returns. It
 * never fails `work`: `work`'s own result or error reaches the caller unchanged.
 *
 * @experimental
 */
export async function settleTogether<T>(work: () => Promise<T>): Promise<T> {
  if (openBatch() !== undefined) return work();
  const batch: Batch = { changes: [], closed: false, settled: false };
  try {
    return await gathering.run(batch, work);
  } finally {
    try {
      if (container.has("adapter")) {
        await settleOnceCommitted(
          container.get<DrizzleAdapter>("adapter"),
          batch
        );
      }
    } catch (error) {
      logFailure("queue", error);
    } finally {
      batch.closed = true;
    }
  }
}

/**
 * Queue the batch's settlement after every change it gathered: the adapter runs held effects in the
 * order they were held, so each change's confirmation has run, or been dropped, by then.
 */
async function settleOnceCommitted(
  adapter: DrizzleAdapter,
  batch: Batch
): Promise<void> {
  batch.closed = true;
  if (batch.changes.length === 0) return;
  await afterCommit(adapter, () => settleWaitingAtMost(batch));
}

/**
 * How long one translator's access check may take before they are skipped and logged. A rule that
 * waits on something that never answers would otherwise hold the settlement, and every translator
 * after them, for good. Longer than the 2 s a rule may take to answer at boot: there a slow rule
 * holds the boot, while here the change no longer waits ({@link SETTLEMENT_WAIT_MS}), and a person
 * skipped because a real rule was slow under load hears nothing until the source changes again.
 */
const PERSON_CHECK_MS = 10_000;

/**
 * How long a change waits for its whole settlement, however many documents it settles, before it
 * returns: past this the settlement, marking read included, goes on behind it, its failures still
 * logged, and since every check in it is bounded, it ends.
 */
const SETTLEMENT_WAIT_MS = 5_000;

const deadlines = { personMs: PERSON_CHECK_MS, waitMs: SETTLEMENT_WAIT_MS };

/**
 * For a test of a check that never answers: shorter deadlines, so it need not wait out the
 * product's; called with nothing, the product's again.
 *
 * @experimental
 */
export function settlementDeadlinesForTests(
  set: { personMs: number; waitMs: number } | undefined
): void {
  deadlines.personMs = set?.personMs ?? PERSON_CHECK_MS;
  deadlines.waitMs = set?.waitMs ?? SETTLEMENT_WAIT_MS;
}

const PAST_DEADLINE = Symbol("past-deadline");

/**
 * `work`'s answer, or {@link PAST_DEADLINE} once `ms` has passed first. The work is not stopped,
 * only no longer waited for: a rejection it gives later is marked handled here, so it never ends
 * the process, and the timer never holds the process open.
 */
async function within<T>(
  work: Promise<T>,
  ms: number
): Promise<T | typeof PAST_DEADLINE> {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const past = new Promise<typeof PAST_DEADLINE>(resolve => {
    timer = setTimeout(() => resolve(PAST_DEADLINE), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, past]);
  } finally {
    clearTimeout(timer);
  }
}

/** The settlements under way, so a test can wait for one the change no longer waits for. */
const settling = new Set<Promise<void>>();

/**
 * Settle `batch`, waiting at most {@link SETTLEMENT_WAIT_MS}: the change that queued it returns
 * then, and the settlement finishes behind it. Inside a Next.js request it is handed to `after()`,
 * which keeps a serverless invocation alive for it (`waitUntil`); elsewhere it simply runs on.
 */
async function settleWaitingAtMost(batch: Batch): Promise<void> {
  const settlement = settleBatch(batch).finally(() => {
    settling.delete(settlement);
  });
  settling.add(settlement);
  if ((await within(settlement, deadlines.waitMs)) === PAST_DEADLINE) {
    keepAliveAfterResponse(settlement);
    getNextlyLogger().warn({
      kind: "translation-notice-slow",
      message: "Telling translators goes on after the change returned.",
    });
  }
}

/**
 * Hand `work` to Next.js's `after()`, so a serverless host keeps the invocation for it once the
 * response is sent. Without Next, or outside a request (where `after()` throws), it runs on as it
 * is: nothing here may fail the change.
 */
function keepAliveAfterResponse(work: Promise<void>): void {
  try {
    const next = loadNextModule("next/server");
    if (next === null) return;
    requireNextApi<(callback: () => Promise<void>) => void>(
      next,
      "next/server",
      "after"
    )(() => work);
  } catch {
    // No request to extend: the settlement runs on in this process.
  }
}

/** How many settlements are under way: for a test that a change returned before its own ended. */
export function settlementsRunningForTests(): number {
  return settling.size;
}

/** Once every settlement under way has ended: for a test to wait out what a change left running. */
export async function settledForTests(): Promise<void> {
  while (settling.size > 0) await Promise.allSettled([...settling]);
}

/** Logs a failure of this work, which is never thrown. */
function logFailure(stage: string, error: unknown): void {
  getNextlyLogger().error({
    kind: "translation-notice-failed",
    stage,
    message: error instanceof Error ? error.message : String(error),
  });
}

/**
 * The batch's committed changes, settled document by document. Marked settled as it takes them,
 * so a change confirmed after this settles on its own.
 */
async function settleBatch(batch: Batch): Promise<void> {
  batch.settled = true;
  const byDocument = new Map<string, TranslationChange[]>();
  for (const { change, confirmed } of batch.changes) {
    if (!confirmed) continue;
    const key = documentKey(change.document);
    byDocument.set(key, [...(byDocument.get(key) ?? []), change]);
  }
  for (const changes of byDocument.values()) {
    try {
      await settleDocument(changes);
    } catch (error) {
      logFailure("settle", error);
    }
  }
}

/** One key per document. */
function documentKey(document: SourceDocument): string {
  return JSON.stringify([
    document.scopeKind,
    document.scopeSlug,
    document.entryId,
  ]);
}

/**
 * The changes of one document that tell anyone: each language with a change that was not only a
 * review, in the order {@link languageOrder} gives, and who made them.
 */
interface DocumentChanges {
  document: SourceDocument;
  /** The changed languages that tell, in the site's order: the default first. */
  locales: string[];
  /** Who made each changed language's latest change, where a person or a key did. */
  changedBy: Map<string, RequestActor>;
}

/** The site's languages in the order an item names its source by: the default first, then as configured. */
function languageOrder(): string[] {
  const localization = appLocalization();
  const codes = (localization?.locales ?? []).map(locale => locale.code);
  const first = localization?.defaultLocale;
  return first !== undefined && codes.includes(first)
    ? [first, ...codes.filter(code => code !== first)]
    : codes;
}

/** `locales` in the site's order ({@link languageOrder}), any it no longer has last. */
function inSiteOrder(locales: Iterable<string>): string[] {
  const order = languageOrder();
  const rank = (code: string) => {
    const at = order.indexOf(code);
    return at < 0 ? order.length : at;
  };
  return [...new Set(locales)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b)
  );
}

/** What `changes`, one document's, ask to be told: a review alone tells nobody. */
function changesThatTell(
  changes: readonly TranslationChange[]
): DocumentChanges {
  const changedBy = new Map<string, RequestActor>();
  const locales: string[] = [];
  for (const change of changes) {
    if (change.reviewOnly === true) continue;
    locales.push(change.locale);
    if (change.changedBy !== undefined) {
      changedBy.set(change.locale, change.changedBy);
    }
  }
  return {
    document: changes[0].document,
    locales: inSiteOrder(locales),
    changedBy,
  };
}

/**
 * Settle one document after the changes of it that committed: tell the translators the changes
 * left behind, then mark read what is no longer out of date.
 */
async function settleDocument(
  changes: readonly TranslationChange[]
): Promise<void> {
  let notices: NoticesService | null;
  try {
    notices = await noticesReadyFor(TRANSLATION_OUT_OF_DATE_NOTICE);
  } catch (error) {
    logFailure("ready", error);
    return;
  }
  if (notices === null) return;
  const told = changesThatTell(changes);
  if (told.locales.length > 0) {
    try {
      // Detached from the request and from any plugin principal the change was made as: each
      // translator is judged on their own authority, never the changer's.
      await runDetachedFromRequest(() =>
        runAsPrincipal(null, () => tellTranslators(notices, told))
      );
    } catch (error) {
      logFailure("tell", error);
    }
  }
  try {
    await markCaughtUp(notices, changes[0]);
  } catch (error) {
    logFailure("mark-read", error);
  }
}

/** The document as the translation overview gives it: each language it has, and whether it is behind. */
interface TranslationOverview {
  languages: ReadonlyMap<string, { stale?: unknown }>;
}

/**
 * The document's translation overview, as the translation pages read it, as the site itself: the
 * one answer to "is this language out of date" (`languageOutOfDateSql`, by its records or, where
 * they cannot say, its language-level stamp). Empty for a document that is gone.
 */
async function translationOverviewOf(
  document: SourceDocument,
  locale: string
): Promise<TranslationOverview> {
  const read = await readDocumentIn(
    translatedDocument(document),
    { overrideAccess: true },
    locale,
    { everyLanguage: true }
  );
  const languages = read?._translations;
  if (typeof languages !== "object" || languages === null) {
    return { languages: new Map() };
  }
  return {
    languages: new Map(
      Object.entries(languages as Record<string, unknown>).flatMap(
        ([code, state]) =>
          typeof state === "object" && state !== null
            ? [[code, state as { stale?: unknown }]]
            : []
      )
    ),
  };
}

/**
 * Which of `locales` of the document readers are served now, asked of the read path's own rule
 * (`readPartIsLive`): its main row's state, what a due release reveals or withdraws, and, where
 * each language keeps its own state, that language's. A document whose collection or Single is
 * gone is served in no language, and so is a language the site no longer has.
 *
 * The due releases are asked once for the document, not once per language: every language is
 * judged by the same decisions at the same instant.
 */
async function languagesServed(
  adapter: DrizzleAdapter,
  document: SourceDocument,
  locales: readonly string[]
): Promise<string[]> {
  const entity = await entityForRead(document);
  if (entity === null) return [];
  const now = new Date();
  const visibility = decidedOnce(releaseVisibilityFor(adapter));
  const site = new Set(siteLanguages());
  const served: string[] = [];
  for (const locale of locales) {
    // Readers can ask only for the site's languages: one it removed is served to nobody.
    if (!site.has(locale)) continue;
    const live = await readPartIsLive({
      adapter,
      scopeKind: document.scopeKind,
      entity,
      entryId: document.entryId,
      part: locale,
      defaultLocale: appLocalization()?.defaultLocale ?? null,
      visibility,
      now,
    });
    if (live) served.push(locale);
  }
  return served;
}

/**
 * The document's collection or Single, as registered, read through the registry's row cache: a
 * collection with `getCollectionBySlugForRead`, a Single with `getSingleBySlug`, which reads
 * through the same cache outside a transaction. It spares a query per settlement.
 *
 * The record decides which notices are written, not the change: that has committed before this
 * runs. A cached record can trail a change another instance made to the collection (its Draft/
 * Published lifecycle, its languages or its table) by up to `REGISTRY_ROW_STALENESS_MS`, about 2
 * s; a settlement in that window may write an item the newer record would not, or leave one out,
 * and never changes content. A Single's settlement has always read it so, and the history read
 * decides which part is live from the same cached read (`registryEntityOf` in
 * `api/versions-access.ts`, this lookup's twin).
 */
function entityForRead(document: SourceDocument) {
  return document.scopeKind === "collection"
    ? getService("collectionRegistryService").getCollectionBySlugForRead(
        document.scopeSlug
      )
    : getService("singleRegistryService").getSingleBySlug(document.scopeSlug);
}

/** The codes of the languages the site has now. */
function siteLanguages(): string[] {
  return (appLocalization()?.locales ?? []).map(locale => locale.code);
}

/**
 * The values each person wrote that the changes left behind, by the language they are in: each
 * value's path, with the changed language it was made from.
 */
type BehindByLanguage = Map<string, Map<string, Map<string, string>>>;

/**
 * Each language the changes left behind, with each person who wrote a value of it a change left
 * out of date, and which values: out-of-date records made from a changed language. A value written
 * by no known person (before origins were recorded, by an import, a key or a plugin's person)
 * tells nobody, and neither does a language the site no longer has: Settings keeps a removed
 * language's content and records, but nobody edits it, and its item could never be opened in it
 * or marked read.
 */
function translatorsByLanguage(
  changed: ReadonlySet<string>,
  records: readonly OutOfDateRecord[]
): BehindByLanguage {
  const languages = new Set(siteLanguages());
  const behind: BehindByLanguage = new Map();
  for (const record of records) {
    const told = toldOf(record, changed, languages);
    if (told === null) continue;
    const people =
      behind.get(record.locale) ?? new Map<string, Map<string, string>>();
    const paths = people.get(told.userId) ?? new Map<string, string>();
    paths.set(record.fieldPath, told.source);
    people.set(told.userId, paths);
    behind.set(record.locale, people);
  }
  return behind;
}

/**
 * Who a record tells, and of which changed language: the person who wrote a value of one of the
 * site's languages, made from a changed language; null for any other record.
 */
function toldOf(
  record: OutOfDateRecord,
  changed: ReadonlySet<string>,
  languages: ReadonlySet<string>
): { userId: string; source: string } | null {
  const source = record.sourceLocale;
  if (source === null || !changed.has(source) || record.locale === source) {
    return null;
  }
  if (!languages.has(record.locale)) return null;
  if (record.actorKind !== "user" || record.actorId === null) return null;
  return { userId: record.actorId, source };
}

/** One live value of a changed language: its fingerprint and when it was written. */
interface SourceValue {
  fingerprint: string;
  writtenAt: number | null;
}

/** The changed languages' live values of the document, by language and path, in one read. */
async function sourceValuesOf(
  adapter: DrizzleAdapter,
  document: SourceDocument,
  locales: readonly string[]
): Promise<Map<string, Map<string, SourceValue>>> {
  const rows = await adapter.select<{
    locale: string;
    fieldPath: string;
    valueFingerprint: string;
    writtenAt: unknown;
  }>(TRANSLATION_PROVENANCE_TABLE, {
    columns: ["locale", "fieldPath", "valueFingerprint", "writtenAt"],
    where: {
      and: [
        { column: "scopeKind", op: "=", value: document.scopeKind },
        { column: "scopeSlug", op: "=", value: document.scopeSlug },
        { column: "entryId", op: "=", value: document.entryId },
        { column: "locale", op: "IN", value: [...locales] },
        { column: "partState", op: "=", value: "live" },
      ],
    },
  });
  const values = new Map<string, Map<string, SourceValue>>();
  for (const row of rows) {
    const inLanguage = values.get(row.locale) ?? new Map<string, SourceValue>();
    inLanguage.set(row.fieldPath, {
      fingerprint: row.valueFingerprint,
      writtenAt: writtenTime(row.writtenAt),
    });
    values.set(row.locale, inLanguage);
  }
  return values;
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
  sources: ReadonlyMap<string, ReadonlyMap<string, SourceValue>>,
  paths: ReadonlyMap<string, string>
): Announcement {
  return Object.fromEntries(
    [...paths]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, source]) => {
        const value = sources.get(source)?.get(path);
        return [
          path,
          value === undefined
            ? null
            : `${source}:${value.fingerprint}@${value.writtenAt ?? ""}`,
        ];
      })
  );
}

/** A digest of an announcement, the part of an item's snapshot that says it is new. */
function announcementDigest(
  source: string,
  announcement: Announcement
): string {
  return createHash("sha256")
    .update(JSON.stringify([source, announcement]))
    .digest("hex")
    .slice(0, 32);
}

/**
 * The paths of `now` the person's item did not say: a value they are behind that it never
 * announced, or one that has changed since it did. Values brought up to date since drop out of
 * `now` and say nothing, nor does a value someone else's text is behind.
 */
function newsOf(
  now: Announcement,
  announced: Announcement | undefined
): string[] {
  return Object.entries(now).flatMap(([path, value]) =>
    announced === undefined ||
    !Object.hasOwn(announced, path) ||
    announced[path] !== value
      ? [path]
      : []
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
 * and the update gate letting them, as their own save in that language would be judged. A check
 * with no answer by {@link PERSON_CHECK_MS} counts as no: the person is skipped, and logged.
 */
async function mayStillTranslate(
  userId: string,
  document: SourceDocument,
  locale: string
): Promise<boolean> {
  const user = await noticeReader(userId);
  if (user === null) return false;
  const answer = await within(
    mayUpdateIn(translatedDocument(document), { user }, locale),
    deadlines.personMs
  );
  if (answer === PAST_DEADLINE) {
    logFailure(
      "check-person",
      new Error(`no answer in time on whether ${userId} may update ${locale}`)
    );
    return false;
  }
  return answer;
}

/** One person to tell of one language: what their item announces, and the change it names. */
interface ToTell {
  userId: string;
  announced: Announcement;
  /**
   * The changed language the item names: the first, in the site's order, of those whose values
   * are news to them.
   */
  source: string;
}

/**
 * The people of one language to tell, each with what their item announces once told: those with no
 * item yet (a document published only now, a person who could not update it before), and those
 * whose item has not announced what they are behind now. Someone whose item already says it hears
 * nothing more, however many of their values were brought up to date since, and whatever else
 * changed: their item is about the values they are behind, and only a new one is news. A person
 * told keeps what their item announced of every other value, made from another language included,
 * with these changes' values laid over it.
 */
async function peopleToTell(
  notices: NoticesService,
  document: SourceDocument,
  locale: string,
  people: ReadonlyMap<string, ReadonlyMap<string, string>>,
  sources: ReadonlyMap<string, ReadonlyMap<string, SourceValue>>
): Promise<ToTell[]> {
  const now = [...people].map(([userId, paths]) => ({
    userId,
    paths,
    announcement: announcementOf(sources, paths),
  }));
  const items = await notices.recordedData(
    TRANSLATION_OUT_OF_DATE_NOTICE,
    now.map(({ userId }) => ({
      userId,
      subjectId: translationSubjectId(document, locale),
      occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    }))
  );
  return now.flatMap(({ userId, paths, announcement }, at): ToTell[] => {
    const announced = items[at]?.data?.announced;
    const news = newsOf(announcement, announced);
    if (news.length === 0) return [];
    return [
      {
        userId,
        announced: { ...announced, ...announcement },
        // Named by what is news to them: a value they were told of before names no change now.
        source: inSiteOrder(news.map(path => paths.get(path) ?? ""))[0],
      },
    ];
  });
}

/**
 * The people who made the changes, who are not told of them: a signed-in person, and the owner of
 * an API key, read after the commit. A key is also taken for its owner's user id, which names a key
 * whose own id was not resolved. Beyond that, a key whose owner cannot be read excludes nobody, and
 * a change made by no person or key (a plugin's person, the system) excludes nobody either.
 */
async function changersOf(
  adapter: DrizzleAdapter,
  actors: Iterable<RequestActor>
): Promise<Set<string>> {
  const people = new Set<string>();
  const keys = new Set<string>();
  for (const actor of actors) {
    if (actor.id === undefined) continue;
    if (actor.type === "user") people.add(actor.id);
    if (actor.type !== "apiKey") continue;
    keys.add(actor.id);
    // A key whose id was not resolved is named by its owner's user id instead.
    people.add(actor.id);
  }
  for (const owner of await keyOwnersOf(adapter, keys)) people.add(owner);
  return people;
}

/** The owners of the API keys `keys`, by user id; none where they cannot be read. */
async function keyOwnersOf(
  adapter: DrizzleAdapter,
  keys: ReadonlySet<string>
): Promise<string[]> {
  if (keys.size === 0) return [];
  try {
    const owners = await adapter.select<{ userId: unknown }>(API_KEYS_TABLE, {
      columns: ["userId"],
      where: { and: [{ column: "id", op: "IN", value: [...keys] }] },
    });
    return owners.flatMap(({ userId }) =>
      typeof userId === "string" && userId !== "" ? [userId] : []
    );
  } catch (error) {
    logFailure("key-owner", error);
    return [];
  }
}

/**
 * Who the changes left behind, by language, with the changed languages' live values their items
 * announce; null where nobody is, or no changed language is one readers are served. The records are
 * read once, whether each changed language is served only where someone is behind, and the source
 * values of every served changed language in one read.
 */
async function translatorsBehind(
  adapter: DrizzleAdapter,
  told: DocumentChanges
): Promise<{
  behind: BehindByLanguage;
  sources: Map<string, Map<string, SourceValue>>;
} | null> {
  const records = await outOfDateRecordsOf(
    adapter.getDrizzle<never>(),
    adapter.dialect,
    told.document
  );
  if (translatorsByLanguage(new Set(told.locales), records).size === 0) {
    return null;
  }
  const published = await languagesServed(adapter, told.document, told.locales);
  const behind = translatorsByLanguage(new Set(published), records);
  if (behind.size === 0) return null;
  return {
    behind,
    sources: await sourceValuesOf(adapter, told.document, published),
  };
}

/**
 * Give each translator of a language the changes left behind their item, where their account is
 * active and they may still update that language of the document, as their own save would be
 * judged, and only for a changed language readers are served. The people who made the changes are
 * not told of them. One person's failure is logged and leaves the others told.
 */
async function tellTranslators(
  notices: NoticesService,
  told: DocumentChanges
): Promise<void> {
  const adapter = container.get<DrizzleAdapter>("adapter");
  const found = await translatorsBehind(adapter, told);
  if (found === null) return;
  const { behind, sources } = found;
  const changers = await changersOf(adapter, told.changedBy.values());
  for (const [locale, people] of behind) {
    for (const person of await peopleToTell(
      notices,
      told.document,
      locale,
      people,
      sources
    )) {
      if (changers.has(person.userId)) continue;
      const by = told.changedBy.get(person.source);
      try {
        await tellOne(notices, told.document, {
          ...person,
          locale,
          actor: by?.type === "user" ? (by.id ?? null) : null,
        });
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
  document: SourceDocument,
  to: ToTell & { locale: string; actor: string | null }
): Promise<void> {
  if (!(await mayStillTranslate(to.userId, document, to.locale))) return;
  await notices.record({
    kind: TRANSLATION_OUT_OF_DATE_NOTICE,
    userId: to.userId,
    subjectId: translationSubjectId(document, to.locale),
    occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    data: {
      locale: to.locale,
      source: to.source,
      behind: announcementDigest(to.source, to.announced),
      announced: to.announced,
    },
    actor: to.actor,
  });
}

/**
 * Mark read, for everyone, the item of each of the site's languages the translation overview no
 * longer calls out of date. The overview is read only where such an item is still unread, and read
 * afresh, after the unread items were: each is judged against a state at least as new as it, so
 * neither a language caught up meanwhile keeps an unread item nor a language left behind meanwhile
 * loses one. An item written again while the overview was read is about a later state, and is left
 * to the settlement of the change that wrote it ({@link NoticesService.markReadForSubjects}).
 */
async function markCaughtUp(
  notices: NoticesService,
  change: TranslationChange
): Promise<void> {
  const locales = siteLanguages();
  await notices.markReadForSubjects({
    kind: TRANSLATION_OUT_OF_DATE_NOTICE,
    subjectIds: locales.map(locale =>
      translationSubjectId(change.document, locale)
    ),
    occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
    over: async unread => {
      const languages = await translationOverviewOf(
        change.document,
        change.locale
      );
      return new Set(
        unread.filter(subjectId => {
          const locale = translationSubjectOf(subjectId)?.locale;
          return (
            locale !== undefined &&
            languages.languages.has(locale) &&
            languages.languages.get(locale)?.stale !== true
          );
        })
      );
    },
  });
}
