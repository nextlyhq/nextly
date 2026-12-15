"use client";

/**
 * Taking a workflow step on some parts of a document, as the editor's header
 * and the side panel's Review section both do: sent with what the person saw
 * of each part, asking first for the comment a step needs, and said in a toast
 * either way, and a refusal kept in words for the place the step was taken to
 * show. One implementation, so a step taken from either place is sent, asked
 * and reported alike.
 *
 * @module components/features/entries/review/useStepTaker
 */

import { useState, type ReactNode } from "react";

import { toast } from "@admin/components/ui";
import {
  isReviewRereading,
  REVIEW_REREADING,
  useReviewState,
  useTakeStep,
} from "@admin/hooks/queries/useReviewState";
import type { ReleaseDocumentRef } from "@admin/types/releases";
import type { PartReview, ReviewStep } from "@admin/types/workflows";

import type { DocumentActionOutcome } from "../EntryForm/useDocumentActionBindings";

import { isWorkflowStale, stepRefusalWords } from "./step-refusal";
import { StepCommentDialog } from "./StepCommentDialog";

/** What a step resolves with where it cannot be sent at all. */
export const STEP_NOT_OFFERED: DocumentActionOutcome = {
  ok: false,
  reason: "refused",
  message: "This step isn't offered for this document.",
};

/**
 * What a step pressed while the review state is read again comes to: nothing is sent, since the
 * parts it would name may already have moved, and an approval must be of the version the person
 * saw. Pressed again once the read lands, it is sent with the parts as they now stand.
 */
const REREADING: DocumentActionOutcome = {
  ok: false,
  reason: "busy",
  message: REVIEW_REREADING,
};

const CANCELLED: DocumentActionOutcome = {
  ok: false,
  reason: "cancelled",
  message: "Cancelled.",
};

/**
 * Whether a step's answer judges the version the person saw. An approval, or a
 * request for changes, is of that version, so neither is ever taken again over
 * a state it did not look at: a refusal sends the person to look again, and
 * the step is taken afresh. A step that only moves — a submission, a move to a
 * stage — carries no judgment to re-stamp, so where a refusal names a state
 * that has since been settled (a save landing between the read and the press),
 * it may be taken once over the state that is there now.
 */
function judgesTheVersionSeen(step: ReviewStep): boolean {
  return step.kind === "approve" || step.kind === "request-changes";
}

/** A comment being asked for, for which step on which parts, and who waits for the answer. */
interface Asking {
  step: ReviewStep;
  parts: readonly PartReview[];
  resolve: (outcome: DocumentActionOutcome) => void;
}

export interface StepTaker {
  /**
   * Takes `step` on `parts` together, asking first for a comment where the
   * step needs one. Resolves with what it came to; a dismissed question is
   * `cancelled`.
   */
  take: (
    step: ReviewStep,
    parts: readonly PartReview[]
  ) => Promise<DocumentActionOutcome>;
  /** Whether a step is on its way. */
  pending: boolean;
  /**
   * Whether the review state is being read again (`isReviewRereading`): every step waits for it,
   * shown busy where it is offered, and one taken meanwhile is not sent.
   */
  rereading: boolean;
  /**
   * Why the last step was refused, in words, until it is dismissed or the
   * next step is taken; null otherwise. Drawn where the step was taken.
   */
  refusal: string | null;
  /** Forgets the last refusal. */
  clearRefusal: () => void;
  /** The comment dialog, to mount once. */
  dialog: ReactNode;
}

export function useStepTaker(
  document: ReleaseDocumentRef | undefined
): StepTaker {
  const mutation = useTakeStep(document);
  // The same query, under the same key, every surface reads the review from —
  // and the one a refused step reads again, for the state a save has left.
  const review = useReviewState(document);
  const rereading = isReviewRereading(review);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  /**
   * The parts of a refused step as the review state holds them now, read again.
   * Undefined where the state as it stands cannot carry the step: a part gone
   * from the answer, nothing waiting on one, or the step no longer offered to
   * this person on it — then no retry is sent, and the refusal stands.
   */
  const retriedParts = async (
    step: ReviewStep,
    parts: readonly PartReview[]
  ): Promise<readonly PartReview[] | undefined> => {
    const { data } = await review.refetch();
    if (!data?.attached) return undefined;
    const fresh: PartReview[] = [];
    for (const seen of parts) {
      const found = data.review.parts.find(each => each.part === seen.part);
      if (found === undefined) return undefined;
      fresh.push(found);
    }
    const offered = fresh.every(
      each =>
        each.version !== null &&
        each.steps.some(
          candidate => candidate.name === step.name && candidate.mayTake
        )
    );
    return offered ? fresh : undefined;
  };

  const send = async (
    step: ReviewStep,
    parts: readonly PartReview[],
    comment?: string,
    retried = false
  ): Promise<DocumentActionOutcome> => {
    const seen = parts.flatMap(each =>
      each.version === null
        ? []
        : [{ part: each.part, revision: each.revision, version: each.version }]
    );
    if (parts.length === 0 || seen.length !== parts.length) {
      return STEP_NOT_OFFERED;
    }
    // Checked at the moment it is sent as well as where it is offered: a
    // comment asked before the save is answered after it.
    if (rereading) return REREADING;
    setRefusal(null);
    try {
      await mutation.mutateAsync({
        step: step.name,
        parts: parts.map(each => each.part),
        seen,
        ...(comment === undefined ? {} : { comment }),
      });
      toast.success(`${step.label}: done.`);
      return { ok: true };
    } catch (reason) {
      // A save settling between the read and the press moves the version the
      // seen parts name, and the server refuses the step for it. The state
      // the save left is what the step was asked for: read again, and sent
      // once over it, so the person is answered with the step rather than
      // with the race's refusal. Refused again — another change landed in
      // between — or read into a state the step no longer fits, it is
      // refused as it is today. A step whose answer judges the version seen
      // is never sent again over a state nobody looked at.
      if (!retried && !judgesTheVersionSeen(step) && isWorkflowStale(reason)) {
        const fresh = await retriedParts(step, parts);
        if (fresh !== undefined) {
          return send(step, fresh, comment, true);
        }
      }
      // Said in place as well as in a toast: a refusal can name fields and
      // who could approve instead, more than a toast keeps on screen.
      const message = stepRefusalWords(reason, step.label);
      setRefusal(message);
      toast.error(message);
      return { ok: false, reason: "failed", message, reported: true };
    }
  };

  const take = (
    step: ReviewStep,
    parts: readonly PartReview[]
  ): Promise<DocumentActionOutcome> => {
    // Nothing is sent, or asked, on parts a newer read may have moved.
    if (rereading) return Promise.resolve(REREADING);
    // A new step starts without the last one's refusal.
    setRefusal(null);
    // A request for changes always needs a comment; any other step, where its
    // definition says so.
    if (step.kind !== "request-changes" && !step.commentRequired) {
      return send(step, parts);
    }
    return new Promise(resolve => setAsking({ step, parts, resolve }));
  };

  const dialog = (
    <StepCommentDialog
      key={asking?.step.name ?? "closed"}
      open={asking !== null}
      label={asking?.step.label ?? ""}
      asksForChanges={asking?.step.kind === "request-changes"}
      pending={mutation.isPending}
      rereading={rereading}
      refusal={refusal}
      onCancel={() => {
        asking?.resolve(CANCELLED);
        setAsking(null);
      }}
      onSend={comment => {
        if (asking === null) return;
        // Sent with the parts as they were when the step was asked: an
        // approval or a request is of the version the person looked at, so
        // a retry after a stale refusal is never re-stamped to a newer one.
        void send(asking.step, asking.parts, comment).then(outcome => {
          // A refused step keeps the dialog, and the comment, for a retry.
          if (!outcome.ok) return;
          asking.resolve(outcome);
          setAsking(null);
        });
      }}
    />
  );

  return {
    take,
    pending: mutation.isPending,
    rereading,
    refusal,
    clearRefusal: () => setRefusal(null),
    dialog,
  };
}
