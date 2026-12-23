/**
 * Where a part of a document stands in its workflow: the one rule every step and assignment reads
 * a part's stage by.
 *
 * - A part with a review state is in its stage, unless the workflow no longer has that stage:
 *   then it reads as the first stage, and waits as stranded (`stranded-stages`). Its placement
 *   (`partPlacement`) names the stage it was stored in, so a reader can say it was removed.
 * - A part with none stands where its content puts it (`implicitStage`): a part with nothing
 *   unpublished has no stage, since published content stays live and has no review to open; a
 *   part that is not live starts at the first stage; a live part's working draft starts at the
 *   stage the definition names for after a publish. So attaching a workflow to a collection with
 *   documents starts each unpublished part at the first stage, lazily, and a draft begun after a
 *   discard starts where one begun after a publish would.
 *
 * Whether a part is live is the versions domain's answer (`readPartIsLive`), read on the pool
 * before a step's transaction opens; whether it holds unpublished changes is the working-draft
 * shape (`findPendingChangeLocales`), read on the transaction. A publish or a discard between the
 * two moves the document's version, which a step's compare-and-set refuses as stale.
 *
 * @module domains/workflows/implicit-stage
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../../di/container";
import type { CollectionRegistryService } from "../collections/services/collection-registry-service";
import { appLocalization } from "../i18n/configured-locales";
import type { SingleRegistryService } from "../singles/services/single-registry-service";
import { draftSlotParts } from "../versions/part-drafts";
import { readPartIsLive } from "../versions/part-liveness";
import { VersionsRepository } from "../versions/versions-repository";

import type { ReviewDocument, ReviewState } from "./review-state-repository";
import type { Workflow } from "./types";

/** What a part's content says of it: whether it is live, and whether a draft is pending. */
interface PartContent {
  live: boolean;
  pending: boolean;
}

/** Where a part with no review state stands: see the module. Null for no stage at all. */
function implicitStage(
  workflow: Workflow,
  content: PartContent
): string | null {
  if (!content.live) return workflow.firstStage;
  return content.pending ? workflow.afterPublish : null;
}

/**
 * Where a part stands, with the stage its review state holds where the workflow no longer has it.
 */
export interface PartPlacement {
  /** The stage it is in: see {@link partStage}. */
  stage: string | null;
  /**
   * The stage name its review state holds, where the workflow no longer has that stage (the part
   * then reads as the first stage); null for a part in a stage the workflow has, or with no state.
   */
  removedStage: string | null;
}

/**
 * Where a part stands: its review state's stage, read as the first stage when the workflow no
 * longer has it (and that stage named as removed), and otherwise where its content puts it.
 */
export function partPlacement(
  workflow: Workflow,
  state: Pick<ReviewState, "stage"> | null,
  content: PartContent
): PartPlacement {
  if (state === null) {
    return { stage: implicitStage(workflow, content), removedStage: null };
  }
  const known = workflow.stages.some(stage => stage.name === state.stage);
  return known
    ? { stage: state.stage, removedStage: null }
    : { stage: workflow.firstStage, removedStage: state.stage };
}

/**
 * The stage a part is in: its review state's, read as the first stage when the workflow no longer
 * has it, and otherwise where its content puts it. Null for a part with nothing to review. The
 * stage alone of {@link partPlacement}, so both answer from one rule.
 */
export function partStage(
  workflow: Workflow,
  state: Pick<ReviewState, "stage"> | null,
  content: PartContent
): string | null {
  return partPlacement(workflow, state, content).stage;
}

/**
 * The registry record a document's liveness is read from, or null when its collection or Single is
 * gone. Asked of the scope alone, so a check over many documents of one scope asks it once.
 */
export async function entityOf(
  document: Pick<ReviewDocument, "scopeKind" | "scopeSlug">
) {
  return document.scopeKind === "single"
    ? container
        .get<SingleRegistryService>("singleRegistryService")
        .getSingleBySlug(document.scopeSlug)
    : container
        .get<CollectionRegistryService>("collectionRegistryService")
        .getCollectionBySlug(document.scopeSlug);
}

/**
 * Whether each of `parts` of a document is live, read on the pool before a transaction opens. A
 * document whose collection or Single is gone is live nowhere.
 */
export async function livePartsOf(
  adapter: DrizzleAdapter,
  document: ReviewDocument,
  parts: readonly (string | null)[]
): Promise<ReadonlyMap<string | null, boolean>> {
  const entity = await entityOf(document);
  const live = new Map<string | null, boolean>();
  for (const part of parts) {
    live.set(
      part,
      entity !== null &&
        (await readPartIsLive({
          adapter,
          scopeKind: document.scopeKind,
          entity,
          entryId: document.entryId,
          part,
          defaultLocale: appLocalization()?.defaultLocale ?? null,
        }))
    );
  }
  return live;
}

/**
 * Which parts of a document hold changes not yet published, read on `tx`: a language with its own
 * working draft, and the shared part where a working draft's slot holds it (`draftSlotParts`): the
 * shared draft kept apart, or, where drafts are not kept by part, any language's draft, which
 * holds the whole document. `localized` is whether the document keeps translations, as its table
 * says (`documentTableOn`): one that keeps none has its shared part alone, whatever slot its
 * drafts are kept under.
 */
export async function pendingPartsOn(
  tx: TransactionContext,
  document: ReviewDocument,
  localized: boolean
): Promise<(part: string | null) => boolean> {
  const byEntry = await new VersionsRepository(tx).findPendingChangeLocales(
    document.scopeKind,
    document.scopeSlug,
    [document.entryId]
  );
  return pendingPartsOf(
    byEntry.get(document.entryId) ?? new Set<string | null>(),
    localized
  );
}

/**
 * Which parts hold changes not yet published, from the slots of a document's working drafts:
 * a language whose own draft is pending, and the shared part where a draft's slot holds it
 * (`draftSlotParts`). The one reading of a pending set, so the publish gate and a release's
 * check of the same drafts never disagree about the shared part.
 *
 * A document that keeps no translations (`localized` false) has one part, its shared one, and
 * any draft it holds is that part's. Under per-language storage such a document's draft is still
 * kept under a language's slot, which `draftSlotParts` reads as that language alone: read that
 * way, its pending change would belong to no part it has, and a publish would find nothing to
 * hold.
 */
export function pendingPartsOf(
  slots: ReadonlySet<string | null>,
  localized: boolean
): (part: string | null) => boolean {
  const sharedPending = localized
    ? [...slots].some(slot => draftSlotParts(slot).shared)
    : slots.size > 0;
  return part => (part === null ? sharedPending : slots.has(part));
}
