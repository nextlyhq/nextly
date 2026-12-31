/**
 * A workflow stage as the admin shows it wherever it names one: its words, with a small shape
 * for the kind of stage it is, so the stage never rests on colour alone. A dashed ring for a
 * stage still being written, a half-filled circle for one in review, a ticked disc for one that
 * allows publishing, a triangle with an exclamation mark where changes were asked for, and a
 * dashed square with a cross for a stage the workflow no longer has. The review state reads a
 * part stored in a removed stage as the workflow's first stage and names the removed one beside
 * it (`removedStage`), so the square says the stage is gone where the words say which.
 *
 * The shape is drawn in the stage's colour as Settings saved it, or in the text's own colour for
 * a stage with none, and is hidden from assistive technology: the words are what is read. A
 * removed stage's square is always red (the danger status's text token), as the design draws it:
 * it has no colour of its own any more, and the colour of the stage it reads as would suggest
 * that stage holds it. It is never a control, so a stage reads as a fact and not as something to
 * press.
 *
 * @module components/features/entries/review/StageShape
 */

import type { JSX, ReactNode } from "react";

import { stageColourOf } from "@admin/components/features/settings/workflows/stage-colours";
import { cn } from "@admin/lib/utils";
import type { RowPartReview } from "@admin/types/workflows";

/** The kinds of stage a shape is drawn for. */
export type StageShapeKind =
  | "drafting"
  | "in-review"
  | "approved"
  | "changes-requested"
  | "removed";

/**
 * What a part's shape is read from: its stage, what the stage allows, whether an approval leaves
 * it, the removed stage it was left in, and its last move's kind and the stage it moved into. The
 * editor's review state and a list row's `_review` both carry these, so the editor and the entry
 * list draw a part's kind from the one answer below.
 */
export type StagedPart = Pick<
  RowPartReview,
  "stage" | "publishable" | "reviewStage" | "removedStage"
> & {
  lastMove: Pick<NonNullable<RowPartReview["lastMove"]>, "kind" | "to"> | null;
};

/**
 * The shape for the stage a part stands in, or null where it stands in none (live, with
 * nothing waiting). Read from what the review state says of the stage rather than from its
 * name, since a workflow names its stages as it likes:
 *
 * - a part left in a stage the workflow no longer has is drawn as that, whatever it reads as;
 * - a part sent back with a request for changes, and not moved since, is waiting on them;
 * - a stage that allows publishing has been approved;
 * - a stage an approval leaves is in review;
 * - any other stage is still being written.
 */
export function stageShapeOf(part: StagedPart): StageShapeKind | null {
  if (part.stage === null) return null;
  if (part.removedStage !== null) return "removed";
  if (
    part.lastMove?.kind === "workflow-request-changes" &&
    part.lastMove.to === part.stage
  ) {
    return "changes-requested";
  }
  if (part.publishable) return "approved";
  if (part.reviewStage) return "in-review";
  return "drafting";
}

export interface StageShapeProps {
  shape: StageShapeKind;
  /**
   * The stage in words, as the surface says it ("In review", "Changes in review"), with any
   * element of its own after them (a language, the word "removed").
   */
  label: ReactNode;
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
 * is drawn; nothing for a stage with no colour, which keeps the text's. A removed stage's square
 * is red whatever it is given, measured at 3:1 on every surface it sits on in light and dark.
 */
function glyphColour(
  shape: StageShapeKind,
  colour: string | null | undefined
): {
  className?: string;
  style?: { color: string };
} {
  if (shape === "removed") return { className: "text-danger-text" };
  const drawn = stageColourOf(colour ?? undefined);
  if (drawn.kind === "swatch") return { className: drawn.swatch.label };
  if (drawn.kind === "custom") return { style: { color: drawn.value } };
  return {};
}

/**
 * The shape alone, 14px square as the design draws it, in the stage's colour where one is given
 * and the text's otherwise. Drawn in place of a stage's colour dot, so one mark carries both:
 *
 * - a dashed ring for a stage still being written;
 * - a ring half filled for one in review;
 * - a filled disc with a tick knocked out of it, in the page's background token, once approved;
 * - a triangle with an exclamation mark where changes were asked for;
 * - a dashed square with a cross in it, in red, for a stage the workflow no longer has.
 *
 * Each kind differs in outline as well as fill, so the shapes stay apart with no colour at all.
 */
export function StageGlyph({
  shape,
  colour,
}: {
  shape: StageShapeKind;
  colour?: string | null | undefined;
}): JSX.Element {
  const { className, style } = glyphColour(shape, colour);
  return (
    <svg
      data-stage-glyph={shape}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 14 14"
      className={cn("h-3.5 w-3.5 shrink-0 overflow-visible", className)}
      style={style}
    >
      {GLYPHS[shape]}
    </svg>
  );
}

/** Each kind's drawing, on a 14-unit square, in the colour the glyph is given. */
const GLYPHS: Record<StageShapeKind, JSX.Element> = {
  drafting: (
    <circle
      cx="7"
      cy="7"
      r="5.25"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeDasharray="2.4 2"
    />
  ),
  "in-review": (
    <>
      <circle
        cx="7"
        cy="7"
        r="5.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M7 1.75a5.25 5.25 0 0 1 0 10.5z" fill="currentColor" />
    </>
  ),
  approved: (
    <>
      <circle cx="7" cy="7" r="6" fill="currentColor" />
      {/* The tick in the background's token, a cut through the disc that
          reads against it in light and dark. */}
      <path
        d="m4.4 7.1 1.8 1.8 3.5-3.6"
        fill="none"
        className="stroke-background"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  "changes-requested": (
    <>
      <path
        d="M7 1.2 12.8 11.6H1.2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M7 5.2v2.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="7" cy="10" r=".8" fill="currentColor" />
    </>
  ),
  removed: (
    <>
      {/* Square where every other kind is round or pointed, and dashed as a
          stage that is not there: the outline alone tells it apart. */}
      <rect
        x="1.75"
        y="1.75"
        width="10.5"
        height="10.5"
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="2.4 2"
      />
      <path
        d="m5 5 4 4M9 5 5 9"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </>
  ),
};
