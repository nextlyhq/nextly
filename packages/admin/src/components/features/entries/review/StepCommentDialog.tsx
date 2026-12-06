"use client";

/**
 * Asks for the comment a step needs before it is taken: a request for
 * changes always, and any other step whose definition requires one.
 *
 * The comment is required, as the step refuses one taken without: the send
 * stays held until there is something to say, and what is sent is trimmed, so
 * a comment of spaces is no comment.
 *
 * @module components/features/entries/review/StepCommentDialog
 */

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  Textarea,
} from "@nextlyhq/ui";
import { useId, useState, type JSX } from "react";

import { useReturnFocusOnClose } from "@admin/components/features/releases/dialog-opener";
import { Loader2 } from "@admin/components/icons";

import { editorMainAction } from "./editor-focus";
import { rereadingProps, rereadingWords } from "./rereading-busy";
import { StepRefusalNote } from "./StepRefusalNote";

/**
 * The longest comment a step keeps, as the server's step refuses a longer one
 * (its `MAX_STEP_COMMENT_LENGTH`, the content events' note limit). The admin
 * cannot import the server's constant, so it is stated here, once.
 */
export const STEP_COMMENT_MAX_LENGTH = 4000;

export interface StepCommentDialogProps {
  open: boolean;
  /** The step's own label, which titles the dialog and its send. */
  label: string;
  /** Whether the step is on its way. */
  pending: boolean;
  /**
   * Whether the review state is being read again: the comment can still be
   * written, but Send waits, busy and focusable, sending nothing until the
   * read lands.
   */
  rereading?: boolean;
  /** Whether the step sends the work back for changes, which the prompt says. */
  asksForChanges: boolean;
  onSend: (comment: string) => void;
  onCancel: () => void;
  /** Why the step sent from here was refused, shown in the dialog; null for none. */
  refusal?: string | null;
}

export function StepCommentDialog({
  open,
  label,
  pending,
  rereading = false,
  asksForChanges,
  onSend,
  onCancel,
  refusal = null,
}: StepCommentDialogProps): JSX.Element {
  const [comment, setComment] = useState("");
  // Whatever closes it, the comment goes with it: a parent closing it once the step is sent (the
  // dialog stays mounted) would otherwise offer that comment to the next step, ready to send.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setComment("");
  }
  const fieldId = useId();
  const trimmed = comment.trim();
  // Opened from state, so focus is handed back by hand when it closes: to the
  // control that asked, or, where a step taken has redrawn the header without
  // it, to the editor's main action.
  const returnFocus = useReturnFocusOnClose(open, editorMainAction);
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (next || pending) return;
        setComment("");
        onCancel();
      }}
    >
      <DialogContent onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {asksForChanges
              ? "Say what needs to change. The comment goes with the document back to whoever writes it."
              : "This step needs a comment. It is kept with the step in the document's history."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor={fieldId}>Comment</Label>
          <Textarea
            id={fieldId}
            value={comment}
            maxLength={STEP_COMMENT_MAX_LENGTH}
            disabled={pending}
            onChange={event => setComment(event.target.value)}
          />
        </div>
        <StepRefusalNote refusal={refusal} />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setComment("");
              onCancel();
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || trimmed === ""}
            // Busy, not disabled, while the review is read again: the step
            // is sent once the read lands, and focus stays where it was.
            {...rereadingProps(rereading)}
            onClick={rereading ? undefined : () => onSend(trimmed)}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            <span className={rereadingWords(rereading)}>{label}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
