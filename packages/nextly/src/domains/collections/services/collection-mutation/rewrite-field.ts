/**
 * Rewriting one field of an entry on its live copy and every pending draft that holds it, in
 * one transaction: judged under the entry's row lock, written without publishing anything, and
 * recorded as a save of the live copy records it. The service's `rewriteField` delegates here.
 *
 * @module domains/collections/services/collection-mutation/rewrite-field
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { eq } from "drizzle-orm";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import {
  withRuleLanguage,
  writeLanguagesFor,
} from "../../../../auth/access/rule-language";
import {
  actorForWrite,
  type RequestActor,
} from "../../../../auth/request-actor";
import { isFieldGroupField } from "../../../../collections/fields/guards";
import type { FieldConfig } from "../../../../collections/fields/types";
import {
  asNotMigrated,
  collectionNotMigrated,
} from "../../../../database/with-db-errors";
import { NextlyError } from "../../../../errors";
import { errorFromServiceEnvelope } from "../../../../errors/from-service-envelope";
import { toSnakeCase } from "../../../../lib/case-conversion";
import {
  buildEntryRevalidationIntent,
  readRevalidateConfig,
  readStringField,
} from "../../../../revalidation/intent-builders";
import type { ResolvedVersionsConfig } from "../../../../schemas/versions/types";
import { addressableFields } from "../../../../shared/addressable-fields";
import { convertTimestampsToCamelCase } from "../../../../shared/lib/case-conversion";
import {
  applyFieldWriteAccess,
  type CallerGrants,
} from "../../../../shared/lib/field-level-registry";
import { reachesPasswordField } from "../../../../shared/lib/password-fields";
import { refuseWriteIfRemovedFromCode } from "../../../dynamic-collections/services/removed-from-code-writes";
import { readCompanionLocaleStatus } from "../../../i18n/companion-join";
import { EVERY_LOCALE } from "../../../i18n/locale-selector";
import type { CompanionSchema } from "../../../i18n/runtime/companion-io";
import { cachedCompanionReadiness } from "../../../i18n/runtime/companion-readiness";
import { translatedAsStored } from "../../../i18n/translated-as-stored";
import { usesJunctionTable } from "../../../schema/services/field-column-descriptor";
import type { SharedComparison } from "../../../singles/services/live-shared-single";
import { assembleDocument } from "../../../versions/assemble-document";
import { partOfRewrittenField } from "../../../versions/changed-parts";
import {
  bumpDocumentRevision,
  documentVersionOn,
  revisionBumpColumns,
  translationTableOf,
} from "../../../versions/document-revision";
import {
  assertRewritableField,
  type FieldRewriteCopy,
  type FieldRewriteResult,
  refuseRewrittenValue,
  rewriteLocaleFor,
  versionBodyOf,
} from "../../../versions/field-rewrite";
import {
  draftsBehindLive,
  fieldRewriteEvent,
  judgeRewriteCopies,
  judgeRewrittenCopy,
  moveRewrittenDraftBases,
  proposeRewriteCopies,
  refuseRewriteKeptByFieldRules,
  rewriteChangesShared,
  type RewriteCopiesDecided,
  rewriteDocuments,
  type RewriteDocuments,
  rewriteShownIn,
  rewrittenCopies,
  saveRewrittenDraft,
} from "../../../versions/field-rewrite-copies";
import { partKeysOf } from "../../../versions/part-drafts";
import { buildRestorePayload } from "../../../versions/restore-snapshot";
import {
  judgedLanguage,
  languagesJudged,
  refuseIfMainMoved,
  type StaleWriteHolder,
  type VersionCheck,
  versionCheckFor,
} from "../../../versions/stale-version";
import {
  type VersionRef,
  VersionsRepository,
} from "../../../versions/versions-repository";
import { recordMutationEvent } from "../../../webhooks/record-mutation-event";
import { isRecordingDisabledByConfig } from "../../../webhooks/recording-policy";
import type { SensitiveFieldSource } from "../../../webhooks/sensitive-fields";
import {
  translatedInPlace,
  withdrawApprovalsOnRewrite,
} from "../../../workflows/approval-follows-content";
import type { CollectionServiceResult } from "../collection-types";
import { loadedRegistryRowOf } from "../entry-write-hold";
import { refuseLiveRewrite } from "../save-door-gate";
import type { WriteTries } from "../write-tries";

import { emitCollectionEvent } from "./events";
import { promoteRestoreContext } from "./restored-rows";
import { errorToServiceResult } from "./results";
import type { CollectionWriteContext, WithoutContext } from "./write-context";
import type { FilteredTransactionWrite } from "./write-filter";
import type {
  FieldRewriteCall,
  RewriteInTx,
  RewriteParams,
} from "./write-params";

/** What judging a rewritten copy's value reads: the rewrite's caller, the entry and the field. */
interface RewrittenValueJudged {
  params: RewriteParams;
  collection: unknown;
  fields: FieldDefinition[];
  field: string;
  localized: boolean;
  grants: () => Promise<CallerGrants>;
}

/** The work of {@link CollectionMutationService.rewriteField}, which delegates here with its context. */
export async function rewriteField(
  ctx: CollectionWriteContext,
  call: FieldRewriteCall
): Promise<CollectionServiceResult<FieldRewriteResult>> {
  return ctx.inWriteTries(tries => rewriteFieldOnce(ctx, call, tries));
}

/** {@link rewriteField}, one try of it. */
async function rewriteFieldOnce(
  ctx: CollectionWriteContext,
  call: FieldRewriteCall,
  tries: WriteTries
): Promise<CollectionServiceResult<FieldRewriteResult>> {
  const { request } = call;
  // The person stays named when access is not judged: a trusted rewrite
  // made for someone is still theirs in history, as a trusted update is.
  const params = {
    collectionName: request.collection,
    entryId: request.id,
    user: call.user,
    overrideAccess: call.overrideAccess === true,
    authenticatedScope: call.authenticatedScope,
  };
  const staleWrite: StaleWriteHolder = {};
  let check: VersionCheck = { kind: "unjudged" };
  let committed = false;
  try {
    // Refused first when the collection is removed from code, before any
    // read of the entry, so a refused write changes nothing.
    await refuseWriteIfRemovedFromCode("collection", params.collectionName);
    check = versionCheckFor(versionBodyOf(request), { exempt: false });
    const { collection, fields, tableName } = await ctx.readCollectionWriteMeta(
      params.collectionName
    );
    // Looked up among the fields stored at the document's top level, a
    // field inside an unnamed layout group included, and refused where
    // storage keeps it in tables of its own, by storage's own predicates.
    const reach = await ctx.passwordReach(fields);
    const field = assertRewritableField(
      addressableFields(fields) as unknown as FieldDefinition[],
      request.field,
      f => isFieldGroupField(f) || usesJunctionTable(f),
      f => reachesPasswordField([f], reach)
    );
    // The translations' readiness, read before the transaction, which only
    // consults it: unread, a language's values would be skipped.
    await ctx.warmLocalizedReadiness(params.collectionName);
    // Translated or shared as the field is stored: a field kept in the
    // translations table is a language's, whatever the collection's own
    // flag says (per-language storage keeps some there regardless).
    const companion = await ctx.fileManager.loadCompanionSchema(
      params.collectionName
    );
    const localized = companion !== null && companion !== undefined;
    const translated =
      companion?.localizedFields.some(f => f.name === field.name) === true;
    // Whether a language keeps a status of its own to read, asked on the
    // pool before the transaction, as the update gates it.
    const languageStatus =
      translated &&
      companion?.hasStatus === true &&
      !(await ctx.companionLacksStatus(params.collectionName));
    const locale = rewriteLocaleFor(request, translated, ctx.localization);
    // A translated field's language is judged on its own counter, so the
    // version must be a read of that language: a read of another language
    // names none of its saves.
    if (translated && check.kind === "judge") {
      judgedLanguage(check.given, locale);
    }
    const denied = await rewriteRefusal(ctx, params, collection, locale);
    if (denied) return denied;
    // A shared field's rewrite of an entry that keeps content per language, judged told every
    // language while another language shows it: asked here, off the transaction's connection.
    // Keyed on what the entry keeps per language (`keepsContentPerLanguageOf`), the answer its
    // rules' language reads, not on its translation table: one that keeps its per-language
    // values only in field groups has none, and its other values are every language's still.
    // Judged as shared where the storage does not keep the field translated whole
    // (`translatedAsStored`): a group or repeater keeping text inside has its rows and shared
    // values on the shared row, though its text is written in one language.
    const sharedRewrite =
      (await ctx.keepsContentPerLanguageOf(collection)) &&
      !translatedAsStored(companion?.localizedFields, fields).whole.has(
        field.name
      )
        ? await sharedRewriteJudgement(ctx, params, collection, companion)
        : undefined;
    // Resolved before the transaction: they take a pooled connection.
    const grants = await ctx.resolvedGrants(
      params.user,
      params.authenticatedScope
    );
    const actor = actorForWrite(call.actor, params.user);
    // Compared, under the hold, with the registry row this rewrite loaded: the field it writes,
    // removed by a save while it waited, is refused by name.
    const done = await ctx.entryTransaction(
      params.collectionName,
      tx =>
        rewriteFieldInTx(ctx, tx, {
          call,
          params,
          collection,
          fields,
          tableName,
          field: field.name,
          localized,
          translatedIn: translated ? (locale ?? null) : undefined,
          languageStatusTable:
            languageStatus && companion
              ? {
                  table: companion.table,
                  companionTableName: companion.companionTableName,
                }
              : null,
          check,
          staleWrite,
          grants,
          actor,
          ...(sharedRewrite === undefined ? {} : { sharedRewrite }),
        }),
      undefined,
      loadedRegistryRowOf(collection, { [field.name]: true }, { tries })
    );
    committed = true;
    // Answered once durable: a release holding the entry is judged again,
    // and the live copy's change reaches subscribers and caches.
    await ctx.recheckReleasesHolding(params.collectionName, [params.entryId]);
    if (done.liveRow) {
      const liveRow = done.liveRow;
      await ctx.afterCommit(async () => {
        emitCollectionEvent(
          "updated",
          params.collectionName,
          await ctx.forListeners(liveRow, fields),
          params.user
        );
      });
    }
    return {
      success: true,
      statusCode: 200,
      message: "The field was rewritten.",
      data: { version: done.version, copies: done.copies },
      eventRecorded: done.eventRecorded,
      revalidationIntent: done.liveRow
        ? buildEntryRevalidationIntent(
            params.collectionName,
            readRevalidateConfig(collection),
            {
              id: params.entryId,
              slug: readStringField(done.liveRow, "slug"),
              previousSlug: undefined,
              locale: done.translatedIn ?? undefined,
            }
          )
        : undefined,
      committed: true,
    };
  } catch (error: unknown) {
    // Out of date: answered after the rollback, from the entry as it is now.
    if (staleWrite.at && check.kind === "judge") {
      return ctx.staleVersionAnswer(
        params,
        check.given,
        staleWrite.at
      ) as Promise<CollectionServiceResult<FieldRewriteResult>>;
    }
    return {
      ...errorToServiceResult(
        await asNotMigrated(
          error,
          collectionNotMigrated(ctx.collectionService, params.collectionName, {
            trusted: params.overrideAccess,
          }),
          { written: committed }
        ),
        { defaultMessage: "Failed to rewrite the field" },
        ctx.dialect
      ),
      committed,
    };
  }
}

/**
 * Whether a person may rewrite the entry: their update of it, in the
 * language the rewrite reaches, and where the collection has a publish
 * lifecycle their publish of it, since a rewrite changes the live copy.
 * Null for the system, which asks neither. Asked before anything is read
 * on the write's transaction.
 */
async function rewriteRefusal(
  ctx: CollectionWriteContext,
  params: RewriteParams,
  collection: unknown,
  locale: string | undefined
): Promise<CollectionServiceResult<FieldRewriteResult> | null> {
  if (params.overrideAccess) return null;
  const asked = {
    collectionName: params.collectionName,
    entryId: params.entryId,
    user: params.user,
    overrideAccess: false,
    routeAuthorized: false,
    authenticatedScope: params.authenticatedScope,
  };
  const update = await ctx.refusalOfStoredUpdate<FieldRewriteResult>(
    { ...asked, operation: "update" },
    locale
  );
  if (update) return update;
  if ((collection as { status?: boolean }).status !== true) return null;
  // Never route-authorized: a route attests an update, never a publish. A
  // publish rule that answers a filter allows it where the entry matches.
  return ctx.refusalOfStoredUpdate<FieldRewriteResult>(
    { ...asked, operation: "publish" },
    locale
  );
}

/** The body of {@link rewriteField}, in its transaction. */
async function rewriteFieldInTx(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewriteInTx
): Promise<{
  version: string;
  copies: FieldRewriteCopy[];
  liveRow: Record<string, unknown> | null;
  eventRecorded: boolean;
  translatedIn: string | null;
}> {
  const { params, tableName } = args;
  const translatedIn = args.translatedIn ?? null;
  const ref = {
    scopeKind: "collection" as const,
    scopeSlug: params.collectionName,
    entryId: params.entryId,
  };
  const { languagesTable, filteredWrites } = await judgeRewriteUnderLock(
    ctx,
    tx,
    args,
    translatedIn
  );
  const decided = await decideRewriteValues(
    ctx,
    tx,
    args,
    ref,
    translatedIn,
    filteredWrites
  );
  const { liveChanges, drafts } = decided;
  // A change to the live copy outside any publish: what governs publishing is asked, under
  // the row lock and before anything is written, whether published content may change in
  // place. A workflow lets it only past review, since no approval covers it.
  if (liveChanges) {
    await refuseLiveRewrite(tx, {
      scope: { kind: "collection", slug: params.collectionName },
      entryId: params.entryId,
      translatedIn,
      caller: params,
      withoutReview: args.call.request.withoutReview,
    });
  }
  // Whether each language's pending change was already behind the live
  // shared values on a field other than this one, read before the live
  // copy moves: such a change keeps its base (`moveRewrittenDraftBases`).
  const behindBefore = await draftsBehindLive(tx, {
    localized: args.localized,
    field: args.field,
    translatedIn,
    ref,
    liveBefore: decided.liveBefore,
    slots: decided.held,
  });

  if (liveChanges) {
    // The live copy: its row, or its language's row for a translated
    // field. The entry's own counter moves once with its shared values and
    // with any draft; a translated value alone moves only its language's,
    // so a read of another language stays current.
    await writeRewrittenLiveValue(ctx, tx, args, {
      value: decided.liveValue,
      stored: decided.liveBefore.main,
      translatedIn,
      at: new Date(),
      movesMain: translatedIn === null || drafts.length > 0,
    });
    // The rewritten row may not move the entry out of a filter that
    // judged the rewrite: refused, the whole rewrite rolls back.
    const [firstFilter] = filteredWrites;
    const movedOut =
      firstFilter &&
      (await ctx.refusalMovedOutOfWriteFilters(
        tx,
        firstFilter.schema,
        params.entryId,
        filteredWrites
      ));
    if (movedOut) throw errorFromServiceEnvelope(movedOut);
  } else if (drafts.length > 0) {
    // Only drafts move: the entry's version still does, as a draft save's
    // does, so a later save from an older read is refused.
    await bumpDocumentRevision(
      tx,
      tableName,
      { id: params.entryId },
      args.actor
    );
  }
  const liveAfter = await rewriteLiveDocument(ctx, tx, args, translatedIn);
  const captured = liveChanges
    ? await captureRewrittenLive(ctx, tx, args, liveAfter.main, translatedIn)
    : null;

  // Every language draft holding the field is judged against the live
  // value the rewrite moved, whether its own value moved or not. Pinned
  // before the drafts are saved, so their retention keeps the version the
  // bases now name.
  if (liveChanges) {
    await moveRewrittenDraftBases(tx, {
      localized: args.localized,
      translatedIn,
      ref,
      slots: decided.held,
      behindBefore,
      liveAfter,
    });
  }

  // Each draft whose value moved, saved as a save of it is, each still a
  // draft.
  const maxPerDoc = (
    args.collection as { versions?: ResolvedVersionsConfig | null }
  ).versions?.maxPerDoc;
  const saved: { versionNo: number | null; locale: string | null }[] = [];
  const reach = await ctx.passwordReach(args.fields, tx.getDrizzle());
  for (const { slot, value } of drafts) {
    const versionNo = await saveRewrittenDraft(tx, ctx.versionCapture, {
      ref,
      field: args.field,
      fields: args.fields,
      reach,
      slot,
      value,
      liveAfter: liveAfter.document,
      maxPerDoc,
      rewrittenBy: params.user?.id ?? null,
      componentLocale: ctx.componentSnapshotLocale(undefined),
    });
    saved.push({ versionNo, locale: slot.locale });
  }
  // An approval no longer holds over content the rewrite changed: each
  // changed copy withdraws it as a save of that copy does.
  await withdrawRewrittenApprovals(ctx, tx, args, [
    ...(captured
      ? [{ versionNo: captured.versionNo, locale: translatedIn, live: true }]
      : []),
    ...saved.map(save => ({ ...save, live: false })),
  ]);

  const copies = rewrittenCopies(decided);
  // A rewrite that changed nothing records nothing.
  const eventRecorded =
    copies.length === 0
      ? false
      : await recordRewriteEvents(ctx, tx, args, {
          copies,
          translatedIn,
          versionNo: captured?.versionNo ?? null,
          live: captured
            ? {
                document: captured.document,
                previous: decided.liveBefore.document,
              }
            : null,
        });
  const version = await documentVersionOn(tx, {
    dialect: ctx.dialect,
    table: tableName,
    id: params.entryId,
    languagesTable,
    localization: ctx.localization,
    locale: translatedIn ?? undefined,
  });
  return {
    version: version ?? "",
    copies,
    liveRow: captured?.document ?? null,
    eventRecorded,
    translatedIn,
  };
}

/**
 * Take the entry's row lock and judge the rewrite under it: a person's
 * update rule asked again on the locked row, and the version given against
 * the main row and the languages it names. Answers the entry's translation
 * table, or null where it keeps none. Nothing is written yet.
 */
async function judgeRewriteUnderLock(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewriteInTx,
  translatedIn: string | null
): Promise<{
  languagesTable: string | null;
  filteredWrites: FilteredTransactionWrite[];
}> {
  const { params, tableName, check } = args;
  // The lock every save and publish of this entry takes, so nothing moves
  // the copies between the judgement below and the writes.
  await tx.lockRow(tableName, params.entryId);
  // Asked again on the locked row, so a change since the check above
  // cannot move the entry out of a rule's filter and still be written. A
  // rule that answers a filter has it kept, so the row the rewrite leaves
  // is judged against it before the transaction commits.
  const filteredWrites: FilteredTransactionWrite[] = [];
  await ctx.refuseRewriteUnderLock(
    tx,
    args,
    filteredWrites,
    translatedIn ?? undefined
  );
  const companion = await ctx.fileManager.loadCompanionSchema(
    params.collectionName,
    tx.getDrizzle()
  );
  const languagesTable = translationTableOf(companion);
  // The main row's counter moves with every save of the live copy's shared
  // values and of any draft, so one version covers every copy a rewrite
  // reaches. The languages the given version names are judged with it.
  const given = check.kind === "judge" ? check.given : undefined;
  const before = await refuseIfMainMoved(
    tx,
    ctx.dialect,
    check,
    {
      table: tableName,
      id: params.entryId,
      languages: languagesJudged(
        languagesTable,
        given ? Object.keys(given.languages) : undefined
      ),
    },
    args.staleWrite
  );
  if (!before) {
    throw NextlyError.notFound({
      logContext: {
        reason: "field-rewrite-entry-missing",
        collection: params.collectionName,
        id: params.entryId,
      },
    });
  }
  return { languagesTable, filteredWrites };
}

/**
 * Each copy's new value: the live copy's and that of every draft holding
 * the field, decided and judged before any copy is written, so one that
 * fails leaves every copy as it was.
 */
async function decideRewriteValues(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewriteInTx,
  ref: VersionRef,
  translatedIn: string | null,
  /** The filters the rewrite was judged by under the lock (`judgeRewriteUnderLock`). */
  filteredWrites: FilteredTransactionWrite[]
): Promise<
  RewriteCopiesDecided & {
    liveBefore: Awaited<ReturnType<WithoutContext<typeof rewriteLiveDocument>>>;
  }
> {
  const liveBefore = await rewriteLiveDocument(ctx, tx, args, translatedIn);
  const decided = await proposeRewriteCopies({
    set: args.call.request.set,
    field: args.field,
    translatedIn,
    liveValue: liveBefore.value,
    workingDrafts: await new VersionsRepository(tx).findAllWorkingDrafts(ref),
  });
  // A rewrite of a field kept on the shared row, or one whose copies change a container's
  // structure or shared values, changes what every language shows: while another language is
  // live it is judged as a publish of the shared part is, and each copy's field rules in each
  // language showing it. One changing only a container's text in its own language is judged in
  // that language alone (`rewriteChangesShared`), read off the copies decided under the lock.
  const judgedIn =
    args.sharedRewrite !== undefined &&
    rewriteChangesShared(decided, await ctx.rewriteContainerOf(tx, args))
      ? await ctx.judgeSharedRewriteUnderLock(tx, args, filteredWrites)
      : null;
  // Each other language showing a shared rewrite is asked its field rules of the copy as it is
  // shown it, laid over its own live document (`rewriteShownIn`); each read once, on `tx`. Each
  // copy's own rules read it over its own document (`rewriteDocuments`).
  const documents = rewriteDocuments({
    live: liveBefore.document,
    translatedIn,
    localization: ctx.localization,
    read: locale =>
      rewriteLiveDocument(ctx, tx, args, locale).then(live => live.document),
    editorsView: (locale, live) =>
      ctx.asItsEditorsSeeIt({
        stored: live,
        storedId: args.params.entryId,
        collectionName: args.params.collectionName,
        fields: args.fields,
        params: { locale: locale ?? undefined },
        executor: tx.getDrizzle(),
        tx,
      }),
  });
  let keys: ReturnType<typeof partKeysOf> | undefined;
  await judgeRewriteCopies(decided, (copy, value, current) =>
    judgeRewrittenCopy({
      languages: judgedIn,
      copy,
      own: () =>
        assertRewrittenValueAllowed(ctx, tx, args, copy, {
          value,
          current,
          documents,
        }),
      shownIn: async locale => {
        const read = documents.liveIn(locale);
        keys ??= partKeysOf(args.fields, { executor: tx.getDrizzle() });
        const live = await read;
        await refuseRewrittenValueByFieldRules(ctx, tx, args, copy, {
          ...rewriteShownIn({
            field: args.field,
            value,
            current,
            keys: await keys,
            live,
          }),
          standing: live,
        });
      },
    })
  );
  return { ...decided, liveBefore };
}

/**
 * A version of the live copy as the rewrite left it, as a save of it
 * records one: its document as events carry it, the version recorded (or
 * null where the collection keeps none), and the collection's retention.
 */
async function captureRewrittenLive(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewriteInTx,
  parentRow: Record<string, unknown>,
  translatedIn: string | null
): Promise<{
  document: Record<string, unknown>;
  versionNo: number | null;
  maxPerDoc: number | false | undefined;
}> {
  const { params, fields, tableName } = args;
  const versionsConfig = (
    args.collection as { versions?: ResolvedVersionsConfig | null }
  ).versions;
  // The relations in the language rewritten, so the version and the event
  // never pair one language's values with another's field groups.
  const relations = await ctx.buildFullSnapshotRelations(
    tx,
    params.entryId,
    params.collectionName,
    tableName,
    fields,
    fields.filter(
      f => f.type === "relationship" && f.options?.relationType === "manyToMany"
    ),
    translatedIn ?? undefined
  );
  // A translated rewrite records that language as it stands, its own
  // status included: a draft translation is never recorded as published.
  const recorded = { ...parentRow };
  if (translatedIn !== null && args.languageStatusTable) {
    const inLanguage = await readCompanionLocaleStatus(
      tx.getDrizzle(),
      args.languageStatusTable.table,
      params.entryId,
      translatedIn,
      cachedCompanionReadiness(
        ctx.adapter,
        args.languageStatusTable.companionTableName
      )
    );
    if (inLanguage !== null && inLanguage !== undefined) {
      recorded.status = inLanguage;
    }
  }
  const documentParts = { parentRow: recorded, ...relations };
  const parts = { documentParts, document: assembleDocument(documentParts) };
  const versionNo = await ctx.captureTxVersion(tx, {
    collectionName: params.collectionName,
    entryId: params.entryId,
    contentStatus: (recorded as { status?: unknown }).status,
    createdBy: params.user?.id ?? null,
    versionsConfig,
    documentParts: parts.documentParts,
    fields,
    ...(translatedIn === null ? {} : { localeTag: translatedIn }),
    changedParts: () => partOfRewrittenField(translatedIn),
    onlyIfChanged: true,
    lifecycle: (args.collection as { status?: boolean }).status === true,
  });
  return {
    document: parts.document,
    versionNo,
    maxPerDoc: versionsConfig?.maxPerDoc,
  };
}

/**
 * What a rewrite records beside its writes: one history event of its own
 * kind naming the field, each copy and the reason, never an overwrite (a
 * plugin acting as the system is named as itself); the media the live copy
 * now uses; and the `entry.updated` event for the live change. Answers
 * whether that event was recorded.
 */
async function recordRewriteEvents(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewriteInTx,
  rewrite: {
    copies: readonly FieldRewriteCopy[];
    translatedIn: string | null;
    versionNo: number | null;
    /** The live copy before and after, where the rewrite changed it. */
    live: {
      document: Record<string, unknown>;
      previous: Record<string, unknown>;
    } | null;
  }
): Promise<boolean> {
  const { call, params, fields, tableName, field, actor } = args;
  const { translatedIn } = rewrite;
  await ctx.recordHistoryEvent(
    tx,
    params.collectionName,
    params.entryId,
    fieldRewriteEvent({
      field,
      copies: rewrite.copies,
      reason: call.request.reason,
      actor,
      personName: params.user?.name ?? null,
      plugin: call.plugin,
      versionNo: rewrite.versionNo,
      localized: args.localized,
      translatedIn,
    })
  );
  // A change to drafts alone changes nothing a visitor sees: no media
  // usage to refresh and no public event, as a draft save records none.
  if (rewrite.live === null) return false;
  // Which media items the entry uses now, from what the live copy stores.
  await ctx.recordEntryMediaUsage(tx, {
    collectionName: params.collectionName,
    entryId: params.entryId,
    tableName,
    fields,
  });
  return recordMutationEvent(tx, {
    type: "entry.updated",
    resource: {
      kind: "entry",
      collection: params.collectionName,
      id: params.entryId,
      ...(translatedIn === null ? {} : { locale: translatedIn }),
    },
    data: rewrite.live.document,
    previous: rewrite.live.previous,
    fields: await webhookFieldTreeIfRecording(
      ctx,
      params.collectionName,
      fields,
      tx.getDrizzle()
    ),
    actor,
    publication: {
      statusAfter: undefined,
      statusBefore: undefined,
      promotedPendingEdits: false,
      restores: false,
      requestEdits: true,
    },
  });
}

/**
 * The live copy as a rewrite reads it, on its transaction: the main row in
 * the read shape (with the language's translated values over it, for a
 * translated field), the document as a version snapshot holds it, its shared
 * fields, and the field's current live value.
 */
async function rewriteLiveDocument(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: {
    params: RewriteParams;
    fields: FieldDefinition[];
    tableName: string;
    field: string;
  },
  translatedIn: string | null
): Promise<
  SharedComparison & {
    main: Record<string, unknown>;
    document: Record<string, unknown>;
    value: unknown;
  }
> {
  const { params, fields, tableName, field } = args;
  // Built from the registry row, where this process has not built it yet,
  // on the rewrite's own connection: through the pool it would wait for the
  // connection this transaction holds.
  const schema = await ctx.fileManager.loadDynamicSchema(
    params.collectionName,
    tx.getDrizzle()
  );
  const [row] = await tx
    .getDrizzle<typeof ctx.db>()
    .select()
    .from(schema)
    .where(eq(schema.id, params.entryId))
    .limit(1);
  if (!row) {
    throw NextlyError.notFound({
      logContext: {
        reason: "field-rewrite-entry-missing",
        collection: params.collectionName,
        id: params.entryId,
      },
    });
  }
  const own = convertTimestampsToCamelCase({
    ...(row as Record<string, unknown>),
  });
  // Decoded by the fields stored at this level, a field inside an unnamed
  // layout group included, so a JSON value reaches `set.from` parsed.
  const stored = addressableFields(fields) as unknown as FieldDefinition[];
  const translations =
    translatedIn === null
      ? {}
      : await ctx.readCompanionLocalizedValues(
          tx,
          params.collectionName,
          params.entryId,
          translatedIn
        );
  // Redacted as every recorded copy of a row is: a password hash or a
  // server-only column never reaches a version, an event or a comparison.
  const reach = await ctx.passwordReach(fields, tx.getDrizzle());
  const main = ctx.deserializeJsonFieldsForSnapshot(
    { ...own, ...translations },
    stored
  );
  ctx.redactSnapshotRow(main, fields, tableName, reach);
  const shared = ctx.deserializeJsonFieldsForSnapshot(own, stored);
  ctx.redactSnapshotRow(shared, fields, tableName, reach);
  const { live, ...comparison } = await ctx.liveSharedDocument(tx, {
    collectionName: params.collectionName,
    entryId: params.entryId,
    tableName,
    fields,
    main: shared,
    locale: translatedIn,
  });
  return {
    ...comparison,
    main,
    document: translatedIn === null ? live : { ...live, ...translations },
    value: translatedIn === null ? live[field] : main[field],
  };
}

/**
 * Refuse a copy's new value that the write would not take: one a field rule
 * keeps from the person it is made for, or one the field's own checks
 * refuse, named with the copy it was for. Nothing is written yet.
 */
async function assertRewrittenValueAllowed(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewrittenValueJudged,
  copy: FieldRewriteCopy,
  judged: {
    value: unknown;
    current: unknown;
    /** Where the copy's own document is read, which its rules read the new value over. */
    documents: RewriteDocuments;
  }
): Promise<void> {
  const { params, fields, field } = args;
  const written = rewritePayloadValue(ctx, args, judged.value);
  await refuseRewrittenValueByFieldRules(ctx, tx, args, copy, {
    value: judged.value,
    current: judged.current,
    standing: await judged.documents.standing(copy),
  });
  // Judged by the language rules an update in that language is: a
  // translated field another language may leave blank is not required
  // there.
  const localeCtx =
    copy.locale === null
      ? undefined
      : await ctx.localizedRequiredContext(
          params.collectionName,
          copy.locale,
          tx.getDrizzle()
        );
  const issues = await ctx.entryIssues({
    data: { [field]: written },
    fields,
    collectionName: params.collectionName,
    mode: "update",
    user: params.user,
    reader: params,
    id: params.entryId,
    tx,
    ...(copy.locale === null ? {} : { writeLocale: copy.locale, localeCtx }),
  });
  refuseRewrittenValue(issues, copy);
}

/**
 * A copy's new value as a write takes it: the snapshot form a rewrite hands
 * and receives, restored to a payload as a promoted draft's values are.
 */
function rewritePayloadValue(
  ctx: CollectionWriteContext,
  args: {
    collection: unknown;
    fields: FieldDefinition[];
    field: string;
    localized: boolean;
  },
  value: unknown
): unknown {
  const payload = rewriteRestorePayload(ctx, args, value);
  if (!Object.hasOwn(payload, args.field)) {
    throw NextlyError.invalidInput({
      message: `The field "${args.field}" can't be rewritten: its value can't be written back as given.`,
    });
  }
  return payload[args.field];
}

/**
 * A copy's current value in the form {@link rewritePayloadValue} gives its
 * new one, for the two to be compared; as it is where a payload holds none
 * of it (an empty value).
 */
function restoredPayloadValue(
  ctx: CollectionWriteContext,
  args: Parameters<WithoutContext<typeof rewritePayloadValue>>[0],
  value: unknown
): unknown {
  const payload = rewriteRestorePayload(ctx, args, value);
  return Object.hasOwn(payload, args.field) ? payload[args.field] : value;
}

/** `value` for the rewritten field, restored to a payload as a promoted draft's values are. */
function rewriteRestorePayload(
  ctx: CollectionWriteContext,
  args: Parameters<WithoutContext<typeof rewritePayloadValue>>[0],
  value: unknown
): Record<string, unknown> {
  const { payload } = buildRestorePayload(
    { [args.field]: value },
    args.fields as unknown as FieldConfig[],
    promoteRestoreContext({
      collection: args.collection,
      fields: args.fields,
      collectionHasStatus:
        (args.collection as { status?: boolean }).status === true,
      splitComponentSchemas: null,
      documentLocalized: args.localized,
    })
  );
  return payload;
}

/**
 * Write a copy's new value to the live copy: the entry's row, or its
 * language's row for a translated field, shaped as an update shapes it,
 * with the counters it moves (`movesMain`, and the language row's with its
 * upsert) moved once in the same statements.
 */
async function writeRewrittenLiveValue(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: {
    params: RewriteParams;
    collection: unknown;
    fields: FieldDefinition[];
    tableName: string;
    field: string;
    localized: boolean;
    check: VersionCheck;
    staleWrite: StaleWriteHolder;
    actor: RequestActor;
  },
  write: {
    value: unknown;
    stored: Record<string, unknown>;
    translatedIn: string | null;
    at: Date;
    /** Whether the entry's own counter moves, beside its language's. */
    movesMain: boolean;
  }
): Promise<void> {
  const { params, fields, field, tableName } = args;
  const data: Record<string, unknown> = {
    [field]: rewritePayloadValue(ctx, args, write.value),
  };
  // Shaped by the fields stored at this level, so a value inside an
  // unnamed layout group is encoded for its column as any other is.
  ctx.shapeWriteParts(
    data,
    addressableFields(fields) as unknown as FieldDefinition[],
    [],
    args.collection,
    {
      stored: write.stored,
      reach: await ctx.passwordReach(fields, tx.getDrizzle()),
      // A field rewrite writes what the system holds: never refused for a row id.
      malformedIds: "keep",
    }
  );
  // A translated value goes to its language's row, and leaves `data`.
  const translation =
    write.translatedIn === null
      ? null
      : await ctx.splitLocalizedWriteData(
          params.collectionName,
          data,
          write.translatedIn,
          false,
          tx.getDrizzle()
        );
  const columns: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    columns[toSnakeCase(key)] = value;
  }
  columns.updated_at = write.at;
  if (write.movesMain) {
    Object.assign(columns, revisionBumpColumns(args.actor, write.at));
  }
  const given = args.check.kind === "judge" ? args.check.given : undefined;
  await ctx.writeRowAndTranslation(tx, {
    tableName,
    entryId: params.entryId,
    columns,
    translation,
    savedBy: args.actor,
    // Where the rewritten value came from, as any live write records it:
    // a rewrite of a source value puts its translations out of date.
    provenance: {
      collectionName: params.collectionName,
      promotesDraft: false,
    },
    // The language row's version is claimed where the version given names
    // it; the main row's was judged under the lock already.
    ...(translation &&
    given &&
    Object.hasOwn(given.languages, translation.writeLocale)
      ? {
          judge: {
            check: args.check,
            locale: translation.writeLocale,
            mainTable: tableName,
            holder: args.staleWrite,
          },
        }
      : {}),
  });
}

/**
 * Withdraw the workflow approvals the rewrite's changes no longer match,
 * as each save of a changed copy withdraws them: the live copy's version,
 * with the translated fields written in place where a language's were,
 * and each draft's.
 */
async function withdrawRewrittenApprovals(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: {
    params: RewriteParams;
    collection: unknown;
    fields: FieldDefinition[];
    actor: RequestActor;
  },
  saves: readonly {
    versionNo: number | null;
    locale: string | null;
    live: boolean;
  }[]
): Promise<void> {
  const { params } = args;
  await withdrawApprovalsOnRewrite(
    tx,
    { adapter: ctx.adapter },
    {
      document: {
        scopeKind: "collection",
        scopeSlug: params.collectionName,
        entryId: params.entryId,
      },
      actor: args.actor,
      personName: params.user?.name ?? null,
      inPlaceTranslated: translatedInPlace(args.collection, args.fields),
    },
    saves
  );
}

/**
 * {@link webhookFieldTree}, but SKIPPED when the collection opted out of
 * recording. Component expansion issues a registry read per component slug, and
 * `recordMutationEvent` short-circuits on the opt-out before it ever reads
 * `fields` — so for a `webhooks: false` collection that work is pure waste, and
 * a scalar write should never be able to fail on a component/relation read it
 * does not need. Returns the raw fields unchanged in that case (they go unread).
 *
 * Only for a write whose outbox event is the tree's one reader. A write that
 * also announces an in-process `collection.<slug>.*` event names its changed
 * fields from the tree, and that event is announced whatever the opt-out, so
 * it takes {@link webhookFieldTree}.
 */
async function webhookFieldTreeIfRecording(
  ctx: CollectionWriteContext,
  collectionSlug: string,
  fields: readonly SensitiveFieldSource[],
  executor?: unknown
): Promise<readonly SensitiveFieldSource[]> {
  // Gate only on a decision that holds for the WHOLE write. The endpoint/audit
  // flag can flip on between this pre-record expansion and the in-transaction
  // recordMutationEvent, and a registry-stored (`db`) opt-out can be flipped by
  // the background policy refresh for the same reason; skipping expansion here
  // while the choke point then records would ship component-nested
  // secret/hidden values unstripped. Config-sourced opt-outs (`code` and
  // `plugin`, which is what the form-builder's submissions collection uses)
  // cannot change mid-write, so they still skip the work. The choke point
  // still gates the actual write, so a gated-off collection records nothing —
  // only this expansion runs, exactly as before endpoint gating.
  if (isRecordingDisabledByConfig("collection", collectionSlug)) return fields;
  return ctx.webhookFieldTree(fields, executor);
}

/**
 * How a rewrite of a shared field of a translated entry is judged while it is live, read before
 * the transaction (`sharedRewriteJudgedIn` says when): such a rewrite changes what every
 * language shows, so it is judged as a publish of the shared part is, the person's update and
 * publish told every language (null where they allow it, or for the system); and whether the
 * entry's languages keep a status of their own, which says how to read which are live under the
 * row lock.
 */
async function sharedRewriteJudgement(
  ctx: CollectionWriteContext,
  params: RewriteParams,
  collection: unknown,
  companion: CompanionSchema | null | undefined
): Promise<NonNullable<RewriteInTx["sharedRewrite"]>> {
  return {
    refusal: params.overrideAccess
      ? null
      : await withRuleLanguage(
          writeLanguagesFor(ctx.localization, EVERY_LOCALE),
          () => rewriteRefusal(ctx, params, collection, undefined)
        ),
    languagesKeepStatus:
      companion?.hasStatus === true &&
      !(await ctx.companionLacksStatus(params.collectionName)),
  };
}

/**
 * Refuse a copy's new value that a field rule keeps from the person the rewrite is made for,
 * judged on the copy as an update of it is, against the value it replaces, in the form the write
 * takes both: a replaced group or repeater that leaves out a value the person may not change
 * would otherwise delete it. Laid over `standing`, the document of the language the rules are
 * asked in, where one is given (`refuseRewriteKeptByFieldRules`). Nothing for the system.
 */
async function refuseRewrittenValueByFieldRules(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  args: RewrittenValueJudged,
  copy: FieldRewriteCopy,
  judged: {
    value: unknown;
    current: unknown;
    standing?: Record<string, unknown>;
  }
): Promise<void> {
  const { params, fields, field, grants } = args;
  if (params.overrideAccess) return;
  await refuseRewriteKeptByFieldRules({
    field,
    written: rewritePayloadValue(ctx, args, judged.value),
    current: restoredPayloadValue(ctx, args, judged.current),
    copy,
    rules: {
      fields: addressableFields(fields) as unknown as FieldConfig[],
      source: ctx.fieldGroupDataService,
      access: { ...ctx.fieldGroupAccess(params), grants },
      executor: tx.getDrizzle(),
      ownRules: (document, entry) =>
        applyFieldWriteAccess({
          kind: "collection",
          slug: params.collectionName,
          data: document,
          operation: "update",
          user: params.user,
          authenticatedScope: params.authenticatedScope,
          overrideAccess: false,
          id: params.entryId,
          grants,
          entry,
        }),
    },
    logContext: { collection: params.collectionName },
    ...(judged.standing === undefined ? {} : { standing: judged.standing }),
  });
}
