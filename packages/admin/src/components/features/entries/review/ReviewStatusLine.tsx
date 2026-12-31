"use client";

/**
 * The line under a document's title that says where it stands in its
 * workflow: "Published · Changes in review · waiting for Editors", the stage
 * drawn with the shape of its kind. While the page is live and its changes
 * wait for approval, a strip under it says what readers see meanwhile.
 *
 * Draws nothing where no workflow holds the part on screen, so a document
 * without one keeps the title block it has always had.
 *
 * @module components/features/entries/review/ReviewStatusLine
 */

import type { JSX } from "react";

import { cn } from "@admin/lib/utils";
import type { PartReview } from "@admin/types/workflows";

import { waitingForWords } from "./review-words";
import { StageShape, stageShapeOf } from "./StageShape";

export interface ReviewStatusLineProps {
  /** The status in the language being edited. */
  status: string;
  /** Whether a published document has changes not live yet. */
  hasWorkingDraft: boolean;
  /** The part on screen, while it stands in a stage; absent otherwise. */
  part: PartReview | undefined;
  /**
   * Every part of the document, so a request for changes on any of them is
   * shown, the shared part's too. Absent means the part on screen alone.
   */
  parts?: readonly PartReview[];
  /**
   * The editor's column inset, so the line starts where the title above it
   * does rather than at the column's edge.
   */
  className?: string;
}

/** A stage's label as the second half of "Changes …": "Changes in review". */
function changesIn(label: string): string {
  return `Changes ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

/**
 * The changes requested of the document: one line for each part whose latest move is a
 * request for changes, "Changes requested by Rita: “Shorten the intro.”". A
 * request on another part than the one on screen says where: "on the shared
 * fields", or on that language. The writer reads it on the document they are
 * to change, not only in the side panel.
 */
function changesAskedOf(
  parts: readonly PartReview[],
  onScreen: PartReview | undefined
): { key: string; words: string }[] {
  return parts.flatMap(part => {
    const move = part.lastMove;
    if (move?.kind !== "workflow-request-changes" || move.comment === null) {
      return [];
    }
    const where =
      onScreen !== undefined && part.part === onScreen.part
        ? ""
        : part.part === null
          ? " on the shared fields"
          : ` on ${part.part.toUpperCase()}`;
    return [
      {
        key: part.part ?? "shared",
        words: `Changes requested${where} by ${move.actor.name ?? "a reviewer"}: “${move.comment}”`,
      },
    ];
  });
}

/**
 * Marks the line of a document's stage, the foot of the editor's header: a
 * held Publish's "Ready to publish?" opens under it on a wide screen, so the
 * title and the line stay in view.
 */
export const STATUS_LINE_ATTRIBUTE = "data-document-status-line";

/**
 * A note under the title: a framed line of small text. Exported so every note
 * the status line holds, such as the shared-changes note, wears one frame.
 */
export const STATUS_LINE_NOTE =
  "rounded-md border border-border bg-muted px-3 py-2 text-xs text-foreground";
const NOTE = STATUS_LINE_NOTE;

export function ReviewStatusLine({
  status,
  hasWorkingDraft,
  part,
  parts,
  className,
}: ReviewStatusLineProps): JSX.Element | null {
  const asked = changesAskedOf(
    parts ?? (part === undefined ? [] : [part]),
    part
  );
  const staged =
    part !== undefined && part.stage !== null
      ? { ...part, stage: part.stage }
      : undefined;
  if (staged === undefined && asked.length === 0) return null;
  return (
    <div className={cn("mt-1 space-y-2", className)}>
      {staged === undefined ? null : (
        <StageWords
          status={status}
          hasWorkingDraft={hasWorkingDraft}
          part={staged}
        />
      )}
      {asked.map(request => (
        <p
          key={request.key}
          role="note"
          // A comment is the reviewer's own text: a long unbroken token
          // wraps rather than widening the column.
          className={cn(NOTE, "break-words [overflow-wrap:anywhere]")}
        >
          {request.words}
        </p>
      ))}
    </div>
  );
}

/**
 * The stage's words on the line, and what follows them. A part left in a removed stage names it
 * and the stage it is treated as, as the design words it: "Stage “Fact check” no longer exists ·
 * treated as Drafting". Otherwise the stage ("Changes in review" on a live page), then whom it
 * waits for, until its stage allows publishing and what is left is the publish itself. Also the
 * words of the compact stage mark a full-window editor draws instead of this line.
 */
export function stageLineWords(
  part: PartReview & { stage: string },
  live: boolean
): { stage: string; after: string | null } {
  const label = part.stageLabel ?? part.stage;
  if (part.removedStage !== null) {
    return {
      stage: `Stage “${part.removedStage.label}” no longer exists`,
      after: `treated as ${label}`,
    };
  }
  const waiting = part.publishable ? null : waitingForWords(part.waitingFor);
  return {
    stage: live ? changesIn(label) : label,
    after: waiting === null ? null : `waiting for ${waiting}`,
  };
}

/** The stage line, and the live strip while a live page's changes wait. */
function StageWords({
  status,
  hasWorkingDraft,
  part,
}: {
  status: string;
  hasWorkingDraft: boolean;
  part: PartReview & { stage: string };
}): JSX.Element {
  const live = status === "published";
  const { stage, after } = stageLineWords(part, live);
  // The stage is words with a shape beside them, so it never rests on colour,
  // and plain text, never a control.
  const shape = stageShapeOf(part);
  return (
    <>
      {/* A line of running text, so a long "waiting for" wraps as words do;
          the stage's shape sits inline in it. */}
      <p
        className="text-xs text-muted-foreground"
        data-testid="review-status-line"
        {...{ [STATUS_LINE_ATTRIBUTE]: "" }}
      >
        {live ? "Published" : "Draft"}
        {" · "}
        {/* The shape is drawn in the stage's colour as Settings saved it; a
            removed stage's square is red whatever it is given. */}
        {shape === null ? (
          stage
        ) : (
          <StageShape
            shape={shape}
            label={stage}
            colour={part.stageColour}
            className="align-middle"
          />
        )}
        {after === null ? null : ` · ${after}`}
      </p>
      {live && hasWorkingDraft && !part.publishable ? (
        <p role="note" className={NOTE}>
          Readers see the published version until these changes are approved and
          published.
        </p>
      ) : null}
    </>
  );
}
