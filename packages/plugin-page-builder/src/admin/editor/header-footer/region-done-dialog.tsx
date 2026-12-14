"use client";

/**
 * The two questions header editing asks: Done's, when the header holds
 * changes not saved ("Publish your header changes?" with "Publish to N
 * pages" as the main answer, "Save draft" and a quiet "Discard"), and a
 * publish's, which confirms how far it reaches ("Publish the header to N
 * pages?").
 *
 * Someone who may not publish components is offered no publish: Done then
 * asks with "Save draft" as the main answer and "Discard".
 *
 * Keeping on editing is the dialog's own cancel, its close button (named
 * "Keep editing"), so it takes the first focus and Escape answers it:
 * nothing is published, saved or thrown away by a key pressed without
 * reading.
 *
 * @module admin/editor/header-footer/region-done-dialog
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";
import {
  publishButtonView,
  saveButtonView,
  type DocumentLifecycle,
  type DocumentSaveState,
  type PublishButtonView,
  type SaveButtonView,
} from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@nextlyhq/ui";
import { Check, Loader2, TriangleAlert, X } from "lucide-react";
import type { JSX } from "react";

import {
  DISCARD,
  doneQuestion,
  KEEP_EDITING,
  liveMatchesWords,
  publishLabel,
  publishQuestion,
  publishToLabel,
  PUBLISHED,
  PUBLISHING,
  SAVE_DRAFT,
  type RegionReach,
} from "./region-editing-words";

/** An answer to Done's question. */
export type DoneAnswer = "publish" | "save" | "discard" | "keep";

/** What both dialogs say of the region and its reach. */
interface RegionQuestion {
  readonly area: RegionArea;
  readonly reach: RegionReach;
  /** An answer is being carried out: every choice waits for it. */
  readonly busy: boolean;
}

/** Why the description says what it says: what each choice leaves. */
function doneDescription(area: RegionArea, mayPublish: boolean): string {
  const word = area === "header" ? "header" : "footer";
  return mayPublish
    ? `Publishing changes the ${word} on every page that shows it. A draft is kept for later, and visitors see the ${word} as it was.`
    : `A draft is kept for someone who can publish, and visitors see the ${word} as it was.`;
}

/** Done's question, shown while `open`. */
export function RegionDoneDialog({
  open,
  area,
  reach,
  busy,
  mayPublish,
  draftable,
  onAnswer,
}: RegionQuestion & {
  open: boolean;
  /** Whether the person may publish components: else no publish is offered. */
  mayPublish: boolean;
  /** Whether a draft can be saved without changing what is live. */
  draftable: boolean;
  onAnswer: (answer: DoneAnswer) => void;
}): JSX.Element {
  return (
    <AlertDialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onAnswer("keep");
      }}
    >
      <AlertDialogContent
        // The builder's tokens: the quiet answers' colour reads them.
        className="nx-builder-tokens"
        data-region-done={area}
      >
        {/* Keep editing, the dialog's cancel: first in the tree, so it takes
            the first focus, and drawn as the corner's close button. */}
        <AlertDialogCancel
          className="nx-pb-hf-question__close"
          aria-label={KEEP_EDITING}
          title={KEEP_EDITING}
          disabled={busy}
        >
          <X className="nx-pb-setting__icon" aria-hidden="true" />
        </AlertDialogCancel>
        <AlertDialogHeader className="nx-pb-hf-question__header nx-pb-hf-question__header--beside-close">
          <AlertDialogTitle>{doneQuestion(area)}</AlertDialogTitle>
          <AlertDialogDescription>
            {doneDescription(area, mayPublish)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* One row where the three fit, the main answer last and Discard
            set apart on the left; stacked full-width, the main answer on
            top, where they don't. Labels may wrap rather than overflow. */}
        <AlertDialogFooter
          className="nx-pb-hf-question__answers"
          data-region-done-answers=""
        >
          <Button
            type="button"
            variant="ghost"
            className="nx-pb-hf-question__answer nx-pb-hf-question__discard"
            data-answer="quiet"
            disabled={busy}
            onClick={() => onAnswer("discard")}
          >
            {DISCARD}
          </Button>
          {draftable ? (
            <Button
              type="button"
              variant={mayPublish ? "outline" : "default"}
              className="nx-pb-hf-question__answer"
              data-answer={mayPublish ? "secondary" : "main"}
              disabled={busy}
              onClick={() => onAnswer("save")}
            >
              {SAVE_DRAFT}
            </Button>
          ) : null}
          {mayPublish ? (
            <Button
              type="button"
              className="nx-pb-hf-question__answer"
              data-answer="main"
              disabled={busy}
              onClick={() => onAnswer("publish")}
            >
              {publishToLabel(reach)}
            </Button>
          ) : null}
          {/* Neither a draft nor a publish can be made: Keep editing is the
              main answer in words, so the quiet Discard is never the only
              thing offered beside the corner's close button. */}
          {!draftable && !mayPublish ? (
            <Button
              type="button"
              className="nx-pb-hf-question__answer"
              data-answer="main"
              disabled={busy}
              onClick={() => onAnswer("keep")}
            >
              {KEEP_EDITING}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A publish's question, shown while `open`. */
export function RegionPublishDialog({
  open,
  area,
  reach,
  busy,
  onPublish,
  onCancel,
}: RegionQuestion & {
  open: boolean;
  onPublish: () => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <AlertDialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialogContent
        className="nx-pb-hf-question--narrow"
        data-region-publish={area}
      >
        <AlertDialogHeader className="nx-pb-hf-question__header">
          <AlertDialogTitle>{publishQuestion(area, reach)}</AlertDialogTitle>
          <AlertDialogDescription>
            {`Visitors see the new ${area === "header" ? "header" : "footer"} on every page that shows it as soon as it is published.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="nx-pb-hf-question__footer">
          <AlertDialogCancel
            className="nx-pb-hf-question__cancel"
            disabled={busy}
          >
            Cancel
          </AlertDialogCancel>
          <Button type="button" disabled={busy} onClick={onPublish}>
            {publishLabel(area)}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What the top bar's Save and Publish act on and say for the region. */
export interface RegionBar {
  readonly area: RegionArea;
  /** Save's words while there is work to save: "Save header". */
  readonly saveLabel: string;
  /** Publish's words while the live region is behind: "Publish header". */
  readonly publishLabel: string;
  readonly mayPublish: boolean;
  readonly draftable: boolean;
  readonly dirty: boolean;
  readonly busy: boolean;
  /**
   * Where saving the region stands, as a document's save state says it:
   * saving, failed with its reason, or saved with when. Decided where the
   * region is stored (`regionStanding`), and only drawn here.
   */
  readonly saveState: DocumentSaveState;
  /** Whether a publish of the region is under way. */
  readonly publishing: boolean;
  /**
   * The region's lifecycle, as a document's: whether a version is live and
   * whether saved changes wait beside it. Publish's state is read from it.
   */
  readonly lifecycle: DocumentLifecycle;
  readonly save: () => void;
  readonly publish: () => void;
}

/**
 * Save's state, by the rule a document's own Save follows (first match
 * wins: saving, a failed save, unsaved work, saved), so the region's Save
 * and the page's can't say different things of the same situation. The
 * region has no last-visit recovery and no writes it depends on.
 */
function regionSaveView(bar: RegionBar): SaveButtonView {
  const { saveState } = bar;
  return saveButtonView({
    saveState,
    storingAction: saveState.kind === "saving" ? "save" : null,
    failedAction: saveState.kind === "failed" ? "save" : null,
    dirty: bar.dirty,
    writesPending: false,
    writeFailure: null,
    pendingRecovery: false,
    savedAt: saveState.kind === "saved" ? saveState.at : null,
  });
}

/**
 * Publish's state, by the rule a document's own Publish follows, so the
 * region's Publish and the page's can't say different things of the same
 * situation. Only the words are the region's own: every state that asks
 * for a publish reads "Publish header". A region is never scheduled.
 */
function regionPublishView(bar: RegionBar): PublishButtonView {
  return publishButtonView({
    lifecycle: bar.lifecycle,
    dirty: bar.dirty,
    storingAction: bar.publishing ? "publish" : null,
    scheduled: null,
  });
}

/** A button's tooltip, opened by pointer and by keyboard focus alike. */
function WithTooltip({
  tooltip,
  children,
}: {
  tooltip: string | null;
  children: JSX.Element;
}): JSX.Element {
  // The same elements around the button in every state, with or without
  // words to show: a button moved in the tree is a new one, and the focus a
  // keyboard press left on it would be lost as its state changes. Uncontrolled
  // throughout, with only the words left out, so opening follows the pointer
  // and focus as they move.
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        {tooltip === null ? null : (
          <TooltipContent side="bottom" align="end">
            <p>{tooltip}</p>
          </TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
  );
}

/** The mark before Save's words: a spinner, a warning or a tick. */
function SaveMark({ view }: { view: SaveButtonView }): JSX.Element | null {
  switch (view.kind) {
    case "saving":
      return (
        <Loader2
          className="nx-pb-setting__icon nx-pb-setting__icon--small nx-pb-setting__icon--working"
          aria-hidden="true"
        />
      );
    case "retry":
      return (
        <TriangleAlert
          className="nx-pb-setting__icon nx-pb-setting__icon--small nx-pb-region-save__retry"
          aria-hidden="true"
        />
      );
    case "saved":
      return (
        <Check
          className="nx-pb-setting__icon nx-pb-setting__icon--small"
          aria-hidden="true"
        />
      );
    default:
      return null;
  }
}

/**
 * The top bar's Save and Publish while a header or footer is edited in
 * place, acting on it and never on the page, whose own Save waits until
 * Done. Each says the region's state on its own button, as a page's do:
 * Save reads "Save header", "Saving…", "Retry save" or a quiet "✓ Saved"
 * (when, in its tooltip); Publish reads "Publish header", "Publishing…" or
 * a quiet "Published" once the live region matches, which still publishes.
 * Inert states stay focusable. Publish is offered only to someone who may
 * publish components, and asks how far it reaches first.
 */
export function RegionSaveAndPublish({ bar }: { bar: RegionBar }): JSX.Element {
  const save = regionSaveView(bar);
  const saveActs = (save.kind === "save" || save.kind === "retry") && !bar.busy;
  const saveQuiet = save.kind === "saved" || save.kind === "saving";
  const publish = regionPublishView(bar);
  // Published is quiet but still publishes: a region's publish also writes
  // the page's settings on its parts and offers the parts not live yet,
  // which its own version being live says nothing of.
  const publishActs = publish.kind !== "publishing" && !bar.busy;
  const publishQuiet = publish.kind === "published";
  return (
    <div
      className="nx-pb-region-save"
      role="group"
      aria-label={bar.area === "header" ? "Site header" : "Site footer"}
      data-region-save={bar.area}
    >
      {bar.draftable ? (
        <WithTooltip tooltip={"tooltip" in save ? save.tooltip : null}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-action="save"
            data-state-kind={save.kind}
            aria-disabled={saveActs ? undefined : true}
            aria-busy={save.kind === "saving" ? true : undefined}
            // Inert states keep their Tab place (`aria-disabled`) and don't
            // brighten on hover; a quiet one, with nothing to do, has no fill.
            className={`nx-pb-region-save__button${saveQuiet ? " nx-pb-region-save__button--quiet" : ""}`}
            onClick={event => {
              if (!saveActs) {
                event.preventDefault();
                return;
              }
              bar.save();
            }}
          >
            <SaveMark view={save} />
            {save.kind === "save" ? bar.saveLabel : save.label}
          </Button>
        </WithTooltip>
      ) : null}
      {bar.mayPublish ? (
        <WithTooltip tooltip={publishQuiet ? liveMatchesWords(bar.area) : null}>
          <Button
            type="button"
            size="sm"
            variant={publishQuiet ? "outline" : "default"}
            data-action="publish"
            data-state-kind={publish.kind}
            aria-disabled={publishActs ? undefined : true}
            aria-busy={publish.kind === "publishing" ? true : undefined}
            // Inert states keep their Tab place (`aria-disabled`) and don't
            // brighten on hover; a quiet one, with nothing to do, has no fill.
            className={`nx-pb-region-save__button${publishQuiet ? " nx-pb-region-save__button--quiet" : ""}`}
            onClick={event => {
              if (!publishActs) {
                event.preventDefault();
                return;
              }
              bar.publish();
            }}
          >
            {publish.kind === "publishing" ? (
              <Loader2
                className="nx-pb-setting__icon nx-pb-setting__icon--small nx-pb-setting__icon--working"
                aria-hidden="true"
              />
            ) : null}
            {publish.kind === "publishing"
              ? PUBLISHING
              : publish.kind === "published"
                ? PUBLISHED
                : bar.publishLabel}
          </Button>
        </WithTooltip>
      ) : null}
    </div>
  );
}
