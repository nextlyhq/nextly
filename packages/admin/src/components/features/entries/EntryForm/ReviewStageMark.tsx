"use client";

/**
 * Where the document stands in its review, as a compact bar shows it beside
 * Save and Publish: the stage's shape and words ("◐ In review", "Changes in
 * review" on a live page), named and titled in full with whom it waits for.
 *
 * For a full-window surface that replaces the header, and so the status line
 * under the title that says the same (`ReviewStatusLine`). It reads the same
 * part and draws the same shape, so the two can't come to disagree. Nothing
 * where no workflow holds the part in a stage.
 *
 * In the page editor's top bar the words are set aside once the bar is
 * crowded (`data-topbar-word`), and the shape stays, its name with it.
 *
 * @module components/features/entries/EntryForm/ReviewStageMark
 */
import type { JSX } from "react";

import type { PartReview } from "@admin/types/workflows";

import { stageLineWords } from "../review/ReviewStatusLine";
import { StageGlyph, stageShapeOf } from "../review/StageShape";

/** The stage's words, as the status line says them, and its whole name after them. */
function reviewStageWords(
  part: PartReview & { stage: string },
  live: boolean
): { words: string; name: string } {
  const { stage, after } = stageLineWords(part, live);
  return {
    words: stage,
    name: `Review stage: ${stage}${after === null ? "" : `, ${after}`}`,
  };
}

export function ReviewStageMark({
  part,
  live,
}: {
  /** The part on screen, as the review read it; undefined where none waits. */
  part: PartReview | undefined;
  /** Whether the language on screen is published, so its changes are what wait. */
  live: boolean;
}): JSX.Element | null {
  if (part === undefined || part.stage === null) return null;
  const shape = stageShapeOf(part);
  const { words, name } = reviewStageWords(
    { ...part, stage: part.stage },
    live
  );
  return (
    <span
      // A fact, never a control: named in full for a screen reader, and
      // titled for a pointer, where the words may be set aside.
      role="img"
      aria-label={name}
      title={name}
      className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
      data-testid="document-review-stage"
    >
      {shape === null ? null : (
        <StageGlyph shape={shape} colour={part.stageColour} />
      )}
      <span data-topbar-word="" aria-hidden="true">
        {words}
      </span>
    </span>
  );
}
