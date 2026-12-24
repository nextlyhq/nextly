/**
 * The collection mutation service as its area modules reach it. Each member is typed as the
 * service's own, so an area module calls exactly what the service's method would have called.
 * The service builds it (`writeContext`): values read live stay live, and each method not moved
 * yet is the service's own, bound to it.
 *
 * @module domains/collections/services/collection-mutation/write-context
 */
import type { CollectionMutationService } from "../collection-mutation-service";

/** What the area modules read of the service, each typed as the service's own member. */
export interface CollectionWriteContext {
  readonly adapter: CollectionMutationService["adapter"];
  readonly afterCommit: CollectionMutationService["afterCommit"];
  readonly asItsEditorsSeeIt: CollectionMutationService["asItsEditorsSeeIt"];
  readonly buildFullSnapshotRelations: CollectionMutationService["buildFullSnapshotRelations"];
  readonly captureTxVersion: CollectionMutationService["captureTxVersion"];
  readonly collectionService: CollectionMutationService["collectionService"];
  readonly companionLacksStatus: CollectionMutationService["companionLacksStatus"];
  readonly componentSnapshotLocale: CollectionMutationService["componentSnapshotLocale"];
  readonly db: CollectionMutationService["db"];
  readonly deserializeJsonFieldsForSnapshot: CollectionMutationService["deserializeJsonFieldsForSnapshot"];
  readonly dialect: CollectionMutationService["dialect"];
  readonly entryIssues: CollectionMutationService["entryIssues"];
  readonly entryTransaction: CollectionMutationService["entryTransaction"];
  readonly fieldGroupAccess: CollectionMutationService["fieldGroupAccess"];
  readonly fieldGroupDataService: CollectionMutationService["fieldGroupDataService"];
  readonly fileManager: CollectionMutationService["fileManager"];
  readonly forListeners: CollectionMutationService["forListeners"];
  readonly inWriteTries: CollectionMutationService["inWriteTries"];
  readonly judgeSharedRewriteUnderLock: CollectionMutationService["judgeSharedRewriteUnderLock"];
  readonly keepsContentPerLanguageOf: CollectionMutationService["keepsContentPerLanguageOf"];
  readonly liveSharedDocument: CollectionMutationService["liveSharedDocument"];
  readonly localization: CollectionMutationService["localization"];
  readonly localizedRequiredContext: CollectionMutationService["localizedRequiredContext"];
  readonly passwordReach: CollectionMutationService["passwordReach"];
  readonly readCollectionWriteMeta: CollectionMutationService["readCollectionWriteMeta"];
  readonly readCompanionLocalizedValues: CollectionMutationService["readCompanionLocalizedValues"];
  readonly recheckReleasesHolding: CollectionMutationService["recheckReleasesHolding"];
  readonly recordEntryMediaUsage: CollectionMutationService["recordEntryMediaUsage"];
  readonly recordHistoryEvent: CollectionMutationService["recordHistoryEvent"];
  readonly redactSnapshotRow: CollectionMutationService["redactSnapshotRow"];
  readonly refusalMovedOutOfWriteFilters: CollectionMutationService["refusalMovedOutOfWriteFilters"];
  readonly refusalOfStoredUpdate: CollectionMutationService["refusalOfStoredUpdate"];
  readonly refuseRewriteUnderLock: CollectionMutationService["refuseRewriteUnderLock"];
  readonly resolvedGrants: CollectionMutationService["resolvedGrants"];
  readonly rewriteContainerOf: CollectionMutationService["rewriteContainerOf"];
  readonly shapeWriteParts: CollectionMutationService["shapeWriteParts"];
  readonly splitLocalizedWriteData: CollectionMutationService["splitLocalizedWriteData"];
  readonly staleVersionAnswer: CollectionMutationService["staleVersionAnswer"];
  readonly versionCapture: CollectionMutationService["versionCapture"];
  readonly warmLocalizedReadiness: CollectionMutationService["warmLocalizedReadiness"];
  readonly webhookFieldTree: CollectionMutationService["webhookFieldTree"];
  readonly writeRowAndTranslation: CollectionMutationService["writeRowAndTranslation"];
}

/**
 * A moved method's type as the service's member had it, without the context it now takes first:
 * what `CollectionMutationService["m"]` named before `m` moved to an area module.
 */
export type WithoutContext<F> = F extends (
  ctx: CollectionWriteContext,
  ...args: infer A
) => infer R
  ? (...args: A) => R
  : never;
