/**
 * What the compact Save and Publish pair (`DocumentSavePublish`) draws, as
 * the one answer the pair and the document's ⋯ rows both read: which action
 * stands in Publish's place, the rows its arrow holds, and whether any arrow
 * is drawn at all. A row the pair's arrow can't show (no arrow is drawn) is
 * left to the ⋯ menu, so no row goes missing from both.
 *
 * @module components/features/entries/EntryForm/pair-arrow
 */
import { isReviewStepActionId } from "./document-actions";
import { compactRows, type Bound } from "./DocumentActionBar";
import { bindingsThroughRun } from "./DocumentSurfaceControls";
import { publishShown } from "./save-publish-state";
import type { DocumentActionBindings } from "./useDocumentActionBindings";

/** The pair's leading control and its arrow, as the pair draws them. */
export interface PairRows {
  /**
   * The review's leading action where it decides one (its step, or a
   * Publish the workflow holds), drawn in Publish's place.
   */
  reviewLead: Bound | undefined;
  /** Whether the pair draws Publish saying the page's state. */
  withPublish: boolean;
  /** Whether the pair draws Save. */
  canSave: boolean;
  /** The arrow's rows: the other ways to publish and the steps beside. */
  options: Bound[];
  /** The arrow's destructive rows, below a rule (Unpublish). */
  danger: Bound[];
  /** Whether any of the pair's controls draws an arrow to hold them. */
  arrow: boolean;
}

/**
 * The leading action where the review decides it: its step that leads
 * (Submit for review, Approve), or a Publish the workflow holds. Undefined
 * where Publish leads as it does without a workflow.
 */
function reviewLeadOf(primary: Bound | undefined): Bound | undefined {
  if (primary === undefined) return undefined;
  const { id, hold } = primary.action;
  return isReviewStepActionId(id) || (id === "publish" && hold !== undefined)
    ? primary
    : undefined;
}

export function pairRows(hosted: DocumentActionBindings): PairRows {
  // Save is drawn beside the leading action, so it is no row of the arrow;
  // the steps beside it (Request changes…) are, as the pair draws no second
  // button for them.
  const { primary, options, danger } = compactRows(
    hosted.actions,
    bindingsThroughRun(hosted),
    { withSave: false }
  );
  const reviewLead = reviewLeadOf(primary);
  const withPublish = publishShown(hosted.lifecycle);
  // Absent where this person may not change the document: nothing then
  // claims to save it.
  const canSave =
    hosted.bindings.save !== undefined &&
    hosted.actions.some(action => action.id === "save");
  const hasRows = options.length + danger.length > 0;
  return {
    reviewLead,
    withPublish,
    canSave,
    options,
    danger,
    arrow: hasRows && (reviewLead !== undefined || withPublish || canSave),
  };
}
