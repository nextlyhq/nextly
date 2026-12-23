"use client";

/**
 * ReviewCell: one row's place in its workflow, in the entry list's Review column.
 *
 * Each part with a stage is drawn as its stage's words after the shape of its kind, as the
 * editor's status line draws it (`stageShapeOf`, the one answer both read), a language part naming
 * its language, so a document whose languages stand apart says which stands where. A part left in
 * a stage the workflow no longer has names that stage, "Fact check removed", by the red dashed
 * square. Beside them, whom the first one waits for and when it is due, or that it needs review
 * again where its stage was removed. A document with nothing waiting to go live says so in words.
 * What it shows is each row's `_review`, which the list read places as the document's own review
 * read does, so the column and the editor never disagree.
 *
 * @module components/features/entries/EntryList/ReviewCell
 */

import type { JSX } from "react";

import type { RowPartReview } from "@admin/types/workflows";

import { waitingForWords } from "../review/review-words";
import {
  StageShape,
  stageShapeOf,
  type StageShapeKind,
} from "../review/StageShape";

/** Each listed part as a row's `_review` carries it, or none where the row has no review state. */
export function rowReviewParts(row: Record<string, unknown>): RowPartReview[] {
  const review = row._review as { parts?: unknown } | undefined;
  return Array.isArray(review?.parts) ? (review.parts as RowPartReview[]) : [];
}

export function ReviewCell({
  parts,
}: {
  parts: readonly RowPartReview[];
}): JSX.Element {
  // Each part standing in a stage, with the shape of its kind: a part in none has no shape.
  const staged = parts.flatMap(part => {
    const shape = stageShapeOf(part);
    return shape === null ? [] : [{ part, shape }];
  });
  if (staged.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">Nothing to review</span>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground">
        {staged.map(({ part, shape }) => (
          <StagedPartWords key={part.part ?? "*"} part={part} shape={shape} />
        ))}
      </div>
      <FirstPartWait part={staged[0].part} />
    </div>
  );
}

/**
 * What the first staged part waits on: review again, where its stage was removed; else whom it
 * waits for and when it is due; nothing where neither is known.
 */
function FirstPartWait({ part }: { part: RowPartReview }): JSX.Element | null {
  if (part.removedStage !== null) {
    return (
      <span className="text-xs text-muted-foreground">Needs review again</span>
    );
  }
  const waitingFor = waitingForWords(part.waitingFor);
  const due =
    part.dueAt === null
      ? null
      : `Due ${new Date(part.dueAt).toLocaleDateString()}`;
  const words = [waitingFor ? `Waiting for ${waitingFor}` : null, due].filter(
    (each): each is string => each !== null
  );
  if (words.length === 0) return null;
  return (
    <span className="text-xs text-muted-foreground">{words.join(" · ")}</span>
  );
}

/**
 * One part's stage: the shape of its kind, drawn in the stage's colour, then its words. A removed
 * stage is named, not the stage it reads as, followed by the word "removed" in muted text, and
 * its square is red, as the editor's status line draws it. A language part's language follows as
 * an element of its own, so no label carries two bracket groups: "Fact check removed (ES)".
 */
function StagedPartWords({
  part,
  shape,
}: {
  part: RowPartReview;
  shape: StageShapeKind;
}): JSX.Element {
  const removed = part.removedStage;
  const stage =
    removed === null ? (part.stageLabel ?? part.stage ?? "") : removed.label;
  return (
    <StageShape
      shape={shape}
      label={
        <>
          {stage}
          {removed === null ? null : (
            <>
              {" "}
              <span className="text-muted-foreground" data-stage-removed="">
                removed
              </span>
            </>
          )}
          {part.part === null ? null : (
            <>
              {" "}
              <span data-stage-part="">({part.part.toUpperCase()})</span>
            </>
          )}
        </>
      }
      colour={part.stageColour}
      className="whitespace-nowrap"
    />
  );
}
