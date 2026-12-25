/**
 * What a deploy does to review state recorded under an earlier configuration, as it loads: before
 * approvals given under an earlier definition are judged (`approval-follows-content`).
 *
 * - Detached. Review states of a collection or Single no workflow is attached to any more are
 *   removed, all in one transaction or none, with one `workflow-detached` event per document and
 *   the versions workflows pinned for it released, so attaching a workflow again starts afresh
 *   and never revives an approval.
 * - Switched. So are the states of a collection or Single now attached to a workflow of another
 *   slug than the one they were written under, whatever the two definitions hash to.
 * - Unstamped. A state written before the slug was recorded reads as the current workflow's, and
 *   is stamped with its slug, approval kept, so a later switch finds and removes it.
 * - Renamed. A part in the name a stage was `renamedFrom` moves to the stage's name, keeping its
 *   approval, recorded. A rename moves no part from one stage to another, so a state written
 *   under the definition the workflow was renamed from (`definitionHashBeforeRenames`) is pointed
 *   at the current hash and keeps its approval through the judgement that follows.
 * - Removed, with somewhere named. A part in a stage `removedStages` lists moves where it says,
 *   its approval withdrawn as a change of definition withdraws one, recorded.
 * - Removed, with nowhere named. The part is left as it is: it reads as the first stage and is
 *   listed as stranded (`stranded-stages`).
 *
 * Each workflow's moves are one transaction. A boot that finds nothing to move writes nothing,
 * and nothing is read on a database the review states table is not on yet.
 *
 * @module domains/workflows/definition-sweep
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SupportedDialect,
  TransactionContext,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import { REVIEW_STATES_TABLE } from "../../schemas/review-states";
import { recordContentEvent } from "../content-events/record";
import type { WriteEventDeps } from "../content-events/write-event";
import { entityRemovedFromCode } from "../dynamic-collections/services/removed-from-code-writes";
import { liveColumnNames } from "../schema/pipeline/diff/introspect-live";
import { lockDocument } from "../versions/history-locks";

import { withdrawDocumentApprovalsUnderEarlierDefinitions } from "./approval-follows-content";
import { entersReview } from "./define-workflow";
import { definitionHashBeforeRenames } from "./hash";
import {
  currentWorkflowJudgement,
  type RegisteredWorkflow,
  type WorkflowJudgement,
  workflowFollowHeldBack,
} from "./registry";
import {
  ensureReviewStateEventKinds,
  eventParts,
  REVIEW_STATE_EVENT_KINDS,
} from "./review-state-events";
import {
  adoptUnstampedReviewStates,
  deleteReviewStateAsRead,
  documentHasReviewState,
  readEntityReviewStates,
  readReviewStatesOutside,
  restampReviewStates,
  updateReviewState,
  type FollowTransaction,
  type ReviewDocument,
  type ReviewState,
} from "./review-state-repository";
import { recordStageChanged, type StageChangeCause } from "./stage-changed";
import { pinEnteredReview } from "./stranded-stages";
import { unjudgedBuilderWorkflow } from "./unjudged-builder-workflow";
import { workflowPins } from "./workflow-pins";

/** The key documents are grouped and ordered by, so every caller takes their locks in one order. */
function documentKey(document: ReviewDocument): string {
  return JSON.stringify([
    document.scopeKind,
    document.scopeSlug,
    document.entryId,
  ]);
}

/** A document's states, keyed by document. */
function byDocument(states: readonly ReviewState[]): ReviewState[][] {
  const groups = new Map<string, ReviewState[]>();
  for (const state of states) {
    const key = documentKey(state);
    groups.set(key, [...(groups.get(key) ?? []), state]);
  }
  // Sorted, so every transaction here takes documents' locks in one order.
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => group);
}

const documentOf = (state: ReviewState): ReviewDocument => ({
  scopeKind: state.scopeKind,
  scopeSlug: state.scopeSlug,
  entryId: state.entryId,
});

/** Each collection and Single `registered` is attached to, as a review state's scope. */
function scopesOf(registered: RegisteredWorkflow) {
  return [
    ...registered.collections.map(scopeSlug => ({
      scopeKind: "collection" as const,
      scopeSlug,
    })),
    ...registered.singles.map(scopeSlug => ({
      scopeKind: "single" as const,
      scopeSlug,
    })),
  ];
}

/**
 * Removes on `tx` the review states of one detached document that `found` lists, each as it was
 * read, and records those that went. Where the document has none left, what workflows pinned for it
 * is released. One written or removed since it was listed stays as it is, with nothing recorded. A
 * collection or Single removed from code keeps its pins: freeing one is refused there, and its
 * teardown removes them with it.
 */
async function detachDocument(
  tx: TransactionContext,
  found: readonly ReviewState[]
): Promise<void> {
  const document = documentOf(found[0]);
  // The document's lock first, the order a save takes it in before it writes review state.
  await lockDocument(tx, document);
  const states: ReviewState[] = [];
  for (const state of found) {
    if (await deleteReviewStateAsRead(tx, state)) states.push(state);
  }
  if (states.length === 0) return;
  const removedFromCode = await entityRemovedFromCode(
    document.scopeKind,
    document.scopeSlug,
    { executor: tx.getDrizzle() }
  );
  if (!removedFromCode && !(await documentHasReviewState(tx, document))) {
    await workflowPins.releaseAll(tx, document);
  }
  // Each part's review state goes, so each leaves its stage for none: an outbox event per part.
  for (const state of states) {
    await recordStageChanged(tx, {
      document,
      part: state.part,
      from: state.stage,
      to: null,
      cause: "detach",
      approvalWithdrawn: state.approval !== null,
      definitionHash: state.definitionHash,
      actor: { type: "system" },
    });
  }
  await recordContentEvent(tx, {
    subject: {
      kind: document.scopeKind,
      slug: document.scopeSlug,
      id: document.entryId,
    },
    parts: eventParts(states.map(state => state.part)),
    kind: REVIEW_STATE_EVENT_KINDS.detached.name,
    actor: { kind: "system" },
    payload: { stages: [...new Set(states.map(state => state.stage))].sort() },
  });
}

/**
 * Removes on `tx` every review state no registered workflow covers any more; only those that also
 * meet `conditions` where some are given (one document's, for a restore).
 */
async function detachOutside(
  tx: TransactionContext,
  workflows: readonly RegisteredWorkflow[],
  conditions: readonly WhereCondition[] = []
): Promise<void> {
  const detached = await readReviewStatesOutside(
    tx,
    {
      collections: workflows.flatMap(registered => registered.collections),
      singles: workflows.flatMap(registered => registered.singles),
    },
    conditions
  );
  for (const states of byDocument(detached)) {
    await detachDocument(tx, states);
  }
}

/** Removes, in one transaction, every review state no registered workflow covers any more. */
async function removeDetachedReviewStates(
  inTransaction: FollowTransaction,
  workflows: readonly RegisteredWorkflow[]
): Promise<void> {
  await inTransaction(tx => detachOutside(tx, workflows));
}

/**
 * The switch below, for one collection or Single `registered` is attached to, on `tx`: its
 * documents' states written under another workflow's slug removed, and its unstamped states
 * stamped. Only the states that also meet `narrowed` where it is given (one document's).
 */
async function followSwitched(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  scope: Pick<ReviewDocument, "scopeKind" | "scopeSlug">,
  narrowed: readonly WhereCondition[] = []
): Promise<void> {
  const switched = await readEntityReviewStates(tx, scope, [
    { column: "workflow", op: "IS NOT NULL" },
    { column: "workflow", op: "!=", value: registered.workflow.slug },
    ...narrowed,
  ]);
  for (const states of byDocument(switched)) {
    await detachDocument(tx, states);
  }
  await adoptUnstampedReviewStates(
    tx,
    scope,
    registered.workflow.slug,
    narrowed
  );
}

/**
 * Removes, as a detachment removes it, the review state of each part written under a workflow of
 * another slug than the one its collection or Single is attached to now (`ReviewState.workflow`):
 * a change of workflow is a detachment and an attachment, whatever the two definitions hash to,
 * so an approval given under one workflow never stands under another. A state written before the
 * slug was recorded (NULL) reads as the current workflow's, so an upgrade removes nothing; it is
 * stamped with that workflow's slug here, its approval kept, since otherwise a later change to a
 * workflow of another slug and the same definition hash would find nothing to remove, and the
 * approval would stand under a workflow that never gave it.
 */
async function removeSwitchedReviewStates(
  inTransaction: FollowTransaction,
  workflows: readonly RegisteredWorkflow[]
): Promise<void> {
  await inTransaction(async tx => {
    for (const registered of workflows) {
      for (const scope of scopesOf(registered)) {
        await followSwitched(tx, registered, scope);
      }
    }
  });
}

/** One kind of move a deploy makes: from the names it lists, to where each goes. */
interface DeployMove {
  targets: ReadonlyMap<string, string>;
  /** Whether the move withdraws the approval a part holds. */
  withdraws: boolean;
  /** What the move is, as its outbox event names it. */
  cause: Extract<StageChangeCause, "rename" | "redirect">;
  kind: (typeof REVIEW_STATE_EVENT_KINDS)["stageRenamed" | "stageRemoved"];
}

/** The renames and the mapped removals `registered`'s definition names. */
function deployMovesOf(registered: RegisteredWorkflow): DeployMove[] {
  const { workflow } = registered;
  return [
    {
      targets: new Map(
        workflow.stages.flatMap(stage =>
          stage.renamedFrom === undefined
            ? []
            : [[stage.renamedFrom, stage.name] as const]
        )
      ),
      withdraws: false,
      cause: "rename",
      kind: REVIEW_STATE_EVENT_KINDS.stageRenamed,
    },
    {
      targets: new Map(Object.entries(workflow.removedStages)),
      withdraws: true,
      cause: "redirect",
      kind: REVIEW_STATE_EVENT_KINDS.stageRemoved,
    },
  ];
}

/**
 * The hash a moved state carries: the current one for a removal, which is the new definition's
 * act; for a rename, the current one only where the state was written under the definition it
 * was renamed from, so a state under any other earlier one is still judged as such.
 */
function hashAfterMove(
  registered: RegisteredWorkflow,
  move: DeployMove,
  state: ReviewState,
  beforeRenames: string
): string {
  if (move.withdraws || state.definitionHash === beforeRenames) {
    return registered.definitionHash;
  }
  return state.definitionHash;
}

/**
 * Moves one part as `move` says, on `tx`, with its outbox event. Answers whether it held an
 * approval it lost, or null where it was written since it was read, or is gone: nothing is moved or
 * recorded then.
 */
async function movePart(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  move: DeployMove,
  state: ReviewState,
  beforeRenames: string
): Promise<boolean | null> {
  const to = move.targets.get(state.stage) ?? state.stage;
  const { workflow } = registered;
  const written = await updateReviewState(
    tx,
    state,
    state.revision,
    {
      stage: to,
      definitionHash: hashAfterMove(registered, move, state, beforeRenames),
      ...(move.withdraws ? { approval: null, enteredAt: new Date() } : {}),
    },
    workflow.slug,
    state.stage
  );
  if (!written) return null;
  // A removed stage read as the first stage, so its part enters review as though from there.
  if (move.withdraws && entersReview(workflow, workflow.firstStage, to)) {
    await pinEnteredReview(tx, documentOf(state), state.part);
  }
  const withdrawn = move.withdraws && state.approval !== null;
  await recordStageChanged(tx, {
    document: documentOf(state),
    part: state.part,
    from: state.stage,
    to,
    cause: move.cause,
    approvalWithdrawn: withdrawn,
    definitionHash: registered.definitionHash,
    actor: { type: "system" },
  });
  return withdrawn;
}

/** Moves one document's parts as `move` says, on `tx`, and records one event per stage any left. */
async function moveDocument(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  move: DeployMove,
  states: readonly ReviewState[],
  beforeRenames: string
): Promise<void> {
  const document = documentOf(states[0]);
  await lockDocument(tx, document);
  for (const from of [...new Set(states.map(state => state.stage))].sort()) {
    const group: ReviewState[] = [];
    let withdrawn = false;
    for (const state of states.filter(each => each.stage === from)) {
      const moved = await movePart(tx, registered, move, state, beforeRenames);
      if (moved === null) continue;
      group.push(state);
      withdrawn ||= moved;
    }
    if (group.length === 0) continue;
    await recordContentEvent(tx, {
      subject: {
        kind: document.scopeKind,
        slug: document.scopeSlug,
        id: document.entryId,
      },
      parts: eventParts(group.map(state => state.part)),
      kind: move.kind.name,
      actor: { kind: "system" },
      fromState: from,
      toState: move.targets.get(from) ?? from,
      ...(move.withdraws ? { payload: { approvalWithdrawn: withdrawn } } : {}),
      definitionHash: registered.definitionHash,
    });
  }
}

/**
 * What the sweep reads of `registered` beyond its definition hash, which leaves stage renames out:
 * the moves its stages name (`renamedFrom`, and a removed stage's destination) and the hash those
 * renames restamp from. Two registrations alike in this, their hash and their attachments give
 * the sweep nothing new to do.
 */
export function followedMovesOf(registered: RegisteredWorkflow): string {
  return JSON.stringify({
    beforeRenames: definitionHashBeforeRenames(registered.workflow),
    moves: deployMovesOf(registered).map(move => [...move.targets]),
  });
}

/**
 * Every move `registered`'s definition names, and the restamp a rename allows, for one collection
 * or Single it is attached to, on `tx`. Only the states that also meet `narrowed` where it is
 * given (one document's).
 */
async function followScope(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  scope: Pick<ReviewDocument, "scopeKind" | "scopeSlug">,
  beforeRenames: string,
  narrowed: readonly WhereCondition[] = []
): Promise<void> {
  for (const move of deployMovesOf(registered)) {
    if (move.targets.size === 0) continue;
    const states = await readEntityReviewStates(tx, scope, [
      { column: "stage", op: "IN", value: [...move.targets.keys()] },
      ...narrowed,
    ]);
    for (const group of byDocument(states)) {
      await moveDocument(tx, registered, move, group, beforeRenames);
    }
  }
  // A rename alone is no change of definition: the states written under the definition before
  // it are this one's, approvals and all.
  if (beforeRenames !== registered.definitionHash) {
    await restampReviewStates(
      tx,
      scope,
      beforeRenames,
      registered.definitionHash,
      registered.workflow.slug,
      narrowed
    );
  }
}

/** Every move `registered`'s definition names, and the restamp a rename allows, on `tx`. */
async function followWorkflow(
  tx: TransactionContext,
  registered: RegisteredWorkflow
): Promise<void> {
  const beforeRenames = definitionHashBeforeRenames(registered.workflow);
  for (const scope of scopesOf(registered)) {
    await followScope(tx, registered, scope, beforeRenames);
  }
}

/**
 * Whether the review states table is there as this release reads it, read through `db` (the
 * adapter's handle, or a transaction's).
 */
async function reviewStatesFollowable(
  db: unknown,
  dialect: SupportedDialect
): Promise<boolean> {
  const live = await liveColumnNames(db, dialect, [REVIEW_STATES_TABLE]);
  // Nothing on a database the table is not on yet, nor on one `nextly migrate` has not brought up
  // to this release (no `workflow` column): every read of the table names that column, and the
  // start already warns of a database behind the code. The next start after the migration follows.
  return live.get(REVIEW_STATES_TABLE)?.has("workflow") === true;
}

/**
 * Brings the review state recorded under an earlier configuration into line with the workflows
 * this boot registered, as the module describes: detached states removed, renamed and mapped
 * stages followed. Run at boot, after the migrations and before approvals given under an earlier
 * definition are judged. Each transaction is made by `inTransaction`.
 */
export async function followWorkflowDefinitions(
  adapter: DrizzleAdapter,
  workflows: Iterable<RegisteredWorkflow>,
  inTransaction: FollowTransaction
): Promise<void> {
  const followable = await reviewStatesFollowable(
    adapter.getDrizzle(),
    adapter.getCapabilities().dialect
  );
  if (!followable) return;
  ensureReviewStateEventKinds();
  const registered = [...workflows];
  await removeDetachedReviewStates(inTransaction, registered);
  await removeSwitchedReviewStates(inTransaction, registered);
  for (const each of registered) {
    await inTransaction(tx => followWorkflow(tx, each));
  }
}

/**
 * Brings the review states of `documents`, just written back on `tx`, into line with the workflow
 * each one's collection or Single is attached to now, as a start's `followWorkflowDefinitions`
 * and `withdrawApprovalsUnderEarlierDefinitions` would have had the rows been in the table: the
 * same steps, in the same order, narrowed to each document. Detached or switched states are
 * removed (pins released, recorded), renamed and mapped stages are followed, an unstamped state is
 * stamped, the hash is restamped across a rename, and an approval given under an earlier
 * definition is withdrawn unless the workflow keeps approvals. Recorded as the system's act.
 *
 * Everything runs on `tx`, so nothing stale is visible between the write and the follow, and other
 * documents' states are left for the next start. Documents are taken in `byDocument`'s order, so
 * their locks are taken in one order. Nothing is read on a database the review states table is not
 * on yet as this release reads it.
 *
 * The workflows are those of `judgement`, the one in force, and nothing is followed where it could
 * not read a Builder registry, as a start then holds its own follow back: the states stay as kept,
 * for the next start or `nextly migrate` to follow. So are those of a Builder collection or Single
 * the judgement has not judged as its registry row stands (`unjudgedBuilderWorkflow`).
 */
export async function followWorkflowsForDocuments(
  tx: TransactionContext,
  adapter: WriteEventDeps["adapter"],
  documents: readonly ReviewDocument[],
  // With what a Builder entity may name, which the question asked of an entity the judgement
  // records as fallen back reads (`unjudgedBuilderWorkflow`).
  judgement: Pick<
    WorkflowJudgement,
    | "registered"
    | "builderRowsUnread"
    | "fallbacks"
    | "candidates"
    | "fieldsReadings"
  > = currentWorkflowJudgement()
): Promise<void> {
  if (documents.length === 0) return;
  // Held back as a start's sweep is, by the same question: the entities an unread Builder
  // registry holds are unknown, so following would remove their review states.
  if (workflowFollowHeldBack(judgement)) return;
  const followable = await reviewStatesFollowable(
    tx.getDrizzle(),
    adapter.getCapabilities().dialect
  );
  if (!followable) return;
  ensureReviewStateEventKinds();
  const ordered = [...documents].sort((a, b) =>
    documentKey(a).localeCompare(documentKey(b))
  );
  for (const document of ordered) {
    await followDocument(tx, adapter, judgement, document);
  }
}

/**
 * The sweep's steps for one document, on `tx`, under `judgement`: see
 * {@link followWorkflowsForDocuments}. Nothing where the judgement attaches no workflow to its
 * collection or Single and has not judged it as its registry row stands.
 */
async function followDocument(
  tx: TransactionContext,
  adapter: WriteEventDeps["adapter"],
  judgement: Pick<
    WorkflowJudgement,
    "registered" | "fallbacks" | "candidates" | "fieldsReadings"
  >,
  document: ReviewDocument
): Promise<void> {
  const registered = [...judgement.registered.values()];
  const scope = {
    scopeKind: document.scopeKind,
    scopeSlug: document.scopeSlug,
  };
  // The workflow its collection or Single is attached to now, as the sweep finds it.
  const attached = registered.filter(each =>
    scopesOf(each).some(
      candidate =>
        candidate.scopeKind === scope.scopeKind &&
        candidate.scopeSlug === scope.scopeSlug
    )
  );
  // Held back where the judgement has not judged the entity as its registry row stands
  // (`unjudgedBuilderWorkflow`, the question the publish gate asks too): its attaching nothing is
  // then no answer, and following would remove the entity's review states as a detached
  // workflow's. Asked on `tx`, so the entity's row is read as the restore wrote it.
  if (
    attached.length === 0 &&
    (await unjudgedBuilderWorkflow(
      judgement,
      { kind: document.scopeKind, slug: document.scopeSlug },
      tx.getDrizzle()
    )) !== null
  ) {
    return;
  }
  const entry: WhereCondition[] = [
    { column: "entryId", op: "=", value: document.entryId },
  ];
  await detachOutside(tx, registered, [
    { column: "scopeKind", op: "=", value: document.scopeKind },
    { column: "scopeSlug", op: "=", value: document.scopeSlug },
    ...entry,
  ]);
  for (const each of attached) {
    await followSwitched(tx, each, scope, entry);
    await followScope(
      tx,
      each,
      scope,
      definitionHashBeforeRenames(each.workflow),
      entry
    );
    await withdrawDocumentApprovalsUnderEarlierDefinitions(
      tx,
      adapter,
      each,
      document
    );
  }
}
