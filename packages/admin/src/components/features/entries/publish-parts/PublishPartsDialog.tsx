"use client";

/**
 * "Choose what to publish": the languages of a document, and separately its shared fields, each a
 * choice of its own, with what each will do said beside it before anything goes live. The same
 * dialog opens from the editor's Publish, where publishing changes more than the language on
 * screen, and takes down the parts a person chooses.
 *
 * Opens with the choice it is given: from the editor, the language being edited, and the shared
 * fields when they hold unpublished changes. Every change of choice asks the server to describe
 * the request again, so the sentences are the server's, not a guess. A publish also asks what
 * publishing every language would do, which is what the parts not chosen say and which parts have
 * anything to publish: one that has nothing is not offered, and neither described nor sent. The
 * confirm waits for the description of the parts as chosen, so nothing undescribed is sent. A
 * refusal is shown beside each part it names; the request changes nothing until every chosen part
 * may go.
 *
 * @experimental Until publishing per language is complete.
 *
 * @module components/features/entries/publish-parts/PublishPartsDialog
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";

import { AlertTriangle, Loader2 } from "@admin/components/icons";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
} from "@admin/components/ui";
import {
  useDescribePartsAgain,
  usePublishParts,
  usePublishPartsDescription,
  type PartsRequest,
  type PartsTarget,
} from "@admin/hooks/queries/usePublishParts";
import {
  apiErrorMessage,
  validationIssues,
  type ValidationIssue,
} from "@admin/lib/api/parseApiError";
import {
  refusedAsChangedSince,
  staleVersionOf,
} from "@admin/lib/document-version";
import type { ShownCopy } from "@admin/lib/document-version";
import type {
  PartMarks,
  PartsDescribedFrom,
  PartsLanguageOutcome,
  PublishPartsDirection,
  PublishPartsResult,
} from "@admin/services/publishParts";
import type { ReleaseDocumentRef } from "@admin/types/releases";
import type { PartReview } from "@admin/types/workflows";

import { useReturnFocusOnClose } from "../../releases/dialog-opener";
import type { LanguageLabel } from "../publishAllOutcomes";
import {
  DISCARD_SHARED_CHANGES,
  sharedEditsPendingMessage,
  type SharedDiscardOffer,
} from "../shared-changes/shared-changes-copy";

import { changedSinceDescribed, sameMarks } from "./described-changes";
import type { TranslationOverview } from "./out-of-date";
import {
  movedParts,
  offeredChoice,
  publishChoices,
  type PublishChoiceRow,
} from "./publish-choices";
import {
  choosesAnything,
  partsOutcomeSentence,
  refusalsByPart,
  sameParts,
  sharedSentence,
  SHARED_PATH,
  withLanguage,
  type PartsChoice,
} from "./publish-parts-choice";
import {
  usePartsSections,
  type PublishPartsChosen,
} from "./publish-parts-sections";
import {
  describedPastReview,
  readyProblems,
  refusedForApprovalAlone,
  type ReadyProblem,
} from "./ready-to-publish";
import { ReadyToPublish, WithoutReviewReason } from "./ReadyToPublish";
import { usePredictedOutOfDate } from "./usePredictedOutOfDate";

/**
 * The workflow governing the document, as the dialog reads it: its review state part by part,
 * and whether this person may publish past it. Absent where no workflow is attached.
 */
export interface PublishReview {
  document: ReleaseDocumentRef;
  parts: readonly PartReview[];
  /** Whether the person may publish past the workflow, as the server judges it. */
  mayPublishWithoutReview: boolean;
}

/** What opens the dialog to publish: its own row on the menu, or the editor's Publish. */
export type PartsDialogOpener = "menu" | "publish";

export interface PublishPartsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: PartsTarget;
  direction: PublishPartsDirection;
  /** The site's languages, in order; none where the document is not translated. */
  languages: readonly string[];
  labelOf: LanguageLabel;
  /** The choice the dialog opens with. */
  initialChoice: PartsChoice;
  /** The language on screen. */
  currentLocale?: string;
  /** Whether the shared fields hold changes nobody has published; none where absent. */
  sharedPending?: boolean;
  /** What opened it to publish; the menu where absent. */
  openedBy?: PartsDialogOpener;
  /** The document's translation overview, where the person may read it. */
  overview?: TranslationOverview;
  /** The editor's copy, so a part changed since it was read is refused. */
  shown?: () => ShownCopy | undefined;
  /** Told what was done, once it is done. */
  onDone?: (summary: string) => void;
  /** Told, once a publish is done, which languages the server says went live. */
  onPublished?: (result: { published: readonly string[] }) => void;
  /** The workflow governing the document, where one is attached. */
  review?: PublishReview;
  /**
   * Whether the dialog opens asking the reason to publish without review, as
   * it does when opened from "Publish without review…" on the main button's
   * menu, rather than at the choice of parts.
   */
  asksReason?: boolean;
  /**
   * Offer to discard the language's shared changes when the server refuses
   * to publish it without them: the way to publish the language alone. The
   * dialog closes first, and the editor asks before discarding.
   */
  onDiscardSharedChanges?: () => void;
  /**
   * What the editor offers for those changes, as its status line does: the
   * discard, or why it waits (unsaved edits). Absent where it offers none,
   * so the dialog offers none either rather than a button that only closes.
   */
  sharedDiscardOffer?: SharedDiscardOffer;
  /**
   * A field of the document by its label, for refusals that name fields.
   * Absent, a refusal over shared changes names no field.
   */
  fieldLabelOf?: (name: string) => string;
}

/** The request that asks what publishing every language would do. */
const EVERY_LANGUAGE_REQUEST: PartsRequest = { locales: "all" };

/** The code of a publish refused because a chosen language's change also edits shared fields. */
const SHARED_EDITS_PENDING = "SHARED_EDITS_PENDING";

/** The editor header's main button, on the page while the dialog is open. */
const MAIN_BUTTON = '[data-primary="true"]';

const DESCRIPTION: Record<PublishPartsDirection, string> = {
  publish:
    "Each language, and the fields every language shares, is a choice of its own.",
  unpublish:
    "Take down the languages you choose, or the whole document with every language and the shared fields.",
};

/** Said in place of the choice of parts where the document is not translated. */
const WHOLE_DESCRIPTION = "What goes live, and what stays waiting.";

function titleOf(
  direction: PublishPartsDirection,
  openedBy: PartsDialogOpener | undefined
): string {
  if (direction === "unpublish") return "Choose what to unpublish";
  return openedBy === "publish" ? "Publish changes" : "Choose what to publish";
}

/** What is said under the title: of the choice there is, or that there is none. */
function descriptionOf(
  direction: PublishPartsDirection,
  translated: boolean
): string {
  return translated || direction === "unpublish"
    ? DESCRIPTION[direction]
    : WHOLE_DESCRIPTION;
}

/** What the confirm says: "selected" wherever there are languages to select. */
function confirmLabelOf(
  direction: PublishPartsDirection,
  translated: boolean
): string {
  if (direction === "unpublish") return "Unpublish";
  return translated ? "Publish selected" : "Publish";
}

/** The sentence after the move, from what the server reports it did. */
function doneSummary(
  direction: PublishPartsDirection,
  languages: readonly PartsLanguageOutcome[],
  shared: boolean,
  labelOf: LanguageLabel
): string {
  const parts = [
    ...languages.map(language => labelOf(language.locale)),
    ...(shared ? ["the shared fields"] : []),
  ];
  const verb = direction === "publish" ? "Published" : "Unpublished";
  return parts.length === 0 ? `${verb}.` : `${verb} ${parts.join(", ")}.`;
}

/** The languages of `answer` with one of `outcomes`. */
function languagesWith(
  answer: PublishPartsResult | undefined,
  ...outcomes: readonly PartsLanguageOutcome["outcome"][]
): string[] {
  return (answer?.languages ?? [])
    .filter(language => outcomes.includes(language.outcome))
    .map(language => language.locale);
}

/** A query's answer, or none once the latest ask of it failed. */
function answerOf(query: {
  isError: boolean;
  data: PublishPartsResult | undefined;
}): PublishPartsResult | undefined {
  return query.isError ? undefined : query.data;
}

/** Whether `error` is an `AbortError`: a step the person called off. */
function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/** Whether the server refuses to publish a chosen language without the shared fields. */
/**
 * The admin's own sentence for a language refused over its shared changes,
 * from what the refusal names (its language and the fields, by name), never
 * the server's: that one spells fields and flags as the API does.
 */
function sharedEditsSaid(
  labelOf: LanguageLabel,
  fieldLabelOf: ((name: string) => string) | undefined
): (issue: ValidationIssue) => string | undefined {
  return issue => {
    if (issue.code !== SHARED_EDITS_PENDING) return undefined;
    const names = (issue.path ?? "")
      .split(",")
      .map(name => name.trim())
      .filter(name => name !== "");
    return sharedEditsPendingMessage({
      language: issue.locale === undefined ? undefined : labelOf(issue.locale),
      fields: fieldLabelOf === undefined ? [] : names.map(fieldLabelOf),
    });
  };
}

function needsShared(refusal: unknown): boolean {
  return validationIssues(refusal).some(
    issue => issue.code === SHARED_EDITS_PENDING
  );
}

/** The parts as chosen, and as the server describes them. */
interface DescribedParts {
  /** What is described and sent: the choice, less what is not offered. */
  request: PartsChoice;
  chosenAnswer: PublishPartsResult | undefined;
  everyLanguageAnswer: PublishPartsResult | undefined;
  /** Whether the shared fields hold changes, as the editor's read or the server says. */
  sharedPending: boolean;
  /** What publishing every language does is being asked, so the request may yet shrink. */
  settling: boolean;
  /** Either description is being asked. */
  checking: boolean;
  /** The server has described the request as it stands: neither asking, refused nor failed. */
  described: boolean;
  /**
   * The server has described the request, or refused it for want of approval alone, which
   * publishing without review goes past.
   */
  describedPastReview: boolean;
  /** Why the server refuses the request, if it does. */
  error: Error | null;
  /**
   * What the description of the request was made from: its own, or, where it was refused for
   * want of approval alone, what the refusal says it was made from.
   */
  from: PartsDescribedFrom | undefined;
}

/** Whether what publishing every language would do is asked: for a publish among languages. */
function asksOfEveryLanguage({
  open,
  direction,
  languages,
}: Pick<PublishPartsDialogProps, "open" | "direction" | "languages">): boolean {
  return open && direction === "publish" && languages.length > 0;
}

/** Whether a query asked has no answer yet, or is asking again. */
function beingAsked(query: { isPending: boolean; isFetching: boolean }) {
  return query.isPending || query.isFetching;
}

/**
 * The request the choice makes, and what the server says of it. For a publish, what publishing
 * every language does is asked first, since it says which parts have anything to publish; where
 * that is refused or fails, every part is offered and the server judges the request itself.
 */
function useDescribedParts({
  open,
  target,
  direction,
  languages,
  choice,
  sharedPending,
}: {
  open: boolean;
  target: PartsTarget;
  direction: PublishPartsDirection;
  languages: readonly string[];
  choice: PartsChoice;
  sharedPending: boolean | undefined;
}): DescribedParts {
  const publishing = direction === "publish";
  const asksEvery = asksOfEveryLanguage({ open, direction, languages });
  const every = usePublishPartsDescription({
    target,
    direction,
    request: EVERY_LANGUAGE_REQUEST,
    enabled: asksEvery,
  });
  const settling = asksEvery && beingAsked(every);
  // Where a language's change holds the shared values too (kept whole), the editor's read says so
  // (`_sharedChangesPending` beside `_sharedChangesKeptWhole`), which arrives as `sharedPending`
  // and chooses them, since the language is refused without them. Where the read did not say so
  // (a change saved since it, or a server that does not tell), the server's refusal of the
  // language without them does; from then on they are a choice to make for as long as the dialog
  // is open.
  const [editsShared, setEditsShared] = useState(false);
  const known = {
    languages,
    everyLanguageAnswer: answerOf(every),
    sharedPending: sharedPending === true || editsShared,
  };
  const request = publishing ? offeredChoice(choice, known) : choice;
  const description = usePublishPartsDescription({
    target,
    direction,
    request,
    enabled: open && !settling,
  });
  if (!editsShared && needsShared(description.error)) setEditsShared(true);
  const answered = !settling && !beingAsked(description);
  return {
    request,
    chosenAnswer: answerOf(description),
    everyLanguageAnswer: known.everyLanguageAnswer,
    sharedPending: known.sharedPending,
    settling,
    checking: settling || description.isFetching,
    described: answered && !description.isError,
    describedPastReview:
      answered &&
      (!description.isError || refusedForApprovalAlone(description.error)),
    error: description.error,
    from: answerOf(description) ?? describedPastReview(description.error),
  };
}

/** The rows of an unpublish: what each chosen part does, in the server's words. */
function unpublishRows(args: {
  languages: readonly string[];
  labelOf: LanguageLabel;
  choice: PartsChoice;
  answer: PublishPartsResult | undefined;
}): PublishChoiceRow[] {
  const outcomes = new Map(
    (args.answer?.languages ?? []).map(language => [language.locale, language])
  );
  const languageRows = args.languages.map((locale): PublishChoiceRow => {
    const chosen = args.choice.locales.includes(locale);
    const outcome = chosen ? outcomes.get(locale) : undefined;
    return {
      part: locale,
      label: args.labelOf(locale),
      current: false,
      chosen,
      offered: true,
      says: outcome && partsOutcomeSentence(outcome, args.labelOf),
    };
  });
  return [
    ...languageRows,
    {
      part: SHARED_PATH,
      label: "Shared fields",
      current: false,
      chosen: args.choice.shared,
      offered: true,
      says: args.answer && sharedSentence("unpublish", args.answer.shared),
    },
  ];
}

/** The rows as drawn, and the lines after them: what a publish lists, or an unpublish. */
function useDrawnParts({
  open,
  target,
  direction,
  languages,
  labelOf,
  currentLocale,
  choice,
  overview,
  parts,
}: Pick<
  PublishPartsDialogProps,
  | "open"
  | "target"
  | "direction"
  | "languages"
  | "labelOf"
  | "currentLocale"
  | "overview"
> & { choice: PartsChoice; parts: DescribedParts }): {
  rows: readonly PublishChoiceRow[];
  facts: readonly string[];
} {
  const changing = languagesWith(
    parts.chosenAnswer ?? parts.everyLanguageAnswer,
    "goes-live-with-pending-change"
  );
  const outOfDate = usePredictedOutOfDate({
    target,
    languages,
    chosen: parts.request.locales.filter(locale => changing.includes(locale)),
    overview,
    enabled: open && direction === "publish",
  });
  if (direction === "unpublish") {
    const answer = parts.chosenAnswer;
    return {
      rows: unpublishRows({ languages, labelOf, choice, answer }),
      facts: [],
    };
  }
  return publishChoices({
    languages,
    labelOf,
    // Which language is on screen is worth saying only among others.
    currentLocale: languages.length > 1 ? currentLocale : undefined,
    choice,
    chosenAnswer: parts.chosenAnswer,
    everyLanguageAnswer: parts.everyLanguageAnswer,
    sharedPending: parts.sharedPending,
    waiting: parts.from?.waiting,
    outOfDate,
  });
}

/**
 * Publishing or unpublishing the request, and telling whoever asked to be told. A refusal is of
 * the parts chosen when it was made: chosen otherwise, they are not refused until they are sent.
 */
function usePartsMove({
  target,
  direction,
  labelOf,
  shown,
  onDone,
  onPublished,
  onOpenChange,
  onRefused,
  before,
  choice,
  request,
  moved,
  parts,
  confirming,
}: Pick<
  PublishPartsDialogProps,
  | "target"
  | "direction"
  | "labelOf"
  | "shown"
  | "onDone"
  | "onPublished"
  | "onOpenChange"
> & {
  onRefused: () => void;
  /**
   * The steps the dialog's sections give (`useBeforePublishParts`), run with
   * the parts as sent before a publish moves them.
   */
  before: (chosen: PublishPartsChosen, signal: AbortSignal) => Promise<void>;
  /** The parts as the person chose them. */
  choice: PartsChoice;
  /** What is sent: the choice, less what is not offered. */
  request: PartsChoice;
  /** What goes live: what is sent, and the shared fields a first publish takes with it. */
  moved: PartsChoice;
  /** The confirm under way, aborted when the dialog closes: it then sends nothing. */
  confirming: RefObject<AbortController | null>;
  /** The parts as the server describes them, and so what is sent was made of. */
  parts: DescribedParts;
}): {
  confirm: (withoutReview?: string) => Promise<void>;
  pending: boolean;
  error: Error | null;
  /** The marks of the description a refused move was made of, where it had one. */
  refusedMarks: PartMarks | undefined;
  /** The last refusal no longer holds the parts it was of. */
  forgetRefusal: () => void;
} {
  const move = usePublishParts({ target, direction, shown });
  const [refused, setRefused] = useState<{
    choice: PartsChoice;
    marks: PartMarks | undefined;
  } | null>(null);
  // What a section's step refused the publish with, and whether the steps
  // are running: the confirm is held while they do.
  const [stepRefusal, setStepRefusal] = useState<Error | null>(null);
  const [stepping, setStepping] = useState(false);
  /**
   * The sections' steps, before a publish: true to go on. A step called off
   * keeps the dialog open with nothing published and nothing said, as the
   * person's own answer; one that fails says why, in the dialog.
   */
  const stepsLetPublish = async (signal: AbortSignal): Promise<boolean> => {
    if (direction !== "publish") return true;
    setStepRefusal(null);
    setStepping(true);
    try {
      await before({ locales: moved.locales, shared: moved.shared }, signal);
      return true;
    } catch (error) {
      if (!isAbort(error)) {
        setStepRefusal(
          error instanceof Error ? error : new Error(String(error))
        );
      }
      return false;
    } finally {
      setStepping(false);
    }
  };
  const confirm = async (withoutReview?: string): Promise<void> => {
    const controller = new AbortController();
    confirming.current?.abort();
    confirming.current = controller;
    if (!(await stepsLetPublish(controller.signal))) return;
    // Closed while the steps ran: the person called it off before anything
    // was sent.
    if (controller.signal.aborted) return;
    // As they were when the person confirmed them, past a review the server refuses to describe
    // too: it says what it described them from.
    // A server that said neither leaves what publishing every language was described from.
    const made = parts.from;
    const described = made?._rev ?? parts.everyLanguageAnswer?._rev;
    try {
      const done = await move.mutateAsync({
        ...request,
        ...(described === undefined ? {} : { described }),
        ...(withoutReview === undefined
          ? {}
          : { withoutReview: { reason: withoutReview } }),
      });
      onDone?.(
        doneSummary(
          direction,
          done.languages,
          done.shared.changes || done.shared.added,
          labelOf
        )
      );
      if (direction === "publish") {
        onPublished?.({
          published: languagesWith(
            done,
            "goes-live",
            "goes-live-with-pending-change"
          ),
        });
      }
      onOpenChange(false);
    } catch {
      // Shown in the dialog beside the parts it names; the dialog stays open, back on the parts.
      setRefused({ choice, marks: made?.marks });
      onRefused();
    }
  };
  const ofThisChoice = refused !== null && sameParts(refused.choice, choice);
  return {
    confirm,
    pending: move.isPending || stepping,
    error: stepRefusal ?? (ofThisChoice ? move.error : null),
    refusedMarks: ofThisChoice ? refused.marks : undefined,
    forgetRefusal: () => {
      setRefused(null);
      setStepRefusal(null);
    },
  };
}

/** What holds Publish where a workflow governs the document, each with its fix. */
function problemsOf(
  review: PublishReview | undefined,
  direction: PublishPartsDirection,
  args: Omit<Parameters<typeof readyProblems>[0], "parts">
): ReadyProblem[] {
  if (review === undefined || direction !== "publish") return [];
  return readyProblems({ ...args, parts: review.parts });
}

/** Offered only to a person who may, and only while a chosen part waits for approval. */
function offersPublishingWithoutReview(
  review: PublishReview | undefined,
  problems: readonly ReadyProblem[]
): boolean {
  return (
    review?.mayPublishWithoutReview === true &&
    problems.some(problem => problem.unapproved)
  );
}

/**
 * The refusals naming no part: a field "Ready to publish?" lists is said there, and not again
 * here, and a failure that gives no reasons is said in its own words.
 */
function generalRefusals(
  refusal: Error | null,
  refused: ReadonlyMap<string, readonly string[]>,
  problems: readonly ReadyProblem[]
): string[] {
  const unexplained = refused.size === 0 && !refusedAsChangedSince(refusal);
  if (refusal !== null && unexplained) {
    return [apiErrorMessage(refusal, "This could not be done.")];
  }
  return (refused.get("") ?? []).filter(
    message => !problems.some(problem => problem.text === message)
  );
}

/** A refusal because the document changed, where what changed is not known. */
const CHANGED_SINCE_OPENED =
  "This document changed since you opened it. Review the latest version, then try again.";

/**
 * What a move refused because the document changed says: what changed, once the parts are described
 * as they are now and a mark of one differs from the description the move was made of, or the
 * server itself refused it; null for any other refusal.
 */
function changedSentence(
  refusal: Error | null,
  {
    before,
    parts,
    direction,
    labelOf,
  }: {
    before: PartMarks | undefined;
    parts: DescribedParts;
    direction: PublishPartsDirection;
    labelOf: LanguageLabel;
  }
): string | null {
  if (refusal === null || !refusedAsChangedSince(refusal)) return null;
  // Said once the parts are described as they are now.
  if (parts.checking) return null;
  const now = parts.describedPastReview ? parts.from?.marks : undefined;
  return before !== undefined &&
    now !== undefined &&
    movedSinceDescribed(refusal, before, now)
    ? changedSinceDescribed({ before, now, direction, labelOf })
    : CHANGED_SINCE_OPENED;
}

/**
 * Whether what refused a move changed since the parts were described. A move held back from the
 * editor's copy where nothing did was held by a change made before they were described, after the
 * editor opened the document.
 */
function movedSinceDescribed(
  refusal: Error,
  before: PartMarks,
  now: PartMarks
): boolean {
  return staleVersionOf(refusal) !== undefined || !sameMarks(before, now);
}

/**
 * Focus that closing left on nothing, sent to the editor's main button: what opened the dialog
 * may have been held while it ran, and held controls cannot keep the focus.
 */
function focusMainButton(event: Event): void {
  if (document.activeElement !== document.body) return;
  const main = document.querySelector<HTMLElement>(MAIN_BUTTON);
  if (main === null) return;
  event.preventDefault();
  main.focus();
}

/**
 * The confirm under way, aborted on a close, when the dialog leaves the page,
 * and when the parts chosen change: a confirm still waiting on a section's
 * step, and the step, then know it was called off, made for the dialog and
 * the parts as they were.
 */
function useConfirming(
  open: boolean,
  choice: PartsChoice
): RefObject<AbortController | null> {
  const confirming = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) confirming.current?.abort();
  }, [open]);
  const chosenKey = `${choice.locales.join(",")}|${String(choice.shared)}`;
  useEffect(() => {
    confirming.current?.abort();
  }, [chosenKey]);
  useEffect(
    () => () => {
      confirming.current?.abort();
    },
    []
  );
  return confirming;
}

export function PublishPartsDialog(
  props: PublishPartsDialogProps
): JSX.Element {
  const { open, onOpenChange, direction, languages, labelOf, review } = props;
  const [choice, setChoice] = useState<PartsChoice>(props.initialChoice);
  // The reason being written to publish without review; null while not asked.
  const [reason, setReason] = useState<string | null>(
    props.asksReason === true ? "" : null
  );
  const returnFocus = useReturnFocusOnClose(open);
  const backFromReason = useFocusBackFromReason(reason, setReason);
  const translated = languages.length > 0;
  const parts = useDescribedParts({
    open,
    target: props.target,
    direction,
    languages,
    choice,
    sharedPending: props.sharedPending,
  });
  const { request } = parts;
  const { rows, facts } = useDrawnParts({ ...props, choice, parts });
  const describeAgain = useDescribePartsAgain(props.target);
  // What plugins add to a publish: drawn under the parts, and asked before
  // they go live.
  const sections = usePartsSections();
  // What goes live, a first publish's shared fields among it: what a section
  // is asked about, though the request leaves them to the server.
  const moved = movedParts(request, { languages, ...parts });
  const confirming = useConfirming(open, choice);
  const move = usePartsMove({
    ...props,
    choice,
    request,
    moved,
    confirming,
    parts,
    before: sections.before,
    onRefused: () => setReason(null),
  });
  // What the server refuses, by part: from the move when it was refused, else from the
  // description, which is refused for the same reasons the move would be.
  const refusal = move.error ?? parts.error;
  const refused = refusalsByPart(
    refusal,
    [...languages, SHARED_PATH],
    sharedEditsSaid(labelOf, props.fieldLabelOf)
  );
  // What holds Publish where a workflow governs the document, each with its fix. A field it
  // lists is said there, and not again among the general refusals.
  const problems = problemsOf(review, direction, {
    choice: moved,
    refusal,
    translated,
    labelOf,
  });
  const offersWithoutReview = offersPublishingWithoutReview(review, problems);
  const waits = whatMoveWaitsFor(request, move.pending, parts, problems);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-publish-parts-dialog=""
        onCloseAutoFocus={event => {
          returnFocus(event);
          focusMainButton(event);
        }}
      >
        <DialogHeader>
          <DialogTitle>{titleOf(direction, props.openedBy)}</DialogTitle>
          <DialogDescription>
            {descriptionOf(direction, translated)}
          </DialogDescription>
        </DialogHeader>

        <PartsToChoose
          rows={rows}
          translated={translated}
          refused={refused}
          onChoose={(part, chosen) =>
            setChoice(current => withPart(current, languages, part, chosen))
          }
        />
        <Facts facts={facts} />
        {direction === "publish"
          ? sections.draw({
              document: props.target,
              locales: moved.locales,
              shared: moved.shared,
            })
          : null}

        <ReviewOfParts
          review={review}
          problems={problems}
          reason={reason}
          onReason={setReason}
          pending={move.pending}
          onStepTaken={() => {
            // What the parts were refused for may be settled now: asked of the server again.
            move.forgetRefusal();
            describeAgain();
          }}
        />

        <Outcome
          checking={parts.checking}
          messages={generalRefusals(refusal, refused, problems)}
          changed={changedSentence(refusal, {
            before: move.refusedMarks,
            parts,
            direction,
            labelOf,
          })}
        />
        <DiscardSharedOffer
          refusal={refusal}
          onScreen={props.currentLocale}
          offer={props.sharedDiscardOffer}
          onDiscard={props.onDiscardSharedChanges}
          onClose={() => onOpenChange(false)}
        />

        <PartsFooter
          direction={direction}
          translated={translated}
          reason={reason}
          onReason={setReason}
          backFromReason={backFromReason}
          offersWithoutReview={offersWithoutReview}
          waits={waits}
          move={move}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** What the document's workflow says of the publish, and the reason written to go past it. */
function ReviewOfParts({
  review,
  problems,
  reason,
  onReason,
  pending,
  onStepTaken,
}: Pick<PublishPartsDialogProps, "review"> & {
  problems: readonly ReadyProblem[];
  reason: string | null;
  onReason: (reason: string) => void;
  pending: boolean;
  onStepTaken: () => void;
}): JSX.Element {
  return (
    <>
      {review === undefined ? null : (
        <ReadyToPublish
          document={review.document}
          problems={problems}
          onStepTaken={onStepTaken}
        />
      )}
      {reason === null ? null : (
        <WithoutReviewReason
          value={reason}
          onChange={onReason}
          disabled={pending}
        />
      )}
    </>
  );
}

/** `choice` with one part, a language or the shared fields, chosen or left. */
function withPart(
  choice: PartsChoice,
  languages: readonly string[],
  part: string,
  chosen: boolean
): PartsChoice {
  return part === SHARED_PATH
    ? { ...choice, shared: chosen }
    : withLanguage(choice, languages, part, chosen);
}

interface PartRowsProps {
  rows: readonly PublishChoiceRow[];
  translated: boolean;
  refused: ReadonlyMap<string, readonly string[]>;
  onChoose: (part: string, chosen: boolean) => void;
}

/** The choice of parts, named as one of languages where the document is translated. */
function PartsToChoose(props: PartRowsProps): JSX.Element {
  return (
    <fieldset className="space-y-3" aria-describedby={undefined}>
      {props.translated ? (
        <legend className="text-sm font-medium text-foreground">
          Languages
        </legend>
      ) : null}
      <PartRows {...props} />
    </fieldset>
  );
}

/** The parts, each a choice of its own, the shared fields last. */
function PartRows({
  rows,
  translated,
  refused,
  onChoose,
}: PartRowsProps): JSX.Element {
  const listId = useId();
  return (
    <ul className="space-y-2">
      {rows.map(row => (
        <PartRow
          key={row.part}
          id={`${listId}-${row.part}`}
          row={row}
          hint={
            translated && row.part === SHARED_PATH
              ? "The fields every language shares."
              : undefined
          }
          onChecked={chosen => onChoose(row.part, chosen)}
          refusals={refused.get(row.part) ?? []}
        />
      ))}
    </ul>
  );
}

/** One part: its checkbox, what it will do or why it is not offered, and why it is refused. */
function PartRow({
  id,
  row,
  hint,
  onChecked,
  refusals,
}: {
  id: string;
  row: PublishChoiceRow;
  hint: string | undefined;
  onChecked: (checked: boolean) => void;
  refusals: readonly string[];
}): JSX.Element {
  const hereId = `${id}-here`;
  const aboutId = `${id}-about`;
  return (
    <li className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={row.chosen}
        disabled={!row.offered}
        onCheckedChange={next => onChecked(next === true)}
        aria-describedby={row.current ? `${hereId} ${aboutId}` : aboutId}
        className="mt-0.5"
      />
      <div className="space-y-0.5">
        <div className="flex items-baseline gap-2">
          <Label htmlFor={id} className="font-medium text-foreground">
            {row.label}
          </Label>
          {row.current ? (
            <span id={hereId} className="text-xs text-muted-foreground">
              This page
            </span>
          ) : null}
        </div>
        <div id={aboutId} className="text-sm text-muted-foreground">
          {hint ? <p>{hint}</p> : null}
          {row.says ? <p>{row.says}</p> : null}
          {/* The danger text token: readable at 4.5:1 on the dialog in light and dark. */}
          {refusals.map(message => (
            <p key={message} className="text-danger-text">
              {message}
            </p>
          ))}
        </div>
      </div>
    </li>
  );
}

/** What the publish means beyond its parts: a line, or a list of them. */
function Facts({ facts }: { facts: readonly string[] }): JSX.Element | null {
  if (facts.length === 0) return null;
  if (facts.length === 1) {
    return <p className="text-sm text-muted-foreground">{facts[0]}</p>;
  }
  return (
    <ul className="space-y-1 text-sm text-muted-foreground">
      {facts.map(fact => (
        <li key={fact}>{fact}</li>
      ))}
    </ul>
  );
}

/**
 * Whether the refusal is over the shared changes of the language on screen:
 * the only language the editor's discard reaches. Kept whole, a publish of
 * another language chosen in the dialog can be refused over that language's
 * own changes, which a discard from this editor would not touch.
 */
function sharedEditsRefusedFor(
  refusal: unknown,
  language: string | undefined
): boolean {
  if (language === undefined) return false;
  return validationIssues(refusal).some(
    issue => issue.code === SHARED_EDITS_PENDING && issue.locale === language
  );
}

/**
 * The way to publish a language alone when it is refused over its shared
 * changes: discard them, which the editor asks before doing. Drawn only for
 * that refusal of the language on screen, and only as the editor offers it:
 * the action, or why it waits, in the words its status line uses.
 */
function DiscardSharedOffer({
  refusal,
  onScreen,
  offer,
  onDiscard,
  onClose,
}: {
  refusal: unknown;
  /** The language on screen, whose shared changes the editor's discard reaches. */
  onScreen: string | undefined;
  offer: SharedDiscardOffer | undefined;
  onDiscard: (() => void) | undefined;
  onClose: () => void;
}): JSX.Element | null {
  if (
    onDiscard === undefined ||
    offer === undefined ||
    !sharedEditsRefusedFor(refusal, onScreen)
  ) {
    return null;
  }
  if (!offer.offered) {
    return <p className="text-sm text-muted-foreground">{offer.reason}</p>;
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      // The dialog lays its parts out on a grid, which stretches a child across it: from the
      // tablet width up the action keeps its own width under the refusal it answers, and on a
      // phone it spans the dialog as the footer's buttons do.
      className="sm:justify-self-start"
      onClick={() => {
        onClose();
        onDiscard();
      }}
    >
      {DISCARD_SHARED_CHANGES}
    </Button>
  );
}

/** The check under way, and what was refused that names no part. */
function Outcome({
  checking,
  messages,
  changed,
}: {
  checking: boolean;
  messages: readonly string[];
  /** What a move refused because the document changed says. */
  changed: string | null;
}): JSX.Element {
  return (
    <>
      {checking ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Checking what this does to each part…
        </p>
      ) : null}
      {/* Refusals are read on the dialog's surface, so they take the danger text token, which
          reaches 4.5:1 there in light and dark; the destructive red is a fill's colour. */}
      {messages.map(message => (
        <p
          key={message}
          role="alert"
          className="flex items-start gap-2 text-sm text-danger-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {message}
        </p>
      ))}
      {changed === null ? null : (
        <p role="alert" className="text-sm text-danger-text">
          {changed}
        </p>
      )}
    </>
  );
}

interface MoveWaits {
  /** Something to send, not on its way already, no part of it about to be found not offered. */
  ready: boolean;
  /** Publishing without review may go ahead. */
  readyPastReview: boolean;
  /** The move is not described yet, or something "Ready to publish?" lists holds it. */
  held: boolean;
}

/**
 * What a move waits for. An ordinary one waits for the server's description of exactly what it
 * sends, and for whatever "Ready to publish?" lists. Publishing without review waits for it too,
 * and goes past one refused for want of approval.
 */
function whatMoveWaitsFor(
  request: PartsChoice,
  pending: boolean,
  parts: DescribedParts,
  problems: readonly unknown[]
): MoveWaits {
  const ready = choosesAnything(request) && !pending && !parts.settling;
  return {
    ready,
    readyPastReview: ready && parts.describedPastReview,
    held: !parts.described || problems.length > 0,
  };
}

/** The dialog's buttons: those of the reason while one is written, else those of the choice. */
function PartsFooter({
  direction,
  translated,
  reason,
  onReason,
  backFromReason,
  offersWithoutReview,
  waits,
  move,
  onCancel,
}: {
  direction: PublishPartsDirection;
  translated: boolean;
  reason: string | null;
  onReason: (reason: string | null) => void;
  backFromReason: ReturnType<typeof useFocusBackFromReason>;
  offersWithoutReview: boolean;
  waits: MoveWaits;
  move: Pick<ReturnType<typeof usePartsMove>, "pending" | "confirm">;
  onCancel: () => void;
}): JSX.Element {
  // Asked again of the parts chosen now: a selection changed while the reason was written may no
  // longer need the bypass, and then it is left and the publish made as usual, never sent past a
  // review it does not need. Where that publish is held, the person is back at it, held.
  const confirmWithoutReview = async (why: string): Promise<void> => {
    if (offersWithoutReview) {
      await move.confirm(why);
      return;
    }
    onReason(null);
    if (!waits.held) await move.confirm();
  };
  if (reason !== null) {
    return (
      <ReasonFooter
        ready={waits.readyPastReview && reason.trim() !== ""}
        pending={move.pending}
        onBack={backFromReason.back}
        onConfirm={() => void confirmWithoutReview(reason.trim())}
      />
    );
  }
  return (
    <ChoiceFooter
      {...waits}
      label={confirmLabelOf(direction, translated)}
      destructive={direction === "unpublish"}
      pending={move.pending}
      onCancel={onCancel}
      onConfirm={() => void move.confirm()}
      onWithoutReview={offersWithoutReview ? () => onReason("") : undefined}
      withoutReviewRef={backFromReason.ref}
    />
  );
}

/** Back to the parts, or publish past the review with the reason written. */
function ReasonFooter({
  ready,
  pending,
  onBack,
  onConfirm,
}: {
  ready: boolean;
  pending: boolean;
  onBack: () => void;
  onConfirm: () => void;
}): JSX.Element {
  return (
    <DialogFooter>
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={onBack}
      >
        Back
      </Button>
      <Button type="button" disabled={!ready} onClick={onConfirm}>
        <Spinner shown={pending} />
        Publish without review
      </Button>
    </DialogFooter>
  );
}

/**
 * Focus on the way back from the reason publishing without review asks for: the reason takes
 * "Publish without review…" off the page, so Back gives focus to it again once it is drawn.
 */
function useFocusBackFromReason(
  reason: string | null,
  setReason: (reason: string | null) => void
): {
  ref: RefObject<HTMLButtonElement | null>;
  /** Leaves the reason, and gives focus back once the button is drawn again. */
  back: () => void;
} {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (!back || reason !== null) return;
    ref.current?.focus();
    setBack(false);
  }, [back, reason]);
  return {
    ref,
    back: () => {
      setReason(null);
      setBack(true);
    },
  };
}

/** Cancel, publish without review where that is offered, or move the parts chosen. */
function ChoiceFooter({
  label,
  destructive,
  ready,
  readyPastReview,
  held,
  pending,
  onCancel,
  onConfirm,
  onWithoutReview,
  withoutReviewRef,
}: {
  label: string;
  destructive: boolean;
  ready: boolean;
  /** Publishing without review may go ahead. */
  readyPastReview: boolean;
  /** The move is not described yet, or something "Ready to publish?" lists holds it. */
  held: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onWithoutReview: (() => void) | undefined;
  /** Where Back from the reason gives focus again. */
  withoutReviewRef?: RefObject<HTMLButtonElement | null>;
}): JSX.Element {
  return (
    <DialogFooter>
      <Button type="button" variant="outline" onClick={onCancel}>
        Cancel
      </Button>
      {onWithoutReview === undefined ? null : (
        <Button
          ref={withoutReviewRef}
          type="button"
          variant="outline"
          disabled={!readyPastReview}
          onClick={onWithoutReview}
        >
          Publish without review…
        </Button>
      )}
      <Button
        type="button"
        variant={destructive ? "destructive" : "default"}
        disabled={!ready || held}
        onClick={onConfirm}
      >
        <Spinner shown={pending} />
        {label}
      </Button>
    </DialogFooter>
  );
}

/** Drawn inside a confirm while its request is on its way. */
function Spinner({ shown }: { shown: boolean }): JSX.Element | null {
  return shown ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null;
}
