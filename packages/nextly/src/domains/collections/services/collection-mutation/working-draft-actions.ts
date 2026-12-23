/**
 * What an entry's pending changes can be made to do outside a save: discarded, their shared
 * values taken live, or judged before a promotion. The service's `discardWorkingDraft`,
 * `takeLiveSharedValues` and `workingDraftPromotionRefused` delegate here.
 *
 * @module domains/collections/services/collection-mutation/working-draft-actions
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { eq } from "drizzle-orm";

import {
  withRuleLanguage,
  writeLanguagesFor,
} from "../../../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import {
  actorForWrite,
  type RequestActor,
} from "../../../../auth/request-actor";
import type { FieldConfig } from "../../../../collections/fields/types";
import {
  asNotMigrated,
  collectionNotMigrated,
  collectionRowNotMigrated,
} from "../../../../database/with-db-errors";
import { NextlyError } from "../../../../errors";
import { errorFromServiceEnvelope } from "../../../../errors/from-service-envelope";
import type { ResolvedVersionsConfig } from "../../../../schemas/versions/types";
import { convertTimestampsToCamelCase } from "../../../../shared/lib/case-conversion";
import {
  applyFieldWriteAccess,
  type CallerGrants,
  resolvedCallerGrants,
} from "../../../../shared/lib/field-level-registry";
import type { DynamicCollectionService } from "../../../dynamic-collections";
import { refuseWriteIfRemovedFromCode } from "../../../dynamic-collections/services/removed-from-code-writes";
import { keepDeniedInCleanedPart } from "../../../field-groups/field-group-write-access";
import { forgetRecoveryPointIn } from "../../../i18n/forget-recovery-point";
import { forgetRemovedRowsSuggestions } from "../../../i18n/pipeline/suggestion-rows";
import { discardDraftProvenance } from "../../../i18n/provenance/record-provenance";
import { isCompanionReady } from "../../../i18n/runtime/companion-readiness";
import {
  bumpDocumentRevision,
  documentVersionOn,
  translationTableOf,
} from "../../../versions/document-revision";
import {
  draftsKeptByPart,
  partKeysOf,
  SHARED_DRAFT_SLOT,
} from "../../../versions/part-drafts";
import {
  clearLeftOverText,
  removePendingChangeJudged,
} from "../../../versions/remove-pending-change";
import {
  snapshotRecord,
  takeLiveSharedValuesInto,
  takenLiveValues,
  type TakenLiveValues,
  wholeWritableFields,
} from "../../../versions/shared-publish-base";
import {
  type DocumentRevisionState,
  givenOf,
  judgedLanguage,
  judgedLanguageStates,
  languagesJudged,
  type PartState,
  refuseIfMainMoved,
  type StaleWriteHolder,
} from "../../../versions/stale-version";
import { resolveComponentFieldMap } from "../../../versions/tag-component-types";
import { VersionsRepository } from "../../../versions/versions-repository";
import { workingDraftLocale } from "../../../versions/working-draft-locale";
import { closeReviewOnDiscard } from "../../../workflows/review-state-cleanup";
import type { CollectionMutationService } from "../collection-mutation-service";
import { fieldTrustOf } from "../collection-query-service";
import type { CollectionServiceResult, UserContext } from "../collection-types";
import { collectionFields, collectionTableName } from "../collection-utils";
import { loadedRegistryRowOf } from "../entry-write-hold";
import type { WriteTries } from "../write-tries";
import type { ReleaseWriteContext } from "./going-live";
import { errorToServiceResult } from "./results";
import type { CollectionWriteContext } from "./write-context";
import type { PendingChangeJudging } from "./write-params";

/** The work of {@link CollectionMutationService.workingDraftPromotionRefused}, which delegates here with its context. */
export async function workingDraftPromotionRefused(
  ctx: CollectionWriteContext,
  params: {
    collectionName: string;
    entryId: string;
    /** The working draft the read would show, as stored. */
    snapshot: unknown;
    /** The slot it is kept under, as the read keyed it. */
    draftLocale: string | null;
    /** The language read, whose translations the stored entry is judged with. */
    locale: string | undefined;
    user: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }
): Promise<boolean> {
  // Judged in the status write's language, whatever the read that asks it
  // involves: a field rule told every language could refuse a promotion
  // the write allows, or allow one it refuses.
  return withRuleLanguage(
    writeLanguagesFor(ctx.localization, params.locale),
    () => judgeWorkingDraftPromotion(ctx, params)
  );
}

/** {@link workingDraftPromotionRefused}, in the language it is asked in. */
async function judgeWorkingDraftPromotion(
  ctx: CollectionWriteContext,
  params: Parameters<
    CollectionMutationService["workingDraftPromotionRefused"]
  >[0]
): Promise<boolean> {
  // No rule a promotion asks could refuse it.
  if (!ctx.promotionRulesCanAsk(params.collectionName)) return false;
  const collection = await ctx.releaseCollection(params.collectionName);
  if (collection === null) return true;
  const base = await ctx.releaseWriteContext(
    collection,
    params.collectionName,
    "published"
  );
  if (base.promoteRestoreCtx === null) return true;
  // The status write of the language read, not the release's write of every
  // language: its draft, and the stored values it is compared with.
  const localizedUpdate = await ctx.splitLocalizedWriteData(
    params.collectionName,
    base.finalData,
    params.locale,
    false
  );
  const shared: ReleaseWriteContext = {
    ...base,
    locale: params.locale,
    draftLocaleKey: params.draftLocale,
    localizedUpdate,
  };
  const row = await ctx.storedEntry(params.collectionName, params.entryId);
  if (row === undefined) return true;
  const entryId = String(row.id);
  const live = (
    await ctx.storedDocumentsOf({
      collectionName: params.collectionName,
      rows: new Map([[entryId, row]]),
      tableName: collectionTableName(collection, params.collectionName),
      fields: shared.fields,
      manyToManyFields: shared.manyToManyFields,
      locale: localizedUpdate?.writeLocale,
      reads: await ctx.goingLiveReadsOf(
        params.collectionName,
        new Map([[entryId, row]])
      ),
    })
  ).get(entryId);
  if (live === undefined) return true;
  const refused = await ctx.promotionAccessIssues(shared, {
    collectionName: params.collectionName,
    entryId,
    snapshot: params.snapshot,
    restoreCtx: base.promoteRestoreCtx,
    live,
    user: params.user,
    authenticatedScope: params.authenticatedScope,
    grants: await resolvedCallerGrants(params.user, params.authenticatedScope),
  });
  return refused.length > 0;
}

/** The work of {@link CollectionMutationService.discardWorkingDraft}, which delegates here with its context. */
export async function discardWorkingDraft(
  ctx: CollectionWriteContext,
  params: {
    collectionName: string;
    entryId: string;
    /**
     * Which language's pending change to discard. Discarding is one language's
     * concern: a document can hold a pending change in several at once, and
     * removing them all would throw away work in languages the author never
     * opened. Ignored for an unlocalized document, which has one.
     */
    locale?: string | null;
    /**
     * Discard the shared part's pending change alone, leaving each language's: where the shared
     * part keeps a draft of its own (a translated collection under per-language storage).
     */
    shared?: boolean;
    /** Who discarded it, for the document's history. */
    actor?: RequestActor;
    user?: UserContext;
    /**
     * Ask the update `user` was authorized for again under the lock, so a
     * change since the caller judged it cannot move the entry out of an
     * update rule's filter and still have its pending change removed. Set by
     * a caller that authorized the discard as `user`'s update; without it,
     * authorization stays the caller's concern.
     */
    updateUnderLock?: { authenticatedScope?: AuthenticatedScope };
    /** The grants an API key carries, which `user`'s field rules are asked with. */
    authenticatedScope?: AuthenticatedScope;
    /**
     * A trusted caller, whose own discard no field rule judges. Absence of a user is not trust: the
     * rules then answer for a visitor, as on every other write.
     */
    overrideAccess?: boolean;
    /** The route let the caller in, which answers for no field: the rules still judge each. */
    routeAuthorized?: boolean;
    /**
     * The version the pending change was read at (`_rev`) and the overwrite
     * choice (`_overwrite`): discarding a colleague's newer change from an
     * old view would lose it, so a discard is judged as a save of it is.
     */
    version?: Readonly<Record<string, unknown>>;
    /**
     * Told the version the discard left the document at, read on its
     * transaction and spelled for `locale`: for a caller that answers with
     * the document, so the version it hands back is the one this discard
     * produced. Used only once the discard has resolved, so a discard that
     * rolls back hands out none. Not called when there was no draft to
     * discard.
     */
    onVersion?: (version: string | undefined) => void;
  }
): Promise<number> {
  // Refused first when the collection is removed from code, before any hook
  // or read of the entry, so a refused write changes nothing.
  await refuseWriteIfRemovedFromCode("collection", params.collectionName);
  const collection = await ctx.collectionService.getCollection(
    params.collectionName
  );
  const tableName = collectionTableName(collection, params.collectionName);
  const judging = await pendingChangeJudging(ctx, params, collection);
  // Resolved before the transaction: they take a pooled connection.
  const authenticatedScope =
    params.authenticatedScope ?? params.updateUnderLock?.authenticatedScope;
  const grants = await ctx.resolvedGrants(params.user, authenticatedScope);
  // Set by a refusal inside the transaction, answered once it rolls back.
  const staleWrite: StaleWriteHolder = {};
  // The drafts it removed, counted by the delete made under the lock.
  return ctx
    .entryTransaction(
      params.collectionName,
      async tx => {
        // Serialize with concurrent draft-save upserts, which lock this same parent
        // row before writing the sidecar.
        await tx.lockRow(tableName, params.entryId);
        if (params.updateUnderLock) {
          // Route authorization already ran, so only the coarse re-check is
          // skipped; the document's own rules and their filter are asked here.
          const denied = await ctx.refusalOfWriteInTransaction(
            tx,
            {
              collectionName: params.collectionName,
              operation: "update",
              entryId: params.entryId,
              user: params.user,
              overrideAccess: false,
              routeAuthorized: true,
              authenticatedScope: params.updateUnderLock.authenticatedScope,
              executor: tx.getDrizzle(),
            },
            [],
            params.locale ?? undefined
          );
          if (denied) throw errorFromServiceEnvelope(denied);
        }
        // The shared part's draft is kept apart only where each part has its own; elsewhere there
        // is no such draft to discard, and the request is refused rather than read as another.
        if (
          params.shared === true &&
          !(
            draftsKeptByPart() &&
            (collection as { localized?: boolean }).localized === true
          )
        ) {
          throw NextlyError.validation({
            errors: [
              {
                path: "part",
                code: "NO_SHARED_DRAFT",
                message:
                  "This entry keeps no draft of its shared part on its own: discard a language's pending change instead.",
              },
            ],
          });
        }
        const draftLocale =
          params.shared === true
            ? SHARED_DRAFT_SLOT
            : workingDraftLocale({
                documentLocalized:
                  (collection as { localized?: boolean }).localized === true,
                requestLocale: params.locale ?? null,
                defaultLocale: ctx.localization?.defaultLocale ?? null,
              });
        const discardedRef = {
          scopeKind: "collection" as const,
          scopeSlug: params.collectionName,
          entryId: params.entryId,
        };
        // An entry that is not translated has one pending change, kept by
        // part: its shared draft goes with its language's.
        const withShared =
          params.shared !== true &&
          draftsKeptByPart() &&
          (collection as { localized?: boolean }).localized !== true;
        const { removed, judged: before } = await removePendingChangeJudged(
          tx,
          { ref: discardedRef, locale: draftLocale, withShared },
          judging.check,
          () => refuseIfPendingChangeMoved(ctx, tx, judging, staleWrite),
          { main: undefined, language: undefined }
        );
        await clearLeftOverText(tx, discardedRef, {
          keys: () =>
            partKeysOf(collectionFields(collection), {
              executor: tx.getDrizzle(),
            }),
          keepDenied: async (cleaned, values, names) => {
            const fields = collectionFields(
              collection
            ) as unknown as FieldConfig[];
            const trusted = params.overrideAccess && !params.routeAuthorized;
            await keepDeniedInCleanedPart({
              cleaned,
              stored: values,
              names,
              fields,
              fieldGroupFields: ctx.fieldGroupDataService
                ? await resolveComponentFieldMap(fields, slug =>
                    ctx.fieldGroupDataService!.getComponentFields(
                      slug,
                      tx.getDrizzle()
                    )
                  )
                : new Map<string, FieldConfig[]>(),
              access: {
                ...ctx.fieldGroupAccess({
                  user: params.user,
                  authenticatedScope,
                  overrideAccess: trusted,
                }),
                grants,
              },
              ownRules: document =>
                applyFieldWriteAccess({
                  kind: "collection",
                  slug: params.collectionName,
                  data: document,
                  operation: "update",
                  user: params.user,
                  authenticatedScope,
                  overrideAccess: trusted,
                  id: params.entryId,
                  grants,
                }),
            });
          },
        });
        // The author's unsaved work recorded in the discarded language goes
        // with it, so the editor no longer offers to restore what they threw
        // away. Their work recorded in another language stays.
        // Only where a pending change was removed: a discard that found none
        // threw nothing away, and the point is then the only copy of the work.
        // Nor for the shared part's draft: it is kept under no language, which is also how the
        // default language's work is recorded, and discarding it throws no language's work away.
        if (removed > 0 && params.shared !== true) {
          await forgetRecoveryPointIn(tx, {
            ref: discardedRef,
            author: params.user?.id,
            slot: draftLocale,
            documentLocalized:
              (collection as { localized?: boolean }).localized === true,
            defaultLocale: ctx.localization?.defaultLocale ?? null,
          });
        }
        // In the document's history only when there was a draft to discard.
        if (removed > 0) {
          // A reader of the pending change now sees the live entry, so the
          // version they hold no longer describes what they would read.
          await bumpDocumentRevision(
            tx,
            tableName,
            { id: params.entryId },
            actorForWrite(params.actor, params.user)
          );
          // Discarded over a change since the read, by choice: recorded.
          await ctx.recordOverwriteIfAsked(
            tx,
            judging.check,
            {
              collection: params.collectionName,
              id: params.entryId,
              actor: params.actor,
              user: params.user,
            },
            { ...before, locale: judging.locale }
          );
          if (params.onVersion) {
            params.onVersion(
              await documentVersionOn(tx, {
                dialect: ctx.dialect,
                table: tableName,
                id: params.entryId,
                languagesTable: await ctx.translationTableOnTx(
                  tx,
                  collection,
                  tableName
                ),
                localization: ctx.localization,
                locale: params.locale ?? undefined,
              })
            );
          }
          await ctx.recordHistoryEvent(
            tx,
            params.collectionName,
            params.entryId,
            {
              kind: "draftDiscarded",
              actor: actorForWrite(params.actor, params.user),
              personName: params.user?.name ?? null,
              // The history names the part thrown away: a language's pending
              // change by its language, the shared part's by `shared`.
              ...(params.shared === true
                ? { parts: { shared: true } }
                : draftLocale
                  ? {
                      parts: {
                        locales: [draftLocale],
                        ...(withShared ? { shared: true } : {}),
                      },
                    }
                  : {}),
            }
          );
          // What the draft said about where its values came from goes with
          // it; the live values keep their own record.
          if (draftLocale !== null && (await ctx.provenanceRecorded(tx))) {
            await discardDraftProvenance(
              tx,
              { ...discardedRef, locale: draftLocale },
              await ctx.sourcePruning(tx)
            );
          }
          // A row only the discarded draft held keeps no suggestion now that
          // no draft holds it: the save that made the draft protected the row
          // from its prune, so the live structures are judged again here, on
          // the same lock, with the draft gone.
          if (draftLocale !== null && (await ctx.suggestionsKept(tx))) {
            const companion = await ctx.fileManager.loadCompanionSchema(
              params.collectionName,
              tx.getDrizzle()
            );
            const structures = companion
              ? await ctx.storedStructuresOf(
                  tx,
                  params.collectionName,
                  params.entryId,
                  companion
                )
              : undefined;
            if (structures) {
              await forgetRemovedRowsSuggestions(
                tx,
                discardedRef,
                Object.entries(structures).map(([field, structure]) => ({
                  field,
                  structure,
                })),
                () =>
                  new VersionsRepository(tx).findAllWorkingDrafts(discardedRef)
              );
            }
          }
          // The discarded part has nothing unpublished left to review: its
          // review closes with the draft, in this transaction.
          await closeReviewOnDiscard(
            tx,
            { adapter: ctx.adapter },
            {
              document: discardedRef,
              part: draftLocale,
              actor: actorForWrite(params.actor, params.user),
              personName: params.user?.name ?? null,
            }
          );
        }
        return removed;
        // Compared, under the hold, with the registry row this discard loaded.
      },
      undefined,
      loadedRegistryRowOf(collection)
    )
    .catch(async (error: unknown) => {
      // Out of date: answered after the rollback, from the entry as it is now.
      const refused = await ctx.refusalAfterRollback(
        { params, check: judging.check, holder: staleWrite },
        undefined
      );
      if (refused) throw errorFromServiceEnvelope(refused);
      // A discard the database is not migrated for answers as such. Its
      // transaction rolls back whole, so a failure never follows a kept write.
      throw await asNotMigrated(
        error,
        // No caller trust to judge: a discard takes no `overrideAccess`, so it
        // is told the collection alone.
        collectionRowNotMigrated(params.collectionName, collection)
      );
    });
}

/** The work of {@link CollectionMutationService.takeLiveSharedValues}, which delegates here with its context. */
export async function takeLiveSharedValues(
  ctx: CollectionWriteContext,
  params: Parameters<CollectionMutationService["takeLiveOnce"]>[0]
): Promise<CollectionServiceResult<TakenLiveValues>> {
  return ctx.inWriteTries(tries => takeLiveOnce(ctx, params, tries));
}

/** {@link takeLiveSharedValues}, one try of it. */
async function takeLiveOnce(
  ctx: CollectionWriteContext,
  params: {
    collectionName: string;
    entryId: string;
    /** Which language's pending change; the default when none is named. */
    locale?: string | null;
    /** Who took them, for the change's history. */
    actor?: RequestActor;
    user?: UserContext;
    overrideAccess?: boolean;
    routeAuthorized?: boolean;
    authenticatedScope?: AuthenticatedScope;
    /**
     * The version the pending change was read at (`_rev`) and the overwrite
     * choice (`_overwrite`): taking the live values saves the change, so it is
     * judged as a save of it is.
     */
    version?: Readonly<Record<string, unknown>>;
  },
  tries: WriteTries
): Promise<CollectionServiceResult<TakenLiveValues>> {
  // Refused first when the collection is removed from code, before any hook
  // or read of the entry, so a refused write changes nothing.
  await refuseWriteIfRemovedFromCode("collection", params.collectionName);
  // Set by a refusal inside the transaction, answered once it rolls back.
  const staleWrite: StaleWriteHolder = {};
  let judging: PendingChangeJudging | undefined;
  try {
    // An update of this entry: a rule that answers a filter allows it only
    // where the filter matches the entry as it is stored, in the language
    // whose pending change it writes.
    const accessDenied = await ctx.refusalOfStoredUpdate<TakenLiveValues>(
      {
        collectionName: params.collectionName,
        operation: "update",
        entryId: params.entryId,
        user: params.overrideAccess ? undefined : params.user,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        authenticatedScope: params.authenticatedScope,
      },
      params.locale ?? undefined
    );
    if (accessDenied) return accessDenied;
    const collection = await ctx.collectionService.getCollection(
      params.collectionName
    );
    // Without languages every field is the document's own: nothing comes
    // from another language to take, and a take would only overwrite the
    // editor's pending edits.
    if ((collection as { localized?: boolean }).localized !== true) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "This collection has no languages, so there are no shared values from another language to take.",
        logContext: {
          reason: "take-live-unlocalized",
          collection: params.collectionName,
        },
      });
    }
    // Resolved before the transaction: they take a pooled connection.
    const grants = await ctx.resolvedGrants(
      params.user,
      params.authenticatedScope
    );
    judging = await pendingChangeJudging(ctx, params, collection);
    const judged = judging;
    // Compared, under the hold, with the registry row this take loaded.
    const took = await ctx.entryTransaction(
      params.collectionName,
      tx =>
        takeLiveInTx(ctx, tx, collection, params, grants, {
          judging: judged,
          holder: staleWrite,
        }),
      undefined,
      loadedRegistryRowOf(collection, undefined, {
        tries,
      })
    );
    if (!took) {
      throw NextlyError.notFound({
        message: "This language has no pending change.",
        logContext: {
          reason: "take-live-no-pending-change",
          collection: params.collectionName,
          entryId: params.entryId,
        },
      });
    }
    const reader = {
      kind: "collection" as const,
      slug: params.collectionName,
      user: params.user,
      overrideAccess: params.overrideAccess && !params.routeAuthorized,
      authenticatedScope: params.authenticatedScope,
      grants,
    };
    return {
      success: true,
      statusCode: 200,
      message: "The pending change now holds the live shared values.",
      data: await takenLiveValues(reader, took),
    };
  } catch (error: unknown) {
    // Out of date: answered after the rollback, from the entry as it is now.
    const refused = await ctx.refusalAfterRollback(
      {
        params,
        check: judging?.check ?? { kind: "unjudged" },
        holder: staleWrite,
      },
      undefined
    );
    if (refused) return refused as CollectionServiceResult<TakenLiveValues>;
    return errorToServiceResult(
      // A write the database is not migrated for answers as such.
      await asNotMigrated(
        error,
        collectionNotMigrated(ctx.collectionService, params.collectionName, {
          trusted: fieldTrustOf(params),
        })
      ),
      { defaultMessage: "Failed to take the live values" },
      ctx.dialect
    );
  }
}

/**
 * The body of {@link takeLiveSharedValues}, in its transaction: null when
 * the language has no pending change.
 */
async function takeLiveInTx(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  collection: Awaited<ReturnType<DynamicCollectionService["getCollection"]>>,
  params: Parameters<CollectionMutationService["takeLiveSharedValues"]>[0],
  grants: () => Promise<CallerGrants>,
  version: { judging: PendingChangeJudging; holder: StaleWriteHolder }
): Promise<{
  taken: string[];
  remaining: string[];
  live: Record<string, unknown>;
  byHand: ReadonlySet<string>;
} | null> {
  const fields = collectionFields(collection);
  const tableName = collectionTableName(collection, params.collectionName);
  const schema = await ctx.fileManager.loadDynamicSchema(params.collectionName);
  const ref = {
    scopeKind: "collection" as const,
    scopeSlug: params.collectionName,
    entryId: params.entryId,
  };
  const draftLocale = workingDraftLocale({
    documentLocalized:
      (collection as { localized?: boolean }).localized === true,
    requestLocale: params.locale ?? null,
    defaultLocale: ctx.localization?.defaultLocale ?? null,
  });
  // The lock every save and publish of this document takes, so the live
  // values read here are the ones the next publish compares with.
  await tx.lockRow(tableName, params.entryId);
  // The update asked again on the locked row, so a change since it was
  // judged above cannot move the entry out of a filter and still have its
  // pending change written.
  const deniedUnderLock = await ctx.refusalOfWriteInTransaction(
    tx,
    {
      collectionName: params.collectionName,
      operation: "update",
      entryId: params.entryId,
      user: params.overrideAccess ? undefined : params.user,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      authenticatedScope: params.authenticatedScope,
      executor: tx.getDrizzle(),
    },
    [],
    params.locale ?? undefined
  );
  if (deniedUnderLock) throw errorFromServiceEnvelope(deniedUnderLock);
  const pending = await new VersionsRepository(tx).findWorkingDraft(
    ref,
    draftLocale
  );
  const [row] = await tx
    .getDrizzle<typeof this.db>()
    .select()
    .from(schema)
    .where(eq(schema.id, params.entryId))
    .limit(1);
  if (!pending || !row) return null;
  // Judged under the lock, once there is a pending change to rewrite and
  // before it is written: with none, the answer is the one it always was.
  const before = await refuseIfPendingChangeMoved(
    ctx,
    tx,
    version.judging,
    version.holder
  );
  const { live, shared, views, byHand } = await ctx.liveSharedDocument(tx, {
    collectionName: params.collectionName,
    entryId: params.entryId,
    tableName,
    fields,
    main: ctx.deserializeJsonFieldsForSnapshot(
      convertTimestampsToCamelCase({ ...(row as Record<string, unknown>) }),
      fields
    ),
    locale: draftLocale,
  });
  const took = await takeLiveSharedValuesInto(tx, ctx.versionCapture, {
    ref,
    locale: draftLocale,
    shared,
    live,
    views,
    pending: snapshotRecord(pending.snapshot),
    createdBy: params.user?.id ?? null,
    maxPerDoc: (collection as { versions?: ResolvedVersionsConfig | null })
      .versions?.maxPerDoc,
    // Only what this caller may write, whole: a field rule that refuses
    // them a value, at any depth, refuses them taking its live one too.
    // Nor a translated component's shared sub-fields, which are left to the
    // editor to copy by hand.
    mayTake: (stale, change) =>
      wholeWritableFields(
        stale.filter(name => !byHand.has(name)),
        live,
        change,
        data =>
          applyFieldWriteAccess({
            kind: "collection",
            slug: params.collectionName,
            data,
            operation: "update",
            user: params.user,
            authenticatedScope: params.authenticatedScope,
            overrideAccess: params.overrideAccess,
            id: String((row as { id: unknown }).id),
            grants,
          })
      ),
  });
  // A save of the pending change, in its history like any other.
  // What a reader of the pending change sees moved, so its version moves.
  if (took.taken.length > 0) {
    await bumpDocumentRevision(
      tx,
      tableName,
      { id: params.entryId },
      actorForWrite(params.actor, params.user)
    );
    // Saved over a change since the read, by choice: recorded with it.
    await ctx.recordOverwriteIfAsked(
      tx,
      version.judging.check,
      {
        collection: params.collectionName,
        id: params.entryId,
        actor: params.actor,
        user: params.user,
      },
      { ...before, locale: version.judging.locale }
    );
  }
  await ctx.recordSaveHistory(tx, params.collectionName, params.entryId, {
    actor: actorForWrite(params.actor, params.user),
    personName: params.user?.name ?? null,
    locale: draftLocale,
    toState: "draft",
    versionNo: took.versionNo,
  });
  return { taken: took.taken, remaining: took.remaining, live, byHand };
}

/**
 * How a rewrite of one language's pending change is judged (taking the live
 * values into it, or discarding it): from the version its request carries,
 * on the entry's own row and the pending change's language. Decided before
 * the transaction, so a version that names another language is refused as
 * the validation error it is before anything is read under the lock.
 *
 * @throws The validation error of a version that is not one, or that
 *   names no version of the pending change's language.
 */
async function pendingChangeJudging(
  ctx: CollectionWriteContext,
  params: {
    collectionName: string;
    entryId: string;
    locale?: string | null;
    version?: Readonly<Record<string, unknown>>;
  },
  collection: Awaited<ReturnType<DynamicCollectionService["getCollection"]>>
): Promise<PendingChangeJudging> {
  const check = ctx.versionCheckOf(params, { ...params.version });
  if ("success" in check) throw errorFromServiceEnvelope(check);
  const companion = await ctx.fileManager.loadCompanionSchema(
    params.collectionName
  );
  const languagesTable = translationTableOf(
    companion,
    !!companion &&
      (await isCompanionReady(ctx.adapter, companion.companionTableName))
  );
  const draftLocale = workingDraftLocale({
    documentLocalized:
      (collection as { localized?: boolean }).localized === true,
    requestLocale: params.locale ?? null,
    defaultLocale: ctx.localization?.defaultLocale ?? null,
  });
  return {
    check,
    table: collectionTableName(collection, params.collectionName),
    id: params.entryId,
    languagesTable,
    locale: judgedLanguage(
      givenOf(check),
      languagesTable === null ? undefined : (draftLocale ?? undefined)
    ),
  };
}

/**
 * Judge a rewrite of a pending change under the entry's lock, before it
 * writes: the entry's own row, which every save of the change moves, and
 * the change's language, read as the save of it would be. Throws when out
 * of date, rolling the rewrite back; returns the rows as they stood, for an
 * overwrite's record of whom it replaced.
 */
async function refuseIfPendingChangeMoved(
  ctx: CollectionWriteContext,
  tx: TransactionContext,
  judging: PendingChangeJudging,
  holder: StaleWriteHolder
): Promise<{
  main: DocumentRevisionState | undefined;
  language: PartState | undefined;
}> {
  const locales = judging.locale === undefined ? undefined : [judging.locale];
  const main = await refuseIfMainMoved(
    tx,
    ctx.dialect,
    judging.check,
    {
      table: judging.table,
      id: judging.id,
      languages: languagesJudged(judging.languagesTable, locales),
    },
    holder
  );
  return { main, language: judgedLanguageStates(main, locales)?.[0] };
}
