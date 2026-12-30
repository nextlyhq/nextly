/**
 * The workflow's answer to "may these parts go live now": the publish gate core asks before every
 * publish, whichever door the publish came through.
 *
 * Under a workflow, a part goes live only from a stage that allows publishing with a current
 * approval: one given under the definition attached now, whose digest still matches the content
 * going live (the stage's exempt fields left out). The stage is the part's review state's, or for
 * a part with none, where its content puts it (`partStage`). The decision never reads a status's
 * name. A part already live with nothing pending puts nothing new live, and is let through, unless
 * the move itself writes values to it (`writtenKeys`): those are new content, judged as a pending
 * draft is, and a part let through on its approval is judged again on what the move wrote. An
 * unpublish is never held.
 *
 * "Publish without review" lets a person who holds `publish-without-review-<slug>`, or trusted
 * code, publish without an approval, with a reason that is recorded. An API key and a visitor are
 * refused it, and so is a request with no reason.
 *
 * Where the judgement in force attaches no workflow to a Schema Builder collection or Single whose
 * own registry row names one, and has not judged the entity under the slug it has now
 * (`unjudgedBuilderWorkflow`), the gate fails closed: every part is held back until the workflow
 * takes effect, a publish without review included, since there is no workflow in force to record
 * it against.
 *
 * `judge` is asked on the move's own transaction, after the entry's row is locked: it reads only
 * on that transaction. Its `settle`, once the parts are written, closes each published part's
 * review cycle (its review state removed, the versions workflows pinned for it released, the
 * approval it went live under kept in the history) by a compare-and-set on the revision judged,
 * so a step that lands between the judgement and the write makes the publish fail rather than go
 * live past it. The next working draft then reads as the stage named for after publishing.
 *
 * @module domains/workflows/workflow-publish-gate
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { decidePermission } from "../../auth/access/decide";
import { actorForUser } from "../../auth/access/resolve-actor";
import { webhookActorOf, type RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";
import type { ValidationPublicData } from "../../errors/public-data";
import type {
  LiveChange,
  PublishCaller,
  PublishGate,
  PublishGateQuestion,
  PublishGateRefusal,
  PublishGateRefusalCode,
  PublishGateVerdict,
  PublishPart,
} from "../collections/services/publish-gate";
import { recordWriteEvent } from "../content-events/write-event";
import type { VersionsDbApi } from "../versions/db-api";

import { holdsApprovedContent } from "./approved-content";
import { partStage, pendingPartsOn } from "./implicit-stage";
import {
  documentTableOn,
  shownContentOn,
  type DocumentTable,
  type HistoryRead,
} from "./part-versions";
import { PUBLISH_WITHOUT_REVIEW } from "./permissions";
import {
  currentWorkflowJudgement,
  type RegisteredWorkflow,
  workflowAttachedTo,
} from "./registry";
import {
  ensureReviewStateEventKinds,
  eventParts,
  REVIEW_STATE_EVENT_KINDS,
} from "./review-state-events";
import {
  deletePartReviewStateAt,
  readDocumentReviewStates,
  readReviewState,
  type ReviewDocument,
  type ReviewState,
} from "./review-state-repository";
import { recordStageChanged } from "./stage-changed";
import { allowsPublish, staleRefusal } from "./steps";
import { unjudgedBuilderWorkflow } from "./unjudged-builder-workflow";
import { releasePartPins } from "./workflow-pins";

/**
 * The review part a publish part is judged as: a language, or null for the shared part. A document
 * that keeps no translations has one review part, its shared one, whichever languages core names:
 * its languages are not parts of their own, as a step reads them.
 */
const partKey = (part: PublishPart, localized: boolean): string | null =>
  part.kind === "shared" || !localized ? null : part.locale;

/**
 * The review parts the move writes values to (`question.writtenKeys`): the language it writes in,
 * for a value its document keeps per language, and the shared part for any other. A document that
 * keeps no translations has its shared part alone. Judged by key, as a write's own gate judges an
 * edit, so a value sent at its stored value counts too: what it holds afterwards is new content
 * all the same, and only an approval says it may go live.
 */
function writtenParts(
  question: PublishGateQuestion,
  table: Pick<DocumentTable, "localized" | "translated">
): ReadonlySet<string | null> {
  const keys = question.writtenKeys ?? [];
  const written = new Set<string | null>();
  if (keys.length === 0) return written;
  if (!table.localized) return written.add(null);
  const translated = new Set(table.translated ?? []);
  // A key the document does not keep per language, a field inside a group with no name among
  // them, is judged as shared: the stricter answer for a value whose part is unknown.
  if (keys.some(key => !translated.has(key))) written.add(null);
  if (keys.some(key => translated.has(key))) {
    for (const part of question.parts) {
      if (part.kind === "language") written.add(part.locale);
    }
  }
  return written;
}

/**
 * Each review part the question moves, once, with the first publish part that names it: the one a
 * refusal of it is reported against, and whether the move writes values to it (`writtenParts`).
 * A part the move writes values to is judged too where the question does not name it already: a
 * save that publishes one language while writing a shared value puts that value live for every
 * language, so the shared part must allow it.
 */
function reviewParts(
  question: PublishGateQuestion,
  table: Pick<DocumentTable, "localized" | "translated">
): { key: string | null; part: PublishPart; written: boolean }[] {
  const written = writtenParts(question, table);
  const seen = new Map<string | null, PublishPart>();
  for (const part of question.parts) {
    const key = partKey(part, table.localized);
    // The shared part is reported as itself where the question names it, rather than as the
    // first language a document with no translations was asked about.
    if (!seen.has(key) || part.kind === "shared") seen.set(key, part);
  }
  if (written.has(null) && !seen.has(null)) seen.set(null, { kind: "shared" });
  return [...seen].map(([key, part]) => ({
    key,
    part,
    written: written.has(key),
  }));
}

/** Each review part the question moves (`reviewParts`), with its review state, or none. */
function judgedParts(
  question: PublishGateQuestion,
  table: Pick<DocumentTable, "localized" | "translated">,
  states: readonly ReviewState[]
): {
  key: string | null;
  part: PublishPart;
  written: boolean;
  state: ReviewState | null;
}[] {
  return reviewParts(question, table).map(entry => ({
    ...entry,
    state: states.find(candidate => candidate.part === entry.key) ?? null,
  }));
}

/** A part named for a person. */
function partName(part: string | null): string {
  return part === null ? "The shared fields" : `The "${part}" language`;
}

/**
 * A part named for a person with `verb` agreeing with it: a language is one ("is", "has"), the
 * shared fields are many ("are", "have").
 */
function partWith(part: string | null, verb: "is" | "has"): string {
  if (part !== null) return `${partName(part)} ${verb}`;
  return `${partName(part)} ${verb === "is" ? "are" : "have"}`;
}

/**
 * What a part that is not what was approved is refused with, whenever the gate finds it so, and
 * what to do about it: a save sends it back to review by itself.
 */
function changedSinceApproval(part: string | null, localized: boolean): string {
  const name = part === null && !localized ? "This document" : partName(part);
  return `${name} changed since it was approved. Save the change, have it approved again, then publish.`;
}

/** Whether a part was live before the move, as core read it. */
function wasLive(question: PublishGateQuestion, part: string | null): boolean {
  return part === null
    ? question.live.shared
    : question.live.languages.includes(part);
}

/** The stage named for a person: its label, falling back to its name. */
function stageLabel(registered: RegisteredWorkflow, stage: string): string {
  return (
    registered.workflow.stages.find(candidate => candidate.name === stage)
      ?.label ?? stage
  );
}

/** Who the move counts as, for the record: the actor core passed, else the caller's kind. */
function actorOf(question: PublishGateQuestion): RequestActor {
  if (question.actor) return question.actor;
  const caller: PublishCaller = question.caller;
  switch (caller.kind) {
    case "user":
      return { type: "user", id: caller.userId };
    case "api-key":
      return { type: "apiKey" };
    case "trusted":
    case "visitor":
      return { type: "system" };
  }
}

/** Whether a person holds "Publish without review" on the collection or Single. */
type HoldsWithoutReview = (userId: string) => Promise<boolean>;

/**
 * What a request to publish without review comes to: not asked; let through, with the reason it
 * gave; or refused, with why.
 */
type Bypass =
  | { kind: "not-asked" }
  | { kind: "allowed"; reason: string }
  | { kind: "refused"; message: string };

/**
 * Whether `caller` may publish `slug`'s documents without review: trusted code, or a person
 * holding "Publish without review" on it. Never an API key, which may act for an agent, whatever
 * it holds, nor a visitor. The one judgement a publish without review is let through by, and the
 * one the review-state read reports, so the two never disagree. `holds` asks whether a person
 * holds the permission, on the pool unless a transaction is given.
 */
export async function mayPublishWithoutReview(
  caller: PublishCaller,
  slug: string,
  holds: HoldsWithoutReview = async userId =>
    holdsWithoutReview(await actorForUser(userId), slug)
): Promise<boolean> {
  switch (caller.kind) {
    case "trusted":
      return true;
    case "user":
      return holds(caller.userId);
    case "api-key":
    case "visitor":
      return false;
  }
}

async function bypassOf(
  question: PublishGateQuestion,
  holds: HoldsWithoutReview
): Promise<Bypass> {
  if (question.withoutReview === undefined) return { kind: "not-asked" };
  const reason = question.withoutReview.reason.trim();
  if (reason === "") {
    return {
      kind: "refused",
      message: "Publishing without review needs a reason.",
    };
  }
  const { caller } = question;
  if (await mayPublishWithoutReview(caller, question.scope.slug, holds)) {
    return { kind: "allowed", reason };
  }
  // Why not, by who asked.
  switch (caller.kind) {
    case "trusted":
    case "user":
      return {
        kind: "refused",
        message: `Publishing without review needs the permission "${PUBLISH_WITHOUT_REVIEW}-${question.scope.slug}".`,
      };
    case "api-key":
      // An emergency publish is a person's act, and a key may act for an agent.
      return {
        kind: "refused",
        message: "An API key may not publish without review.",
      };
    case "visitor":
      return {
        kind: "refused",
        message: "Only a signed-in person may publish without review.",
      };
  }
}

/** Every part of the question refused with `message`. */
function refuseEvery(
  question: PublishGateQuestion,
  message: string
): PublishGateRefusal[] {
  return question.parts.map(part => ({
    part,
    code: "WITHOUT_REVIEW_REFUSED" as const,
    message,
  }));
}

/**
 * Why a part may not go live, or null where it may: its stage (the review state's, or where its
 * content puts it) must allow publishing, and it must hold an approval given under the definition
 * attached now, whose content is still what goes live (`approvedNow`; undefined where the content
 * was not compared). `localized` is whether the document is translated, which names its shared part
 * in the reason alone: a caller asking only whether the part is held leaves it out.
 *
 * Exported as the one per-part decision a release asks of each part it would publish
 * (`part-approval`), so a release and a publish hold a part for the same reasons.
 */
export function holdReason(
  registered: RegisteredWorkflow,
  part: string | null,
  state: ReviewState | null,
  content: { live: boolean; pending: boolean },
  approvedNow: boolean | undefined,
  localized = true
): string | null {
  const stage = partStage(registered.workflow, state, content);
  // Live with nothing pending: the publish puts nothing new live.
  if (stage === null) return null;
  if (!allowsPublish(registered.workflow, stage)) {
    return `${partWith(part, "is")} in "${stageLabel(registered, stage)}", which does not allow publishing.`;
  }
  if (
    state?.approval == null ||
    state.definitionHash !== registered.definitionHash
  ) {
    return `${partWith(part, "has")} no current approval.`;
  }
  if (approvedNow === false) {
    return changedSinceApproval(part, localized);
  }
  return null;
}

/**
 * Whether the gate judges a Single's publish. On: a Single takes workflow steps as a collection's
 * document does (`takeWorkflowStep`, judged by the Single's own gate), so its parts can hold an
 * approval, and a Single with a workflow attached publishes only what is approved.
 */
const SINGLES_GOVERNED = true;

/**
 * Whether the gate judges a publish of `scope` at all. Exported so a release holds back only what
 * a publish of the same scope would.
 */
export function governs(scope: PublishGateQuestion["scope"]): boolean {
  return scope.kind === "collection" || SINGLES_GOVERNED;
}

const NOTHING_HELD: PublishGateVerdict = {
  refusals: [],
  settle: () => Promise.resolve(),
};

/** The document a question is about, as review state keys it. */
const documentOf = (question: PublishGateQuestion): ReviewDocument => ({
  scopeKind: question.scope.kind,
  scopeSlug: question.scope.slug,
  entryId: question.entryId,
});

/**
 * The workflow attached to the question's collection or Single, or, where the judgement in force
 * attaches none, the refusals of a publish it has not judged: the one answer the early ask and the
 * verdict under the lock start from. Every part is held back where the entity's own Builder row
 * names a workflow the judgement has not judged under the slug it has now
 * (`unjudgedBuilderWorkflow`): its attaching nothing is no answer, and letting the publish through
 * would put a draft live that the workflow the entity names never approved. The row is read on
 * `executor` when given (the move's transaction).
 */
async function attachedOrUnjudged(
  question: PublishGateQuestion,
  executor?: unknown
): Promise<
  | { registered: RegisteredWorkflow }
  | { registered: null; refusals: PublishGateRefusal[] }
> {
  // One judgement for both answers, so a judgement published between them cannot split them.
  const judgement = currentWorkflowJudgement();
  const { kind, slug } = question.scope;
  const registered = workflowAttachedTo(kind, slug, judgement.registered);
  if (registered !== undefined) return { registered };
  const workflow = await unjudgedBuilderWorkflow(
    judgement,
    { kind, slug },
    executor
  );
  if (workflow === null) return { registered: null, refusals: [] };
  const message = `Publishing is held back until the review workflow "${workflow}" this ${kind === "collection" ? "collection" : "Single"} names takes effect, at the next start or Schema Builder save.`;
  return {
    registered: null,
    refusals: question.parts.map(part => ({
      part,
      code: "NOT_APPROVED" as const,
      message,
    })),
  };
}

/** One part as `judge` read it: its review state, or none. */
interface JudgedPart {
  part: string | null;
  state: ReviewState | null;
  /**
   * Why the part would have been held, where it would: a publish without review goes past it, and
   * records it as published without review. Null where the part may go live as it stands.
   */
  held: string | null;
  /** Whether the move writes values to the part (`writtenParts`). */
  written: boolean;
}

/**
 * The early answer, read on the pool before the move locks anything: the stage and the approval
 * as the review states hold them, and "Publish without review" as the caller holds it now. The
 * content is compared with the approval only under the lock, where it cannot change before the
 * write.
 */
async function earlyRefusals(
  adapter: DrizzleAdapter,
  question: PublishGateQuestion
): Promise<readonly PublishGateRefusal[]> {
  if (question.direction === "unpublish" || !governs(question.scope)) {
    return [];
  }
  const attached = await attachedOrUnjudged(question);
  if (attached.registered === null) return attached.refusals;
  const { registered } = attached;
  const bypass = await bypassOf(question, async userId =>
    holdsWithoutReview(await actorForUser(userId), question.scope.slug)
  );
  if (bypass.kind === "refused") return refuseEvery(question, bypass.message);
  if (bypass.kind === "allowed") return [];
  const document = documentOf(question);
  const table = await documentTableOn(document);
  const states = await readDocumentReviewStates(adapter, document);
  const refusals: PublishGateRefusal[] = [];
  for (const { key, part, written, state } of judgedParts(
    question,
    table,
    states
  )) {
    // Whether a live part holds a pending draft is read under the lock; here a live part with no
    // review state is let through unless the move writes values to it, and `judge` decides it.
    const message = holdReason(
      registered,
      key,
      state,
      { live: wasLive(question, key), pending: written },
      undefined
    );
    if (message !== null) {
      refusals.push({ part, code: "NOT_APPROVED", message });
    }
  }
  return refusals;
}

/** Whether `actor` holds "Publish without review" on `slug`. */
function holdsWithoutReview(
  actor: Awaited<ReturnType<typeof actorForUser>>,
  slug: string
): boolean {
  return decidePermission(actor, PUBLISH_WITHOUT_REVIEW, slug).allowed;
}

/**
 * The verdict on the move's transaction, after the entry's row is locked: every read is on `tx`.
 */
async function judgeOnLock(
  adapter: DrizzleAdapter,
  tx: TransactionContext,
  question: PublishGateQuestion
): Promise<PublishGateVerdict> {
  if (question.direction === "unpublish" || !governs(question.scope)) {
    return NOTHING_HELD;
  }
  const executor = tx.getDrizzle();
  // Asked again on the move's transaction: the early answer read the judgement and the row before
  // the lock, and either may have changed since.
  const attached = await attachedOrUnjudged(question, executor);
  if (attached.registered === null) {
    return attached.refusals.length === 0
      ? NOTHING_HELD
      : { refusals: attached.refusals, settle: () => Promise.resolve() };
  }
  const { registered } = attached;
  const bypass = await bypassOf(question, async userId =>
    holdsWithoutReview(
      await actorForUser(userId, { executor }),
      question.scope.slug
    )
  );
  if (bypass.kind === "refused") {
    return {
      refusals: refuseEvery(question, bypass.message),
      settle: () => Promise.resolve(),
    };
  }
  const document = documentOf(question);
  const table = await documentTableOn(document, executor);
  const states = await readDocumentReviewStates(tx, document);
  const pending = await pendingPartsOn(tx, document, table.localized);
  const judged: JudgedPart[] = [];
  const refusals: PublishGateRefusal[] = [];
  for (const { key, part, written, state } of judgedParts(
    question,
    table,
    states
  )) {
    // Judged under a publish without review too: the parts it goes past are the ones it records,
    // and a part that may go live as it stands is published as any publish would put it.
    const approvedNow =
      state?.approval == null
        ? undefined
        : await stillApprovedOn(tx, registered, document, table, key, state);
    // A part the move writes values to holds something new whatever it held before: a live part
    // with no pending draft is judged as one with a draft, not let through as unchanged.
    const message = holdReason(
      registered,
      key,
      state,
      { live: wasLive(question, key), pending: pending(key) || written },
      approvedNow,
      table.localized
    );
    judged.push({ part: key, state, held: message, written });
    // Let through without review: a part held is gone past, not refused.
    if (message !== null && bypass.kind !== "allowed") {
      refusals.push({ part, code: "NOT_APPROVED", message });
    }
  }
  if (refusals.length > 0) {
    return { refusals, settle: () => Promise.resolve() };
  }
  return {
    refusals: [],
    settle: async () => {
      // Judged on what the move wrote before its parts' review cycles close: a refusal rolls the
      // whole move back, the cycles with it.
      if (bypass.kind !== "allowed") {
        await refuseChangedSinceApproval(
          tx,
          registered,
          document,
          table,
          judged
        );
      }
      await settle(adapter, tx, question, registered, table, judged, bypass);
    },
  };
}

/**
 * Of the parts judged on an approval, those `asked` names that are no longer what was approved.
 * Compared as `judge` compares an approval, on the part's newest recorded version, which after a
 * move's writes is the one the move recorded, so values sent exactly as they were approved still
 * match. Asked on the move's own transaction.
 */
async function partsNotAsApproved(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  document: ReviewDocument,
  table: DocumentTable,
  asked: readonly JudgedPart[]
): Promise<(string | null)[]> {
  const changed: (string | null)[] = [];
  for (const { part, state } of asked) {
    if (state?.approval == null) continue;
    if (
      !(await stillApprovedOn(tx, registered, document, table, part, state))
    ) {
      changed.push(part);
    }
  }
  return changed;
}

/** The refusal of a move over `parts`, each no longer what was approved. */
function changedRefusal(
  parts: readonly (string | null)[],
  localized: boolean
): NextlyError {
  return refusalError(
    parts.map(part => ({
      part,
      code: "NOT_APPROVED",
      message: changedSinceApproval(part, localized),
    }))
  );
}

/**
 * Refuses a move that wrote values to a part let through on its approval, where what the part
 * shows now is no longer what was approved (`partsNotAsApproved`). The approval named the content
 * stored before the move, and the values sent beside the status were never shown to a reviewer.
 * Never asked of a publish let through without review, which goes past every hold.
 */
async function refuseChangedSinceApproval(
  tx: TransactionContext,
  registered: RegisteredWorkflow,
  document: ReviewDocument,
  table: DocumentTable,
  judged: readonly JudgedPart[]
): Promise<void> {
  const changed = await partsNotAsApproved(
    tx,
    registered,
    document,
    table,
    judged.filter(({ written }) => written)
  );
  if (changed.length > 0) throw changedRefusal(changed, table.localized);
}

/**
 * Refuses a change written straight to a live copy outside any publish (a field rewrite) under a
 * workflow: no approval covers content changed in place, so only a publish without review, with a
 * reason, lets it, judged as a publish's is (`bypassOf`), and recorded as one. Nothing where no
 * workflow governs the document; refused, as a publish is (`attachedOrUnjudged`), where the
 * judgement attaches none but the entity's own Builder row names one it has not judged. Reads only
 * on `tx`, under the change's row lock.
 */
async function refuseLiveChangeOnLock(
  adapter: DrizzleAdapter,
  tx: TransactionContext,
  change: LiveChange
): Promise<void> {
  if (!governs(change.scope)) return;
  const executor = tx.getDrizzle();
  const question: PublishGateQuestion = {
    scope: change.scope,
    entryId: change.entryId,
    direction: "publish",
    parts: [change.part],
    live: { languages: [], shared: false },
    caller: change.caller,
    ...(change.withoutReview === undefined
      ? {}
      : { withoutReview: change.withoutReview }),
  };
  const attached = await attachedOrUnjudged(question, executor);
  if (attached.registered === null && attached.refusals.length === 0) return;
  const { localized } = await documentTableOn(documentOf(question), executor);
  const part = partKey(change.part, localized);
  // A workflow not judged under the entity's slug: held back as a publish is, without review too.
  if (attached.registered === null) {
    throw refusalError(
      attached.refusals.map(({ code, message }) => ({ part, code, message }))
    );
  }
  const { registered } = attached;
  const bypass = await bypassOf(question, async userId =>
    holdsWithoutReview(
      await actorForUser(userId, { executor }),
      change.scope.slug
    )
  );
  if (bypass.kind === "allowed") {
    // Gone past review, as a publish without review is: recorded with its reason.
    ensureReviewStateEventKinds();
    await recordWriteEvent(
      tx,
      { adapter },
      {
        subject: {
          kind: change.scope.kind,
          slug: change.scope.slug,
          id: change.entryId,
        },
        kind: REVIEW_STATE_EVENT_KINDS.publishedWithoutReview,
        actor: actorOf(question),
        note: bypass.reason,
        parts: eventParts([part]),
        definitionHash: registered.definitionHash,
      }
    );
    return;
  }
  throw refusalError([
    bypass.kind === "refused"
      ? { part, code: "WITHOUT_REVIEW_REFUSED", message: bypass.message }
      : {
          part,
          code: "NOT_APPROVED",
          message: `${partWith(part, "is")} under a workflow: changing the live copy in place needs a publish without review, with a reason.`,
        },
  ]);
}

/**
 * Whether the content a part puts live is still what its approval approved: the part's newest
 * recorded version, as a reviewer is shown it, without the stage's exempt fields
 * (`holdsApprovedContent`). A save that changes approved content withdraws the approval itself, an
 * entry's and a Single's alike, so what this finds is content that changed without one: written by
 * the move being judged, or past the saves.
 * Read on the move's transaction under its lock, or (`read: "pool"`) by a release's check, which
 * writes nothing and is judged again by the publish it leads to.
 */
export async function stillApprovedOn(
  tx: VersionsDbApi,
  registered: RegisteredWorkflow,
  document: ReviewDocument,
  table: Awaited<ReturnType<typeof documentTableOn>>,
  part: string | null,
  state: ReviewState,
  read: HistoryRead = "locked"
): Promise<boolean> {
  if (state.approval === null) return false;
  const shown = await shownContentOn(tx, document, table, part, read);
  if (!shown) return false;
  return holdsApprovedContent(tx, {
    document,
    part,
    approval: state.approval,
    snapshot: shown.snapshot,
    table,
    exemptFields: registered.workflow.onEdit.exemptFields,
  });
}

/**
 * A refusal raised after `judge` answered, on the move's own transaction: one issue per part,
 * shaped as the gate's refusals reach a caller (the shared part by its own path, a language by
 * its code).
 */
function refusalError(
  held: readonly {
    part: string | null;
    code: PublishGateRefusalCode;
    message: string;
  }[]
): NextlyError {
  const errors: ValidationPublicData["errors"] = held.map(
    ({ part, code, message }) =>
      part === null
        ? { path: "shared", code, message }
        : { path: part, code, locale: part, message }
  );
  return NextlyError.validation({ errors });
}

/**
 * Closes each published part's review cycle on the move's transaction, once its parts are
 * written: a compare-and-set on the revision `judge` read (a part with none must still have
 * none), then the pins released, the stage change recorded for integrations, and the approval it
 * went live under kept in the document's history. A publish without review is recorded with its
 * reason, naming the parts it went past (none recorded where every part held its approval). Any
 * part that moved since it was judged refuses the whole publish.
 */
async function settle(
  adapter: DrizzleAdapter,
  tx: TransactionContext,
  question: PublishGateQuestion,
  registered: RegisteredWorkflow,
  table: DocumentTable,
  judged: readonly JudgedPart[],
  bypass: Bypass
): Promise<void> {
  const document = documentOf(question);
  const stale: (string | null)[] = [];
  for (const { part, state } of judged) {
    const unchanged =
      state === null
        ? (await readReviewState(tx, { ...document, part })) === null
        : await deletePartReviewStateAt(
            tx,
            { ...document, part },
            state.revision
          );
    if (!unchanged) stale.push(part);
  }
  if (stale.length > 0) {
    // The move's own save withdraws an approval whose content it changed, which moves the review
    // state too: said as the change it is. Any other move of the state is a step taken meanwhile.
    const changed = await partsNotAsApproved(
      tx,
      registered,
      document,
      table,
      judged.filter(({ part }) => stale.includes(part))
    );
    throw changed.length > 0
      ? changedRefusal(changed, table.localized)
      : staleRefusal(stale);
  }

  const actor = actorOf(question);
  const subject = {
    kind: document.scopeKind,
    slug: document.scopeSlug,
    id: document.entryId,
  };
  ensureReviewStateEventKinds();
  for (const { part, state } of judged) {
    if (state === null) continue;
    await releasePartPins(tx, document, part);
    await recordStageChanged(tx, {
      document,
      part,
      from: state.stage,
      to: null,
      cause: "publish",
      approvalWithdrawn: false,
      definitionHash: registered.definitionHash,
      actor: webhookActorOf(actor),
    });
    await recordWriteEvent(
      tx,
      { adapter },
      {
        subject,
        kind: REVIEW_STATE_EVENT_KINDS.published,
        actor,
        parts: eventParts([part]),
        fromState: state.stage,
        definitionHash: registered.definitionHash,
        payload: {
          approval:
            state.approval === null
              ? null
              : {
                  versionNo: state.approval.versionNo,
                  by: state.approval.by,
                  at: state.approval.at.toISOString(),
                },
        },
      }
    );
  }
  // Recorded for the parts the publish went past without review alone: a part that held its
  // approval went live under it, as the event above already says.
  const bypassed = judged.filter(entry => entry.held !== null);
  if (bypass.kind === "allowed" && bypassed.length > 0) {
    await recordWriteEvent(
      tx,
      { adapter },
      {
        subject,
        kind: REVIEW_STATE_EVENT_KINDS.publishedWithoutReview,
        actor,
        note: bypass.reason,
        parts: eventParts(bypassed.map(entry => entry.part)),
        definitionHash: registered.definitionHash,
      }
    );
  }
}

/**
 * The workflow's publish gate, registered as `publishGate`. Collections and Singles with no
 * workflow attached are let through as before.
 */
export function workflowPublishGate(adapter: DrizzleAdapter): PublishGate {
  return {
    refusals: question => earlyRefusals(adapter, question),
    judge: (tx, question) => judgeOnLock(adapter, tx, question),
    refuseLiveChange: (tx, change) =>
      refuseLiveChangeOnLock(adapter, tx, change),
  };
}
