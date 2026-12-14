"use client";

/**
 * The note above the editor's form when the part on screen was left in a
 * stage its workflow no longer has: "Stage “Fact check” no longer exists",
 * what the part is treated as meanwhile, and why it can't be published, with
 * the part's leading step ("Submit for review") and a way to the workflow's
 * settings ("What changed").
 *
 * It speaks for the part on screen, as the status line under the title does;
 * another language's removed stage is shown by the Languages button and the
 * Review section, which list every part.
 *
 * Its step is the header's own: the action the header offers for the part's
 * leading step, run through the document's one way of running an action, so
 * the note and the header can't disagree about whether, or how, it is taken.
 * Where the person can't take it, no button is drawn.
 *
 * @module components/features/entries/review/RemovedStageNote
 */

import { Button } from "@nextlyhq/ui";
import { useId, type JSX } from "react";

import { WORKFLOW_SETTINGS_READ } from "@admin/components/features/settings/workflows/workflow-permissions";
import { AlertTriangle } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { labelInSentence } from "@admin/lib/collection-label";
import type { PartReview } from "@admin/types/workflows";

import {
  leadingReviewStep,
  reviewStepActionId,
} from "../EntryForm/document-actions";
import { reasonFor } from "../EntryForm/DocumentActionBar";
import { useDocumentActionsContext } from "../EntryForm/DocumentActionsContext";
import { DocumentNote } from "../EntryForm/DocumentNote";

import { REREADING_WORDS, rereadingProps } from "./rereading-busy";

export interface RemovedStageNoteProps {
  /** The part on screen; nothing is drawn unless it was left in a removed stage. */
  part: PartReview | undefined;
  /** The document's status in the language being edited. */
  status: string;
  /** What one document of the collection or Single is called ("Post"). */
  singular: string;
  /** The attached workflow's slug, for "What changed"; null where not known. */
  workflowSlug: string | null;
  className?: string;
}

/**
 * The note's words: its heading, and its body. "Readers still see the
 * published version." only where the document is live: a draft has no
 * readers to reassure.
 */
function removedStageNoteWords(
  part: PartReview & { removedStage: NonNullable<PartReview["removedStage"]> },
  singular: string,
  live: boolean
): { heading: string; body: string } {
  const treatedAs = part.stageLabel ?? part.stage ?? "";
  const body = `This ${labelInSentence(singular)} is treated as ${treatedAs} and can't be published until it is reviewed again.`;
  return {
    heading: `Stage “${part.removedStage.label}” no longer exists`,
    body: live ? `${body} Readers still see the published version.` : body,
  };
}

export function RemovedStageNote({
  part,
  status,
  singular,
  workflowSlug,
  className,
}: RemovedStageNoteProps): JSX.Element | null {
  const { hasPermission } = useCurrentUserPermissions();
  if (part === undefined || part.removedStage === null) return null;
  const words = removedStageNoteWords(
    { ...part, removedStage: part.removedStage },
    singular,
    status === "published"
  );
  // "What changed" opens Settings › Workflows, so it is offered to whoever
  // may open that page, as its link in the settings menu is.
  const settings =
    workflowSlug !== null && WORKFLOW_SETTINGS_READ.some(hasPermission)
      ? buildRoute(ROUTES.SETTINGS_WORKFLOW_DETAIL, { slug: workflowSlug })
      : undefined;
  return (
    <div className={className}>
      <DocumentNote
        tone="danger"
        mark={<AlertTriangle className="h-[18px] w-[18px]" aria-hidden />}
        heading={words.heading}
        data-testid="removed-stage-note"
        actions={
          <>
            <LeadingStepButton part={part} />
            {settings === undefined ? null : (
              <Button asChild variant="ghost" size="sm">
                <Link href={settings}>What changed</Link>
              </Button>
            )}
          </>
        }
      >
        <p>{words.body}</p>
      </DocumentNote>
    </div>
  );
}

/**
 * The part's leading step, as the header offers it: its words, whether it is
 * held and why, and whether it waits on the review's re-read. Pressed, it
 * runs the header's action through the document's `run`. Held, it stays
 * focusable, said unavailable, with its reason beside it in words.
 */
function LeadingStepButton({ part }: { part: PartReview }): JSX.Element | null {
  const documentActions = useDocumentActionsContext();
  const reasonId = useId();
  const step = leadingReviewStep(part.steps);
  if (documentActions === null || step === undefined) return null;
  const id = reviewStepActionId(step.name);
  const action = documentActions.actions.find(each => each.id === id);
  const binding = documentActions.bindings[id];
  // Not offered to this person (they may not take it, or it moves parts
  // they can't), so not drawn: the header offers it neither.
  if (action === undefined || binding === undefined) return null;
  const reason = reasonFor(action, binding);
  const busy = action.busy === true;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-action={id}
        {...(reason === undefined
          ? {}
          : { "aria-disabled": true, "aria-describedby": reasonId })}
        {...rereadingProps(busy)}
        onClick={
          reason !== undefined || busy
            ? undefined
            : () => void documentActions.run(id)
        }
      >
        <span className={busy ? REREADING_WORDS : undefined}>
          {action.label}
        </span>
      </Button>
      {reason === undefined ? null : (
        <span id={reasonId} className="text-xs text-muted-foreground">
          {reason}
        </span>
      )}
    </>
  );
}
