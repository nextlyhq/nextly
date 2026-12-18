/**
 * What going live reads and refuses: the stored document, what changed since, and the
 * checks that stop a publish another write overtook.
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { NextlyError } from "../../../../errors";
import type { IssueReader } from "../../../../shared/lib/unreadable-field-issues";
import type {
  CompanionSchema,
  SharedStructureWritten,
} from "../../../i18n/runtime/companion-io";
import type {
  ComponentSchemas,
  RestoreSchemaContext,
} from "../../../versions/restore-snapshot";
import type { VersionsRepository } from "../../../versions/versions-repository";
import type { LifecycleParts } from "../all-locales-lifecycle";
import type { UserContext } from "../collection-types";

import type { GoingLiveRelationsBatch } from "./stored-relations";

/** What judging what a lifecycle write puts live needs: see `goingLiveIssues`. */
export interface GoingLiveArgs {
  collectionName: string;
  entryId: string;
  /** The collection's resolved table, which its components are stored against. */
  tableName: string;
  /** The write locale; `undefined` for the unlocalized write. */
  locale: string | undefined;
  user: UserContext | undefined;
  /** Who a refusal is told to; see `EntryValidationArgs.reader`. */
  reader: IssueReader;
  fields: FieldDefinition[];
  /** The caller's payload, after hooks, shaped for the row. */
  finalData: Record<string, unknown>;
  componentFieldData: Record<string, unknown>;
  manyToManyData: Record<string, string[]>;
  manyToManyFields: FieldDefinition[];
  splitComponentSchemas: ComponentSchemas | null;
  /** How a working draft is restored, or `null` when none can be promoted. */
  promoteRestoreCtx: RestoreSchemaContext | null;
  /** Where the entry's working draft is read from. */
  drafts: Pick<VersionsRepository, "findWorkingDraft">;
  /** The batch's reads, when judged for many entries at once. */
  reads?: GoingLiveReads;
  /** The batch the entry's components and relationships are read in, if any. */
  relationsBatch?: GoingLiveRelationsBatch;
  draftLocaleKey: string | null;
  collectionHasStatus: boolean;
  /** The status the write will persist, if it names one. */
  transitionNextStatus: unknown;
  /** Whether the write moves every language at once. */
  sweepAllLocales: boolean;
  existingEntry: Record<string, unknown>;
  /** The write's locale split, or `null` for a collection without one. */
  localizedUpdate: {
    writeLocale: string;
    companionData?: Record<string, unknown>;
    localizedFieldValues?: Record<string, unknown>;
    sharedStructures?: readonly SharedStructureWritten[];
    hasStatus?: boolean;
  } | null;
}

/**
 * An entry's document as stored, read on a write's transaction, with the
 * parts it is assembled from; see `storedDocumentOnTx`.
 */
export interface StoredDocument {
  document: Record<string, unknown>;
  committedLocaleStatus: string | null;
  localizedValues: Record<string, unknown>;
  parentRow: Record<string, unknown>;
  components: Record<string, unknown>;
  manyToMany: Record<string, string[]>;
}

/**
 * The shared fields a language's pending change edits, judged against the entry's live row: each
 * shared field the change holds whose value differs from the live one. Read where a language's
 * change holds the shared values too, so a publish of it alone would write them. A field the row
 * does not carry under its name or its column name is not judged.
 */
export function sharedFieldsEdited(
  fields: readonly { name: string; translatable: boolean }[],
  pending: Readonly<Record<string, unknown>>,
  live: Readonly<Record<string, unknown>>
): string[] {
  const comparable = (value: unknown): string =>
    JSON.stringify(
      value instanceof Date ? value.toISOString() : (value ?? null)
    );
  return fields.flatMap(field => {
    if (field.translatable || !(field.name in pending)) return [];
    const column = field.name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
    const key =
      field.name in live ? field.name : column in live ? column : undefined;
    if (key === undefined) return [];
    return comparable(pending[field.name]) === comparable(live[key])
      ? []
      : [field.name];
  });
}

/**
 * A pending change's language as stored, read before its promotion is judged.
 * Every change's language is read; one missing is a defect, refused rather
 * than judged against an empty document, which every field would differ from.
 */
export function storedLiveOf(
  stored: ReadonlyMap<string | null, Record<string, unknown>>,
  locale: string | null
): Record<string, unknown> {
  const live = stored.get(locale);
  if (live) return live;
  throw NextlyError.internal({
    logContext: { reason: "publish-all-live-document-unread", locale },
  });
}

/**
 * One language's pending change as a publish of every language writes it,
 * judged under the row lock before anything is written.
 */
export interface PendingPromotion {
  /** The slot the change is kept under. */
  locale: string | null;
  /** The main row's columns, keyed by SQL column name. */
  columns: Record<string, unknown>;
  /**
   * The change's translated values and the language they are written to, or
   * `null` where nothing is written to a translation row.
   */
  translation: {
    companionTableName: string;
    writeLocale: string;
    companionData: Record<string, unknown>;
    /** The same values by field name, which provenance is recorded by. */
    localizedFieldValues: Record<string, unknown>;
  } | null;
  componentFieldData: Record<string, unknown>;
  manyToManyData: Record<string, string[]>;
  /**
   * The document the promotion writes, as a write sends it, for the
   * validators of a field inside a field-group instance it saves.
   */
  payload: Record<string, unknown>;
  /** Whether the promotion writes content of the caller's own over the change. */
  carriesContent: boolean;
}

/**
 * Reads a judgement of what goes live makes, served for a whole batch of one
 * collection's entries at once: the companion resolved once, and each entry's
 * language statuses and translations from one query per batch (per language).
 * Absent, each is read for the one entry, as a write reads it.
 */
export interface GoingLiveReads {
  companion: CompanionSchema | null;
  /** The entries' components and many-to-many ids, read for them all at once. */
  relations: GoingLiveRelationsBatch;
  languageStatuses(entryId: string): Promise<Map<string, string | null> | null>;
  translations(
    entryId: string,
    locale: string
  ): Promise<Record<string, unknown>>;
}

/** What a release's write judges with, the same for every entry. */
export type ReleaseWriteContext = Omit<
  GoingLiveArgs,
  | "collectionName"
  | "entryId"
  | "user"
  | "reader"
  | "existingEntry"
  | "drafts"
  | "reads"
  | "relationsBatch"
>;

/** What judging the languages a publish puts live needs. */
export interface LanguagesGoLiveArgs {
  /**
   * Languages judged as well as the chosen ones: those already live where the shared part's
   * change is promoted with chosen languages, since its values show in each of them.
   */
  alsoJudged?: ReadonlySet<string>;
  /**
   * The parts a publish of chosen parts moves: only their languages are judged, and every one at
   * fault is reported, each issue naming its language, so the publisher sees all of them at once.
   * Absent, every language going live is judged and the first at fault refuses the publish.
   */
  parts?: LifecycleParts;
  collectionName: string;
  entryId: string;
  row: Record<string, unknown>;
  patch: Record<string, unknown>;
  writeLocale: string | undefined;
  writeLocaleValues: Record<string, unknown>;
  /** Whether each language keeps its own status, in the companion. */
  perLocaleStatus: boolean;
  everyLanguage: boolean;
  /**
   * Whether the write locale's document goes live by promoting its pending
   * draft, which the promotion has already judged as it goes live.
   */
  writeLocalePromoted: boolean;
  /**
   * The languages whose pending change a publish of every language promotes,
   * each judged as its promotion goes live and so not again as stored.
   */
  promotedLocales?: ReadonlySet<string>;
  /**
   * Languages judged as stored beside those the statuses put live: with a
   * pending change promoted, every stored translation, since the change can
   * rewrite the shared values beneath a language already live.
   */
  alsoGoingLive?: readonly string[];
  fields: FieldDefinition[];
  user: UserContext | undefined;
  /** Who a refusal is told to; see `EntryValidationArgs.reader`. */
  reader: IssueReader;
  /**
   * The transaction the publish runs in, when it is judged under its row
   * lock. Every read then runs on it; absent, they run on the pool.
   */
  tx?: TransactionContext;
  /** The batch's reads, when judged for many entries at once. */
  reads?: GoingLiveReads;
  /** What the document's components and relationships go live from. */
  relations: GoingLiveRelationArgs;
}

/**
 * What a publish judges a document's components and many-to-many
 * relationships from: the stored ones, with the write's own over them.
 */
export interface GoingLiveRelationArgs {
  /** The collection's resolved table, which its components are stored against. */
  tableName: string;
  manyToManyFields: FieldDefinition[];
  /** The write's own component values, which `shapeWriteParts` took off the patch. */
  componentFieldData: Record<string, unknown>;
  /** The write's own many-to-many ids, taken off the patch the same way. */
  manyToManyData: Record<string, string[]>;
  /** How a single component the write patches is merged, where known. */
  componentSchemas: ComponentSchemas | null;
  /** The batch they are read in, when the document publishes with others. */
  batch?: GoingLiveRelationsBatch;
}

/**
 * Refuse a save the gate judged as a draft's when the entry, read under its
 * lock, has gone live since in some language (`live`, the parts live as the
 * lock reads them): the gate let `required` wait for publishing, and another
 * write published the entry in between, so this save would change a live
 * entry unjudged by `required`. Saved again, it is judged as a save of a live
 * entry.
 */
export function refuseIfWentLive(live: {
  languages: readonly string[];
  shared: boolean;
}): void {
  if (!live.shared && live.languages.length === 0) return;
  throw NextlyError.conflict({
    reason: "state",
    message:
      "This entry was published while your changes were being saved. Save them again.",
  });
}

/** `data` without its `slug`: the write as its caller sent it, where the server made the address. */
export function withoutSlug(
  data: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([key]) => key !== "slug")
  );
}

/**
 * Refuse a save that made an entry's address from its title because the entry
 * had none when the save read it ({@link addressSourceOnSave}), where the row,
 * read again under the save's lock, has an address now: another save gave it
 * one in between, and a stored address never follows the title. Saved again,
 * the save keeps that address. A save that names an address itself is its
 * own, and is not refused here.
 */
export function refuseIfAddressCameSince(args: {
  readBefore: Record<string, unknown>;
  locked: Record<string, unknown> | undefined;
  sentSlug: unknown;
  writtenSlug: unknown;
}): void {
  const madeHere =
    args.readBefore.slug === null &&
    typeof args.writtenSlug === "string" &&
    !(typeof args.sentSlug === "string" && args.sentSlug.trim() !== "");
  if (!madeHere || args.locked === undefined) return;
  if (args.locked.slug === null || args.locked.slug === undefined) return;
  throw NextlyError.conflict({
    reason: "state",
    message:
      "This entry was given an address while your changes were being saved. Save them again.",
  });
}

/**
 * Whether a judgement lets `required` wait for publishing: the write keeps a
 * draft (`EntryValidationArgs.draft`) and the document is not going live.
 */
export function draftUntilLive(args: {
  draft?: boolean;
  goesLive?: boolean;
}): boolean {
  return args.draft === true && args.goesLive !== true;
}
