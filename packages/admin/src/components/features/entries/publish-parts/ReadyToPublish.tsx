"use client";

/**
 * The publish dialog's workflow parts: "Ready to publish?", what holds the chosen parts with each
 * one's fix or who can unblock it, and the reason a person gives to publish without review.
 *
 * @experimental Until publishing per language is complete.
 *
 * @module components/features/entries/publish-parts/ReadyToPublish
 */

import type { JSX } from "react";
import { useEffect, useId, useRef } from "react";

import { AlertTriangle } from "@admin/components/icons";
import { Button, Label, Textarea } from "@admin/components/ui";
import { cn } from "@admin/lib/utils";
import type { ReleaseDocumentRef } from "@admin/types/releases";

import {
  REREADING_LOOK,
  REREADING_WORDS,
  rereadingAttributes,
} from "../review/rereading-busy";
import { useAnnouncedStepTaker } from "../review/step-announcement";
import { StepRefusalNote } from "../review/StepRefusalNote";

import type { ReadyProblem } from "./ready-to-publish";

/** The longest reason the publish route takes, as its body schema bounds it. */
const WITHOUT_REVIEW_REASON_MAX = 2000;

/**
 * What holds Publish, each with its fix or who can unblock it. Nothing where nothing does. A fix
 * is taken as the editor's header and side panel take a step (`useStepTaker`): a step that needs
 * a comment asks for it first, and a refusal is said here as well as in a toast.
 */
export function ReadyToPublish({
  document,
  problems,
  onStepTaken,
}: {
  document: ReleaseDocumentRef;
  problems: readonly ReadyProblem[];
  /** Told that a step listed here was taken. */
  onStepTaken: () => void;
}): JSX.Element | null {
  const headingId = useId();
  // Each step said to assistive technology as well as in a toast.
  const taker = useAnnouncedStepTaker(document);
  if (problems.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 rounded-md border border-border p-3"
    >
      <h3 id={headingId} className="text-sm font-medium text-foreground">
        Ready to publish?
      </h3>
      <ul className="space-y-2">
        {problems.map(problem => (
          <li key={problem.key} className="flex items-start gap-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-foreground">{problem.text}</p>
              {problem.waitingFor === undefined ? null : (
                <p className="text-muted-foreground">
                  Waiting for {problem.waitingFor}
                </p>
              )}
              {problem.fix === undefined ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={cn(
                    "h-7 px-2 text-xs",
                    taker.rereading && REREADING_LOOK
                  )}
                  disabled={taker.pending || problem.fix.part.version === null}
                  // Busy while the review is read again: the step is sent
                  // with the parts as the read leaves them, never before.
                  {...rereadingAttributes(taker.rereading)}
                  onClick={() => {
                    if (taker.rereading) return;
                    const fix = problem.fix;
                    if (fix === undefined) return;
                    void taker.take(fix.step, [fix.part]).then(outcome => {
                      if (outcome.ok) onStepTaken();
                    });
                  }}
                >
                  <span className={cn(taker.rereading && REREADING_WORDS)}>
                    {problem.fix.step.label}
                  </span>
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <StepRefusalNote refusal={taker.refusal} onDismiss={taker.clearRefusal} />
      {taker.dialog}
    </section>
  );
}

/**
 * The reason a person gives to publish past the workflow: required, and sent trimmed, as the
 * route requires it (1 to 2000 characters once trimmed).
 */
export function WithoutReviewReason({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}): JSX.Element {
  const fieldId = useId();
  // Asked for in place of the button that asked for it, which is gone: focus
  // moves to the reason, so the keyboard is where the next thing to do is.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <div className="space-y-2">
      <Label htmlFor={fieldId}>Reason</Label>
      <p className="text-sm text-muted-foreground">
        Publishing without review skips the approval this document waits for.
        Say why; the reason is kept with the publish.
      </p>
      <Textarea
        ref={field}
        id={fieldId}
        value={value}
        maxLength={WITHOUT_REVIEW_REASON_MAX}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}
