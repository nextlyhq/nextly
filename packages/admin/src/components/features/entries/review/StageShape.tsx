/**
 * A workflow stage as the admin shows it wherever it names one: its words, with a small shape
 * for the kind of stage it is, so the stage never rests on colour alone. A dashed ring for a
 * stage still being written, a half-filled circle for one in review, a ticked ring for one that
 * allows publishing, a triangle where changes were asked for, and a dashed square for a stage the
 * workflow no longer has.
 *
 * The shape is drawn in the stage's colour as Settings saved it, or in the text's own colour for
 * a stage with none, and is hidden from assistive technology: the words are what is read. It is never a control, so a stage reads as a fact and not as something to
 * press.
 *
 * @module components/features/entries/review/StageShape
 */

import type { JSX } from "react";

import { stageColourOf } from "@admin/components/features/settings/workflows/stage-colours";
import { cn } from "@admin/lib/utils";
import type { PartReview } from "@admin/types/workflows";

/** The kinds of stage a shape is drawn for. */
export type StageShapeKind =
  | "drafting"
  | "in-review"
  | "approved"
  | "changes-requested"
  | "removed";

/** What a part's shape is read from: its stage, what the stage allows, and its last move. */
export type StagedPart = Pick<
  PartReview,
  "stage" | "stageLabel" | "publishable" | "steps" | "lastMove"
>;

/**
 * The shape for the stage a part stands in, or null where it stands in none (live, with
 * nothing waiting). Read from what the review state says of the stage rather than from its
 * name, since a workflow names its stages as it likes:
 *
 * - a stage the review state has no label for is one the workflow no longer has;
 * - a part sent back with a request for changes, and not moved since, is waiting on them;
 * - a stage that allows publishing has been approved;
 * - a stage with an approval leaving it is in review;
 * - any other stage is still being written.
 */
export function stageShapeOf(part: StagedPart): StageShapeKind | null {
  if (part.stage === null) return null;
  if (part.stageLabel === null) return "removed";
  if (
    part.lastMove?.kind === "workflow-request-changes" &&
    part.lastMove.to === part.stage
  ) {
    return "changes-requested";
  }
  if (part.publishable) return "approved";
  if (part.steps.some(step => step.kind === "approve")) return "in-review";
  return "drafting";
}

export interface StageShapeProps {
  shape: StageShapeKind;
  /** The stage in words, as the surface says it ("In review", "Changes in review"). */
  label: string;
  /** The stage's colour as Settings saved it, which the shape is drawn in; none keeps the text's. */
  colour?: string | null | undefined;
  className?: string;
}

/** A stage's words, after the shape for its kind. */
export function StageShape({
  shape,
  label,
  colour,
  className,
}: StageShapeProps): JSX.Element {
  return (
    <span
      className={cn("inline-flex items-center gap-1", className)}
      data-stage-shape={shape}
    >
      <StageGlyph shape={shape} colour={colour} />
      <span>{label}</span>
    </span>
  );
}

/**
 * The classes and style that draw a shape in a stage's colour: a palette swatch's text token,
 * which reads at AA in light and dark; a stored value outside the palette as itself, as its dot
 * is drawn; nothing for a stage with no colour, which keeps the text's.
 */
function glyphColour(colour: string | null | undefined): {
  className?: string;
  style?: { color: string };
} {
  const drawn = stageColourOf(colour ?? undefined);
  if (drawn.kind === "swatch") return { className: drawn.swatch.label };
  if (drawn.kind === "custom") return { style: { color: drawn.value } };
  return {};
}

/**
 * The shape alone, 12px square, in the stage's colour where one is given and the text's
 * otherwise. Drawn in place of a stage's colour dot, so one mark carries both.
 */
export function StageGlyph({
  shape,
  colour,
}: {
  shape: StageShapeKind;
  colour?: string | null | undefined;
}): JSX.Element {
  const { className, style } = glyphColour(colour);
  return (
    <svg
      data-stage-glyph={shape}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 12 12"
      className={cn("h-3 w-3 shrink-0", className)}
      style={style}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      {shape === "drafting" ? (
        <circle cx="6" cy="6" r="4.5" strokeDasharray="2.2 1.6" />
      ) : null}
      {shape === "in-review" ? (
        <>
          <circle cx="6" cy="6" r="4.5" />
          <path d="M6 1.5a4.5 4.5 0 0 0 0 9z" fill="currentColor" />
        </>
      ) : null}
      {shape === "approved" ? (
        <>
          <circle cx="6" cy="6" r="4.5" />
          <path
            d="M3.9 6.1l1.5 1.5 2.8-3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : null}
      {shape === "changes-requested" ? (
        <path d="M6 1.4l4.9 8.6H1.1z" strokeLinejoin="round" />
      ) : null}
      {shape === "removed" ? (
        <rect
          x="1.75"
          y="1.75"
          width="8.5"
          height="8.5"
          strokeDasharray="2.2 1.6"
        />
      ) : null}
    </svg>
  );
}
