/**
 * Showing what changed in the source of one translated field since its translation was made, and
 * keeping that translation as it is: "this is still right against the source as it is now".
 *
 * @experimental
 *
 * @module domains/i18n/pipeline/source-review
 */
import { isDeepStrictEqual } from "node:util";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { getService } from "../../../di";
import { NextlyError } from "../../../errors";
import { getActiveHookRegistry } from "../../../hooks/hook-registry";
import { storedHookExecutor } from "../../../hooks/stored-hook-executor";
import {
  getFieldFunctions,
  type FieldFunctions,
} from "../../../shared/lib/field-level-registry";
import type { Logger } from "../../../shared/types";
import type { lockActivityActor } from "../../audit/activity-actor-lock";
import type { recordTranslationReview } from "../../audit/record-activity";
import { transactionTableProbe } from "../../dashboard/table-presence";
import { getSingleHookCollection } from "../../singles/services/single-query-service";
import { VersionsRepository } from "../../versions/versions-repository";
import { isBlank } from "../blank-value";
import type { SanitizedLocalizationConfig } from "../config/types";
import { appLocalization } from "../configured-locales";
import { heldOverlayOn } from "../held-text";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../per-language-storage";
import { reviewTexts } from "../provenance/container-review";
import {
  settleAfterCommit,
  translationProvenancePresent,
} from "../provenance/record-provenance";
import {
  fieldOfPath,
  sourceReaderOf,
  translationSourcesPresent,
  type SourceDocument,
} from "../provenance/source-text";
import {
  fieldRecords,
  fieldSource,
  liveFingerprint,
  reviewField,
  shownRecords,
  type FieldRecord,
  type SourceUnavailable,
  type TranslatedField,
} from "../provenance/translation-review";
import { valueFingerprint } from "../provenance/value-fingerprint";
import { configuredLocale } from "../resolve-locale";
import {
  buildCompanionSchema,
  type CompanionSchema,
} from "../runtime/companion-io";
import { isCompanionReady } from "../runtime/companion-readiness";
import { withComponentShapesOf } from "../runtime/component-shapes";
import type { SharedStructureShape } from "../shared-structure";

import {
  assertFieldsEditable,
  assertSignedInPerson,
  documentIdOf,
  readDocumentIn,
  type DocumentCaller,
  type FieldPath,
  type TranslatedDocument,
} from "./document-access";
import {
  overlayTexts,
  shownTextPaths,
  shownTextUnits,
  shownTextValues,
} from "./document-texts";
import { translationSuggestionsPresent } from "./suggestion-rows";
import {
  fieldUnit,
  isTextPath,
  unitProvenancePath,
  type UnitAddress,
} from "./unit-address";

/** One translated field, or one text inside one, as a caller names it. */
export interface FieldInLanguage {
  /** The translation's language. */
  locale: string;
  /**
   * The field's name, or the path of one text inside a translated container, as its record of
   * where it came from is kept (`sections#<row>.caption`, `seo#.metaTitle`).
   */
  field: string;
}

/**
 * The fingerprints "Keep current" is sent back with: of the translation, and of the source as it is
 * now. Each is absent where there is none to name.
 */
interface ReviewFingerprints {
  valueFingerprint?: string;
  sourceFingerprint?: string;
}

/** What is told of the translation shown, beside what changed in its source. */
interface TranslationShown extends ReviewFingerprints {
  /**
   * Where the translation shown came from, as its record says: the held draft's where that is what
   * is shown; null where it has no record.
   */
  origin: FieldRecord["origin"] | null;
}

/**
 * What changed in a translated field's source since its translation was made: the source then
 * (`before`) and now (`after`), each in the field's stored form. `available` tells a source that was
 * empty, whose `before` is empty, from one whose text is not there to show.
 */
export type SourceChange = TranslationShown &
  (
    | {
        available: true;
        sourceLocale: string;
        before: unknown;
        after: unknown;
      }
    | {
        available: false;
        reason: SourceUnavailable;
        /** Absent for a value written originally in its own language. */
        sourceLocale?: string;
        after?: unknown;
      }
  );

/** What a "Keep current" names beside the field: what the person was shown. */
export interface KeepCurrentInput extends FieldInLanguage {
  valueFingerprint: string;
  sourceFingerprint: string;
}

/** The document's translations, as its records and its translation table hold them. */
interface TranslationStore {
  adapter: DrizzleAdapter;
  logger: Logger;
  document: SourceDocument;
  mainTable: string;
  companion: CompanionSchema;
  field: TranslatedField;
  /** The shape of the field the text is in, where it is a container. */
  shape: SharedStructureShape | undefined;
  /**
   * Whether a hook may change the document's own field, or a text inside it, as it is read.
   */
  readThroughHook: boolean;
}

/** A refusal of a request naming a language or a field that is not one to ask about. */
function refuse(path: string, code: string, message: string): never {
  throw NextlyError.validation({ errors: [{ path, code, message }] });
}

/** The refusal of a document or field the caller is told nothing of. */
function notFound(
  document: TranslatedDocument,
  named: FieldInLanguage
): NextlyError {
  return NextlyError.notFound({
    logContext: {
      reason: "translated-field-not-found",
      kind: document.kind,
      slug: document.slug,
      locale: named.locale,
      field: named.field,
    },
  });
}

/** The activity log's writers a translation review records itself with. */
export interface ReviewActivityWriters {
  lockActivityActor: typeof lockActivityActor;
  recordTranslationReview: typeof recordTranslationReview;
}

/**
 * Loads the activity log's writers a review records itself with, where one is
 * recorded rather than with this module. The collection and Single
 * dispatchers load this module and `suggestions.ts` for their routes, so every
 * file that loads either dispatcher would otherwise load the writers and what
 * they reach (the system-run bookkeeping, entry titles), though most never
 * record a review. Called before the review's transaction opens, so no import
 * waits inside it.
 */
export async function reviewActivityWriters(): Promise<ReviewActivityWriters> {
  const [actorLock, activity] = await Promise.all([
    import("../../audit/activity-actor-lock"),
    import("../../audit/record-activity"),
  ]);
  return {
    lockActivityActor: actorLock.lockActivityActor,
    recordTranslationReview: activity.recordTranslationReview,
  };
}

/** The language named, as configured: a translation's, and so not the default one. */
export function translationLanguage(
  localization: SanitizedLocalizationConfig | undefined,
  named: string
): string {
  const locale =
    localization === undefined
      ? undefined
      : configuredLocale(localization, named);
  if (locale === undefined) {
    refuse(
      "locale",
      "UNKNOWN_LANGUAGE",
      "That is not one of the site's languages."
    );
  }
  if (locale === localization?.defaultLocale) {
    refuse(
      "locale",
      "LANGUAGE_IS_THE_DEFAULT",
      "The default language's values are not translated from another language."
    );
  }
  return locale;
}

/** The document's collection or Single, as it is registered. */
export function registeredEntity(document: TranslatedDocument) {
  return document.kind === "collection"
    ? getService("collectionRegistryService").getCollectionBySlug(document.slug)
    : getService("singleRegistryService").getSingleBySlug(document.slug);
}

/**
 * Whether a field's functions, or those of any field inside it, carry a hook run as it is read. A
 * text inside a group or a repeater is read through its own hooks as well as its container's, and
 * its row is not part of where they are kept, so any one inside the field counts.
 */
function hasReadHook(entry: FieldFunctions | undefined): boolean {
  if (entry === undefined) return false;
  if ((entry.hooks?.afterRead?.length ?? 0) > 0) return true;
  return Object.values(entry.fields ?? {}).some(hasReadHook);
}

/**
 * Whether a hook may change what `path` names as it is read: one of the entity's, in code or kept
 * with it, a global one, or one anywhere in the document's own fields — the field that holds the
 * text and every field inside it, and every other top-level field of the document. Asked of what
 * is registered, since what a hook makes of today's value says nothing of what it would make of
 * another.
 *
 * 🔴 Every top-level field, not the containers on the way down and the text alone. The read runner
 * hands every field's hook the row as `data`, so a hook beside the way — on another top-level
 * field of the document as much as on a text beside it in a container — can write this text
 * through it: masked while it read one way, it could be shown again through the older text once
 * the current value reads as stored. A document with a read hook anywhere in it shows no older
 * text; the current text is still shown.
 */
function readThroughHook(
  document: TranslatedDocument,
  record: NonNullable<Awaited<ReturnType<typeof registeredEntity>>>
): boolean {
  const named =
    document.kind === "collection"
      ? document.slug
      : getSingleHookCollection(document.slug);
  if (getActiveHookRegistry().hasHooks("afterRead", named)) return true;
  if (
    "hooks" in record &&
    storedHookExecutor.hasHooks("afterRead", record.hooks)
  ) {
    return true;
  }
  return Object.values(
    getFieldFunctions(document.kind, document.slug) ?? {}
  ).some(hasReadHook);
}

/** The entity's translation table, or null where it has none or it is not there yet. */
export async function translationTableOf(
  adapter: DrizzleAdapter,
  record: NonNullable<Awaited<ReturnType<typeof registeredEntity>>>
): Promise<CompanionSchema | null> {
  if (!storesPerLanguage(record)) return null;
  const companion = buildCompanionSchema({
    slug: record.slug,
    tableName: record.tableName,
    fields: (record.fields ?? []) as unknown as Parameters<
      typeof buildCompanionSchema
    >[0]["fields"],
    dialect: adapter.dialect,
    status: publishesPerLanguage(record),
  });
  if (!companion) return null;
  return (await isCompanionReady(adapter, companion.companionTableName))
    ? companion
    : null;
}

/**
 * Where the document's translations of the field are kept. Asked only once the caller may read it:
 * a field that is not translated is refused by name, and one that is not there answers not found.
 */
async function translationStore(
  document: TranslatedDocument,
  named: FieldInLanguage
): Promise<TranslationStore> {
  const localization = appLocalization();
  const locale = translationLanguage(localization, named.locale);
  const record = await registeredEntity(document);
  const entryId = await documentIdOf(document);
  if (!localization || !record?.tableName || entryId === null) {
    throw notFound(document, named);
  }
  const adapter = getService("adapter");
  const companion = await withComponentShapesOf(
    await translationTableOf(adapter, record)
  );
  const top = fieldOfPath(named.field);
  const ref = companion?.localizedFields.find(each => each.name === top);
  // A text inside a field is one of a container the translation table keeps;
  // a row's own path names no text.
  const inside = top !== named.field;
  if (
    !companion ||
    ref === undefined ||
    (inside && (!isTextPath(named.field) || ref.sharedStructure === undefined))
  ) {
    refuse("field", "FIELD_NOT_TRANSLATED", "That field is not translated.");
  }
  const source: SourceDocument = {
    scopeKind: document.kind,
    scopeSlug: document.slug,
    entryId,
  };
  return {
    adapter,
    logger: getService("logger"),
    document: source,
    mainTable: record.tableName,
    companion,
    field: {
      document: source,
      locale,
      defaultLocale: localization.defaultLocale,
      fieldPath: named.field,
    },
    shape: ref.sharedStructure,
    readThroughHook: readThroughHook(document, record),
  };
}

/** The document as the caller reads it, refused where they may not read the field in it. */
async function readableField(
  document: TranslatedDocument,
  caller: DocumentCaller,
  named: FieldInLanguage,
  locale: string,
  draft: boolean
): Promise<Record<string, unknown>> {
  const read = await readDocumentIn(document, caller, locale, { draft });
  if (read === null || !Object.hasOwn(read, fieldOfPath(named.field))) {
    throw notFound(document, named);
  }
  return read;
}

/**
 * What `named` is in `read`: the field's own value, or the one text inside it its path names, each
 * with its address. A text the read does not hold, a row that is gone or a text it withheld, is
 * one the caller is told nothing of.
 */
function textIn(
  document: TranslatedDocument,
  read: Record<string, unknown>,
  named: FieldInLanguage,
  shape: SharedStructureShape | undefined
): { value: unknown; address: UnitAddress } {
  const top = fieldOfPath(named.field);
  if (top === named.field) {
    return { value: read[top], address: fieldUnit(top) };
  }
  const text = shownTextUnits(top, read[top], shape).get(named.field);
  if (text === undefined) throw notFound(document, named);
  return text;
}

/**
 * Whether the caller is shown a held draft of the document, whose value the review then tells of:
 * the read says so, for a collection's entry and for a Single alike, where the draft was overlaid
 * on what it returned — a Single's overlay is shown to a caller who may update it and to one who
 * may put it live alone, so the read's own word is the one answer that follows what they were
 * shown.
 */
function showsDraft(read: Readonly<Record<string, unknown>>): boolean {
  return read._isWorkingDraft === true;
}

/** The translation as the caller is shown it, and whether that is the held draft's value. */
async function shownTranslation(
  document: TranslatedDocument,
  store: TranslationStore,
  caller: DocumentCaller,
  named: FieldInLanguage,
  locale: string
): Promise<{ value: unknown; heldDraft: boolean; container: unknown }> {
  const read = await readableField(document, caller, named, locale, true);
  return {
    value: textIn(document, read, named, store.shape).value,
    heldDraft: showsDraft(read),
    container: read[fieldOfPath(named.field)],
  };
}

/** The source's live value as the caller reads it. */
async function readableSource(
  document: TranslatedDocument,
  caller: DocumentCaller,
  named: FieldInLanguage,
  sourceLocale: string,
  shape: SharedStructureShape | undefined
): Promise<unknown> {
  const read = await readableField(
    document,
    caller,
    named,
    sourceLocale,
    false
  );
  return textIn(document, read, named, shape).value;
}

/**
 * Whether the value shown is that of a cleared translation, which has no record: the live one's is
 * not of what is shown. Told from the held draft's stored value for the text, since the read runs
 * the field's hooks: a hook that fills the blank a clear left would make the cleared text read as
 * a translation, and the live record's be named and kept. Where the draft holds no stored value of
 * the text — no draft of the language, or one that leaves the text out — the blank shown is the
 * only word there is, and it says a cleared text as it did.
 */
async function clearedIn(
  store: TranslationStore,
  shown: unknown,
  /** The container the text is in, as the held read shows it: whose instances the text is of. */
  container: unknown
): Promise<boolean> {
  const draft = await new VersionsRepository(store.adapter).findWorkingDraft(
    store.document,
    store.field.locale
  );
  const stored = draftValueOf(store, draft?.snapshot, container);
  return stored === undefined ? isBlank(shown) : isBlank(stored);
}

/**
 * The held draft's stored value of the field's text, as the draft keeps it — before any hook read
 * it — or undefined where the draft holds none: no draft of the language, or one whose snapshot
 * leaves the text out. A text of a container is read out of the draft's value of the container the
 * same way the translation table's own reader reads it, whole or by the row it names.
 */
function draftValueOf(
  store: TranslationStore,
  snapshot: unknown,
  container: unknown
): unknown {
  if (snapshot === null || typeof snapshot !== "object") return undefined;
  const values = snapshot as Record<string, unknown>;
  const top = fieldOfPath(store.field.fieldPath);
  if (!Object.hasOwn(values, top)) return undefined;
  const held = values[top];
  // The draft's snapshot is read back decoded, so a scalar is the text it is:
  // a literal "null" is a translation, not a cleared one. A container's texts
  // are read out of the stored representation, which may hold it as JSON text.
  if (store.shape === undefined) return held;
  // A group's held text is kept by the id of the instance it was written for: only the text of
  // the instance the read shows is this field's (`heldOverlayOn`).
  const found = overlayTexts(
    top,
    heldOverlayOn(held, container, store.shape),
    store.shape
  ).find(([address]) => unitProvenancePath(address) === store.field.fieldPath);
  return found === undefined ? undefined : found[1];
}

/** Whether a recorded language is still one of the site's: a read in one that is not is of another. */
function isConfigured(locale: string): boolean {
  const localization = appLocalization();
  return (
    localization !== undefined &&
    configuredLocale(localization, locale) !== undefined
  );
}

/**
 * A reading of something that may be saved as it is read: read once more where the first was, and
 * answered as it is where that one was too, which its `settled` tells.
 */
export async function readSettled<T extends { settled: boolean }>(
  attempt: () => Promise<T>
): Promise<T> {
  const first = await attempt();
  return first.settled ? first : attempt();
}

/**
 * The record of the translation the caller is shown, and that value's fingerprint. A translation
 * saved at each reading of it is answered with no fingerprint, so none is kept as it is in a version
 * the caller was not shown; whether it was saved as it was read is what `settled` says.
 */
async function translationNow(
  store: TranslationStore,
  recorded: boolean,
  read: () => Promise<{
    value: unknown;
    heldDraft: boolean;
    container: unknown;
  }>
): Promise<{ record?: FieldRecord; fingerprint?: string; settled: boolean }> {
  const { adapter, field } = store;
  const keptNow = async () => ({
    records: recorded ? await fieldRecords(adapter, field) : {},
    stored: (await storedReader(store)(field.locale)).get(field.fieldPath)
      ?.fingerprint,
  });
  const { value, heldDraft, container, kept, settled } = await readSettled(
    async () => {
      const before = await keptNow();
      const shown = await read();
      const kept = await keptNow();
      return { ...shown, kept, settled: isDeepStrictEqual(before, kept) };
    }
  );
  if (heldDraft && (await clearedIn(store, value, container))) {
    return { settled };
  }
  const record = shownRecords(kept.records, heldDraft).at(0);
  return {
    record,
    fingerprint: settled
      ? (record?.valueFingerprint ?? kept.stored)
      : undefined,
    settled,
  };
}

/**
 * The source's live value as the caller reads it, and that value's fingerprint. A source saved
 * while it is read is read once more; saved again, it is answered with no fingerprint, so nothing
 * is reviewed against a version the caller was not shown.
 */
async function sourceNow(
  store: TranslationStore,
  recorded: boolean,
  sourceLocale: string,
  read: () => Promise<unknown>
): Promise<{ after: unknown; fingerprint?: string }> {
  const { adapter, field } = store;
  const fingerprintNow = async () =>
    (recorded
      ? await liveFingerprint(adapter, field, sourceLocale)
      : undefined) ??
    (await storedReader(store)(sourceLocale)).get(field.fieldPath)?.fingerprint;
  const { after, fingerprint, settled } = await readSettled(async () => {
    const before = await fingerprintNow();
    const after = await read();
    const fingerprint = await fingerprintNow();
    return { after, fingerprint, settled: before === fingerprint };
  });
  return settled ? { after, fingerprint } : { after };
}

/**
 * What changed in the source of one translated field since its translation was made.
 *
 * The caller must be able to read the field in both languages now: the kept text is content, and a
 * person who has lost the right to it is told nothing of what it was. No hook saw that text, so none
 * is shown where one may change the field as it is read: what it would have made of the older text
 * is not known. Nor where the source does not read to this caller as it is stored, for any reason.
 *
 * Everything told is of the value the caller is shown: the held draft's, or the live one where they
 * are shown that.
 */
export async function sourceChange(
  document: TranslatedDocument,
  caller: DocumentCaller,
  named: FieldInLanguage
): Promise<SourceChange> {
  const locale = translationLanguage(appLocalization(), named.locale);
  // Asked first: the store answers more of the field than one who may not read it is told.
  await readableField(document, caller, named, locale, true);
  const store = await translationStore(document, named);
  const { adapter, field } = store;
  const recorded = await translationProvenancePresent(adapter, store.logger);
  const { record, fingerprint, settled } = await translationNow(
    store,
    recorded,
    () => shownTranslation(document, store, caller, named, locale)
  );
  const source = await fieldSource(
    adapter,
    field,
    record,
    await translationSourcesPresent(adapter, store.logger)
  );
  const shown: TranslationShown = {
    // Where the read did not settle, the record read last may describe a
    // save later than the value shown: nothing is named of it.
    origin: settled ? (record?.origin ?? null) : null,
    ...(fingerprint === undefined ? {} : { valueFingerprint: fingerprint }),
  };
  const { sourceLocale } = source;
  if (sourceLocale === undefined) {
    return { ...shown, available: false, reason: "original" };
  }
  if (!isConfigured(sourceLocale)) {
    return {
      ...shown,
      available: false,
      reason: "source-language-removed",
      sourceLocale,
    };
  }
  const { after, fingerprint: now } = await sourceNow(
    store,
    recorded,
    sourceLocale,
    () => readableSource(document, caller, named, sourceLocale, store.shape)
  );
  if (now !== undefined) shown.sourceFingerprint = now;
  if (!source.available) return { ...shown, ...source, after };
  return !store.readThroughHook && readsAsStored(after, now)
    ? { ...shown, ...source, after }
    : {
        ...shown,
        available: false,
        reason: "not-kept",
        sourceLocale,
        after,
      };
}

/** Whether a value read is the stored one its record's fingerprint is of; a blank one reads as null. */
function readsAsStored(
  read: unknown,
  fingerprint: string | undefined
): boolean {
  if (fingerprint === undefined) return false;
  if (valueFingerprint(read) === fingerprint) return true;
  return (
    isBlank(read) &&
    [null, ""].some(blank => valueFingerprint(blank) === fingerprint)
  );
}

/** Reads the document's stored values by language, on `db` or the pool. */
function storedReader(store: TranslationStore, db?: unknown) {
  return sourceReaderOf({
    db: db ?? store.adapter.getDrizzle(),
    companion: store.companion,
    // Asked as the store was found.
    readiness: "ready",
    entryId: store.document.entryId,
  });
}

/**
 * Marks one field's translation as right against its source as that is now (`reviewField`).
 *
 * A signed-in person alone may say so, who may change the field in the translation's language and
 * read its source: the judgement is theirs, as a save of the translation would be.
 */
export async function keepCurrent(
  document: TranslatedDocument,
  caller: DocumentCaller,
  input: KeepCurrentInput
): Promise<void> {
  assertSignedInPerson(caller, "mark a translation as reviewed");
  const locale = translationLanguage(appLocalization(), input.locale);
  // Asked first: the store answers more of the field than one who may not read it is told.
  const read = await readableField(document, caller, input, locale, true);
  const store = await translationStore(document, input);
  const { adapter, field } = store;
  const top = fieldOfPath(input.field);
  const { value, address } = textIn(document, read, input, store.shape);
  const heldDraft = showsDraft(read);
  const assertStillEditable = await assertFieldsEditable(
    document,
    caller,
    locale,
    { [top]: read[top] },
    [editPathOf(address)]
  );
  if (!(await translationProvenancePresent(adapter, store.logger))) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "Translations can't be marked as reviewed yet. Run `nextly migrate` first.",
      logContext: { reason: "translation-provenance-missing" },
    });
  }
  if (heldDraft && (await clearedIn(store, value, read[top]))) {
    refuse(
      "field",
      "TRANSLATION_IS_EMPTY",
      "This field has no translation to review."
    );
  }
  const record = shownRecords(await fieldRecords(adapter, field), heldDraft).at(
    0
  );
  const sourceLocale =
    record?.origin === "original"
      ? undefined
      : (record?.sourceLocale ?? field.defaultLocale);
  if (sourceLocale !== undefined) {
    if (!isConfigured(sourceLocale)) {
      refuse(
        "field",
        "TRANSLATION_SOURCE_LANGUAGE_REMOVED",
        "The language this translation was made from is no longer one of the site's languages."
      );
    }
    await readableSource(document, caller, input, sourceLocale, store.shape);
  }
  // A text inside a container is the one text reviewed; a field reviews the
  // texts inside it too.
  const texts =
    top === input.field
      ? await shownTexts(document, caller, input.field, {
          value,
          shape: store.shape,
          sourceLocale,
        })
      : undefined;

  // Loaded where a review is recorded (`reviewActivityWriters`).
  const { lockActivityActor, recordTranslationReview } =
    await reviewActivityWriters();
  await adapter.transaction(async tx => {
    // Who reviews it first, before the document's row (`lockActivityActor`).
    await lockActivityActor(
      tx,
      caller.actor,
      adapter,
      adapter.getCapabilities().dialect
    );
    // Held as a save holds it, so the records cannot move between their read and their write.
    await tx.lockRow(store.mainTable, store.document.entryId);
    await assertStillEditable(tx);
    const sources = {
      db: tx,
      read: storedReader(store, tx.getDrizzle()),
      kept: await translationSourcesPresent(
        adapter,
        store.logger,
        transactionTableProbe(adapter, tx)
      ),
      suggestionsKept: await translationSuggestionsPresent(
        adapter,
        store.logger,
        transactionTableProbe(adapter, tx)
      ),
    };
    const now = new Date();
    await reviewField(
      tx,
      {
        ...field,
        heldDraft,
        sourceLocale,
        valueFingerprint: input.valueFingerprint,
        sourceFingerprint: input.sourceFingerprint,
      },
      sources,
      now
    );
    // A translation marked right may be the last of its language out of date: its item is then read.
    // It changed no value, so nobody is told of it.
    await settleAfterCommit({
      document: field.document,
      locale: field.locale,
      reviewOnly: true,
    });
    if (texts !== undefined) {
      await reviewTexts(
        tx,
        { ...field, heldDraft, sourceLocale, ...texts },
        sources,
        now
      );
    }
    // Recorded with the review, naming the field, never its text.
    await recordTranslationReview(() => tx.getDrizzle(), {
      kind: document.kind,
      slug: document.slug,
      entryId: store.document.entryId,
      locale,
      field: top,
      review: "kept-as-is",
      actor: caller.actor,
    });
  });
}

/** A text's address as a change of it is judged by: a field's, and a row's of a list, down to it. */
function editPathOf(address: UnitAddress): FieldPath {
  return address.flatMap(segment => ("node" in segment ? [] : [segment]));
}

/**
 * The texts inside a reviewed field the person was shown, and each source text's fingerprint as
 * they read it. The source is named as the person read it: a text their read of the source withheld
 * says nothing to them, so its record is not moved. Read before the transaction opens: a read there
 * would run on another connection while the transaction holds the row.
 */
async function shownTexts(
  document: TranslatedDocument,
  caller: DocumentCaller,
  fieldName: string,
  shown: {
    value: unknown;
    shape: SharedStructureShape | undefined;
    sourceLocale: string | undefined;
  }
): Promise<{
  shown: ReadonlySet<string>;
  sourceShown: ReadonlyMap<string, string>;
}> {
  const sourceRead =
    shown.sourceLocale === undefined
      ? null
      : await readDocumentIn(document, caller, shown.sourceLocale);
  return {
    shown: shownTextPaths(fieldName, shown.value, shown.shape),
    sourceShown: new Map(
      [...shownTextValues(fieldName, sourceRead?.[fieldName], shown.shape)].map(
        ([path, text]) => [path, valueFingerprint(text)]
      )
    ),
  };
}
