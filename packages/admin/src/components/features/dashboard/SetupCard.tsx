"use client";

/**
 * "Set up your project": the setup steps left on a new project, as a vertical checklist, for a
 * super-admin.
 *
 * A declared widget's view (`core/setup`): the frame draws the title, loading and a failed load,
 * and this draws what `load` answered, in one of three states:
 * - setup could not be checked: says so with Retry, and never a step shown open on that basis;
 * - every counted step done or skipped: "You're all set", said once (the server has recorded it,
 *   so the next load leaves the card out), with "N done, K skipped", Hide setup, and each skipped
 *   step below it with Restore, which brings the card back;
 * - the steps: "N of M done · K skipped" in the frame's header beside the title (a skipped step
 *   leaves the total; "Pick a style" waits for the style presets and is not counted), and in the
 *   body a thin progress bar over one line per step.
 *
 * Each line is a step: a tick once it is done, a dashed circle once it is skipped and an empty one
 * while it is open; its name and one hint line; and its buttons on the right, which drop under the
 * hint where the card is too narrow for both, so the card never scrolls sideways at any width.
 * Skip is offered on every step but the admin account, and Restore on a step skipped; after a
 * Skip, focus moves to the next open step's button, or to "You're all set". Show on the Singles'
 * line lists them inside that line, each with its state and a "Fill in" button. "Check image
 * storage" runs its check from its line (`setup/StorageCheckStep`). Sample content's load and a
 * load's progress and outcome are drawn in full under the steps (`setup/SampleContentStep`); it is
 * left out where the project's sample-content route says this reader cannot load it.
 *
 * The card's own hiding is the frame's: its menu offers Hide setup in place of Remove.
 *
 * @module components/features/dashboard/SetupCard
 */

import { Button } from "@nextlyhq/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  drawnSetup,
  isSkippableKind,
  setupAllSet,
  stepCounted,
  talliedSetup,
  type SetupAnswer,
  type SetupCardData,
  type SetupSingle,
  type SetupStep,
} from "nextly/config";
import type { DeclaredComponentProps } from "nextly/widget-result";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  Checklist,
  ChecklistItem,
  ChecklistMark,
} from "@admin/components/shared/checklist";
import { Link } from "@admin/components/ui/link";
import { useSingles } from "@admin/hooks/queries/useSingles";
import { WIDGET_QUERIES_KEY } from "@admin/hooks/queries/widget-queries-key";
import { isApiError } from "@admin/lib/api/parseApiError";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { cn } from "@admin/lib/utils";

import { FrameState } from "../widgets/frame/card-state";
import { useCardTitleCountAction } from "../widgets/frame/title-count";

import { useRetirementRefusals } from "./setup/retirement-refusals";
import {
  SampleContentActions,
  SampleContentPanel,
  sampleHint,
} from "./setup/SampleContentStep";
import { STEP_BUTTON, STEP_GHOST_BUTTON } from "./setup/step-buttons";
import {
  filledIn,
  stepPresentation,
  type StepPresentation,
} from "./setup/step-presentation";
import {
  StorageCheckActions,
  StorageCheckPanel,
  storageBusy,
  storageHint,
  useStorageCheck,
  type StorageCheckState,
} from "./setup/StorageCheckStep";
import { useSampleRun, type SampleRunState } from "./setup/useSampleRun";
import {
  useFocusAfterChange,
  useSetupState,
  type SetupStateWrite,
} from "./setup/useSetupState";

/** The sidebar's own Singles request, so the card shares its answer for their labels. */
const SINGLES_PARAMS = {
  pagination: { page: 0, pageSize: 100 },
  sorting: [],
  filters: {},
};

function useSingleLabels(): ReadonlyMap<string, string> {
  const { data } = useSingles(SINGLES_PARAMS);
  return useMemo(
    () =>
      new Map((data?.items ?? []).map(single => [single.slug, single.label])),
    [data?.items]
  );
}

/**
 * The steps this card draws (`drawnSetup`, the host's own function for "You're all set"): the
 * server's, less sample content where the project's route says this reader cannot load it. A step
 * already answered stays, since someone on this site loaded or declined it, and so does one this
 * reader has answered here (`answeredHere`), drawn done once the route confirmed it, while the
 * card asks for its steps again. Counted over what is drawn.
 */
function drawnSteps(
  steps: readonly SetupStep[],
  sampleRefused: boolean,
  answeredHere: boolean
): SetupAnswer {
  const answered = steps.map(
    (step): SetupStep =>
      answeredHere && step.kind === "sample" && step.status === "open"
        ? { kind: "sample", status: "done" }
        : step
  );
  return drawnSetup(talliedSetup(answered), { sampleRefused });
}

/** Where the card's request to record "You're all set" stands. */
type Retirement = "unasked" | "asked" | "recorded" | "refused";

/**
 * Asks the host to record "You're all set" when the card finds every step it draws done but the
 * host, which cannot ask the project's sample-content route, did not: the host judges the steps
 * again with what the route said, through the same `drawnSetup`. The card says it is all set only
 * once the host has recorded it.
 *
 * Asked once per answer the card is drawn from (`answer`): a write that failed is asked again
 * when the card's data is next read, on the next load or refocus, never in a loop on its own
 * failure. One the host refused, as it finds a step open (409), is never asked again over the same
 * steps: the dashboard's answers are read again in place (the batch's own query, so the card stays
 * drawn rather than being unmounted for a skeleton), and only an answer whose steps differ from the
 * refused one's (`retirementSignature`) is asked about once more, when every step it draws is
 * done. The refusal is kept outside the card (`setup/retirement-refusals`), so a card drawn again,
 * after a Retry or a write that refreshes it, remembers it: a refusal the host keeps giving over
 * the same steps is one request, however often the card is read or drawn.
 */
function useRetirement(
  due: boolean,
  sampleRefused: boolean,
  { retire, clearFailure }: Pick<SetupStateWrite, "retire" | "clearFailure">,
  answer: SetupCardData,
  /**
   * Whether the project's sample-content route has answered: until it has, what the card draws
   * is not yet the question, so nothing is asked and no remembered refusal is forgotten over it.
   */
  settled: boolean
): Retirement {
  const [retirement, setRetirement] = useState<Retirement>("unasked");
  const asked = useRef(false);
  const queryClient = useQueryClient();
  // What the last refused ask was about (`retirementSignature`), outliving this card.
  const refusals = useRetirementRefusals();
  const signature = retirementSignature(answer, sampleRefused);
  // An answer whose steps differ from the refused ones: it may be all done, finished on another
  // device before the read, or have a step open that is done later. The refusal is forgotten,
  // by whichever card is drawn over it (every new answer draws the card afresh), so these steps,
  // or the refused ones reached again later, are asked about once more; and a card that was
  // refused itself asks again. Compared by content, never by object: a refusal the host keeps
  // giving over the same steps (no preferences table, a write it cannot record) is asked once.
  // Its own effect, so a failed write, which also leaves the guard unasked, is not asked again at
  // once.
  useEffect(() => {
    if (!settled) return;
    const refused = refusals.refused();
    if (refused === undefined || refused === signature) return;
    refusals.forget();
    if (retirement !== "refused") return;
    asked.current = false;
    setRetirement("unasked");
  }, [settled, signature, retirement, refusals]);
  useEffect(() => {
    if (!settled || !due || asked.current) return;
    asked.current = true;
    const askedAbout = signature;
    // Refused over these same steps already, by this card or one drawn before it: not asked.
    if (askedAbout === refusals.refused()) {
      setRetirement("refused");
      return;
    }
    setRetirement("asked");
    retire(
      { sampleRefused },
      {
        onDone: () => setRetirement("recorded"),
        onFailed: error => {
          if (isApiError(error) && error.status === 409) {
            refusals.refuse(askedAbout);
            // The card asked this itself, so nothing the reader changed failed: nothing is said.
            clearFailure();
            setRetirement("refused");
            // Read in place: the host's Retry would draw the skeleton and unmount the card.
            void queryClient.invalidateQueries({
              queryKey: WIDGET_QUERIES_KEY,
            });
            return;
          }
          asked.current = false;
          setRetirement("unasked");
        },
      }
    );
  }, [
    settled,
    due,
    sampleRefused,
    retire,
    clearFailure,
    answer,
    signature,
    refusals,
    queryClient,
  ]);
  return retirement;
}

/**
 * What a retirement is judged over, as text: each step's kind and status, whether setup was known,
 * and what the project's sample-content route said. Two answers alike in these ask the host the
 * same question, whatever objects they arrive as.
 */
function retirementSignature(
  answer: SetupCardData,
  sampleRefused: boolean
): string {
  const steps = answer.setup.known
    ? answer.setup.steps.map(step => `${step.kind}:${step.status}`)
    : ["unknown"];
  return JSON.stringify([steps, sampleRefused]);
}

/** "N of M done", from a counted answer; "· K skipped" follows it as the header's action. */
function progressText(done: number, total: number): string {
  return `${done} of ${total} done`;
}

/** Moves focus to the first skipped step's Restore, as "· K skipped" in the header does. */
function focusFirstSkipped(): void {
  document
    .querySelector<HTMLElement>(
      '[data-setup-checklist] [data-status="skipped"] button[aria-label^="Restore:"]'
    )
    ?.focus();
}

/** Whether the Singles' list is open, and what opens it, as the Singles' line needs. */
interface SinglesListControl {
  open: boolean;
  listId: string;
  onToggle: () => void;
}

/** The hint under a step's name: Done or Skipped once it is, else what it asks or how far it is. */
function hintOf(
  step: SetupStep,
  { detail, doneDetail }: StepPresentation,
  sample: SampleRunState,
  storage: StorageCheckState
): { words: string; failed: boolean } {
  if (step.status === "done") {
    return { words: doneDetail ?? "Done", failed: false };
  }
  if (step.status === "skipped") return { words: "Skipped", failed: false };
  if (step.kind === "sample") {
    return sampleHint(sample.view) ?? { words: detail, failed: false };
  }
  if (step.kind === "storage") {
    return storageHint(storage.check) ?? { words: detail, failed: false };
  }
  return { words: detail, failed: false };
}

/** What a step's own button is drawn from. */
interface OwnActionProps {
  step: SetupStep;
  presentation: StepPresentation;
  singles: SinglesListControl;
  sample: SampleRunState;
  storage: StorageCheckState;
}

/** "Later", in place of a button, on a step that waits for something to come. */
function LaterBadge() {
  return (
    <span
      className="inline-flex h-[22px] shrink-0 items-center rounded-[4px] border border-border bg-muted px-2.5 text-xs font-medium text-foreground"
      data-setup-later=""
    >
      Later
    </span>
  );
}

/** A step's link, where it is done on another page: Create, Add entry, Invite, Open email settings. */
function LinkAction({
  presentation: { label, href, action },
}: Pick<OwnActionProps, "presentation">): React.ReactNode {
  if (href === undefined || action === undefined) return null;
  return (
    <Button asChild variant="outline" size="sm" className={STEP_BUTTON}>
      <Link href={href} aria-label={`${action}: ${label}`}>
        {action}
      </Link>
    </Button>
  );
}

/** The Singles' Show or Hide, which opens their list inside the step's line. */
function SinglesToggle({
  singles,
  presentation: { label },
}: Pick<OwnActionProps, "singles" | "presentation">) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={STEP_BUTTON}
      aria-expanded={singles.open}
      aria-controls={singles.listId}
      onClick={singles.onToggle}
      aria-label={`${singles.open ? "Hide" : "Show"}: ${label}`}
    >
      {singles.open ? "Hide" : "Show"}
    </Button>
  );
}

/** The steps whose own button is not a link, by kind; every other step's is its link. */
const OWN_ACTIONS: Partial<
  Record<SetupStep["kind"], (props: OwnActionProps) => React.ReactNode>
> = {
  sample: ({ sample }) => <SampleContentActions sample={sample} />,
  storage: ({ step, storage, presentation }) =>
    step.kind === "storage" ? (
      <StorageCheckActions
        step={step}
        storage={storage}
        label={presentation.label}
      />
    ) : null,
  // "Later" until the style presets exist.
  style: ({ step, presentation }) =>
    step.kind === "style" && step.later ? (
      <LaterBadge />
    ) : (
      <LinkAction presentation={presentation} />
    ),
  singles: SinglesToggle,
};

/**
 * A step's own button while it is open: its link, the Singles' Show or Hide, the sample load, the
 * storage check, or "Later". Each is named with its step ("Show: Fill in your Singles"), its
 * visible word first, so a list of the page's controls says which step each belongs to.
 */
function OwnAction(props: OwnActionProps): React.ReactNode {
  if (props.step.status !== "open") return null;
  const own = OWN_ACTIONS[props.step.kind] ?? LinkAction;
  return own(props);
}

/**
 * Skip on an open step of a skippable kind, Restore on a skipped one, and nothing on any other.
 * No Skip while the step is busy (`busy`): a check running, or a sample load the site started,
 * whose outcome waits on someone.
 */
function SkipToggle({
  step,
  label,
  write,
  busy = false,
}: {
  step: SetupStep;
  label: string;
  write: SetupStateWrite;
  busy?: boolean;
}): React.ReactNode {
  const { kind } = step;
  if (!isSkippableKind(kind) || step.status === "done") return null;
  const skip = step.status === "open";
  if (skip && (busy || (step.kind === "sample" && step.run !== undefined))) {
    return null;
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={STEP_GHOST_BUTTON}
      aria-disabled={write.isWriting}
      onClick={() => {
        // Kept focusable while a write runs, so focus is not dropped: pressing it then does nothing.
        if (!write.isWriting) write.setSkipped(kind, skip);
      }}
      aria-label={`${skip ? "Skip" : "Restore"}: ${label}`}
    >
      {skip ? "Skip" : "Restore"}
    </Button>
  );
}

/** One Single in the list: its state, and the button that fills it in while it is not. */
function SingleRow({ single, label }: { single: SetupSingle; label: string }) {
  // Filled in where the admin's one rule opens it, as the sidebar does: a
  // Homepage whose main field is a page layout in the Page Builder.
  const addressOf = useDocumentAddress();
  return (
    <li
      data-setup-single={single.slug}
      className="flex min-h-10 items-center gap-2 border-t border-border px-2.5 py-1.5 first:border-t-0"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          single.filledIn ? "bg-success-solid" : "bg-control-border"
        )}
      />
      {/* Cut short where the line is too narrow, its whole name on hover. */}
      <span className="min-w-0 flex-1 truncate text-foreground" title={label}>
        {label}
      </span>
      {single.filledIn ? (
        <span className="text-muted-foreground">Filled in</span>
      ) : (
        <>
          <span className="sr-only">Not filled in yet</span>
          <Button asChild variant="outline" size="sm" className={STEP_BUTTON}>
            <Link
              href={addressOf({ kind: "single", slug: single.slug })}
              aria-label={`Fill in: ${label}`}
            >
              Fill in
            </Link>
          </Button>
        </>
      )}
    </li>
  );
}

/** The Singles, each with its state and the button that fills it in, inside their step's line. */
function SinglesList({
  step,
  id,
}: {
  step: Extract<SetupStep, { kind: "singles" }>;
  id: string;
}) {
  const labels = useSingleLabels();
  const { done, total } = filledIn(step);
  return (
    <ul
      id={id}
      aria-label={`Your Singles, ${done} of ${total} filled in`}
      // One column no wider than the line: a long name is cut short, never widening the list.
      className="mt-2 grid grid-cols-[minmax(0,1fr)] rounded-lg border border-border text-[12.5px]"
    >
      {step.singles.map(single => (
        <SingleRow
          key={single.slug}
          single={single}
          label={labels.get(single.slug) ?? single.slug}
        />
      ))}
    </ul>
  );
}

/**
 * One step's line: its mark, its name and hint, the Singles' list where it is open, and its
 * buttons on the right. Where the card is too narrow for the name and the buttons side by side
 * the buttons wrap under them, still on the right, so the line never scrolls sideways.
 */
function StepLine({
  step,
  write,
  singles,
  sample,
  storage,
}: {
  step: SetupStep;
  write: SetupStateWrite;
  singles: SinglesListControl;
  sample: SampleRunState;
  storage: StorageCheckState;
}) {
  const presentation = stepPresentation(step);
  const { label } = presentation;
  const hint = hintOf(step, presentation, sample, storage);
  return (
    <ChecklistItem
      data-setup-step={step.kind}
      status={step.status}
      label={label}
      hint={hint.words}
      hintFailed={hint.failed}
      actions={
        <>
          <OwnAction
            step={step}
            presentation={presentation}
            singles={singles}
            sample={sample}
            storage={storage}
          />
          <SkipToggle
            step={step}
            label={label}
            write={write}
            busy={
              (step.kind === "storage" && storageBusy(storage.check)) ||
              // A load on show, or its outcome, waits on the person: Skip only where it is offered.
              (step.kind === "sample" &&
                sample.view.kind !== "offer" &&
                sample.view.kind !== "unreadable")
            }
          />
        </>
      }
    >
      {step.kind === "singles" && step.status === "open" && singles.open && (
        <SinglesList step={step} id={singles.listId} />
      )}
      {step.kind === "storage" && (
        <StorageCheckPanel step={step} storage={storage} label={label} />
      )}
    </ChecklistItem>
  );
}

/** "N done", and ", K skipped" where any counted step was skipped. */
function allSetSummary(done: number, skipped: number): string {
  return skipped === 0 ? `${done} done` : `${done} done, ${skipped} skipped`;
}

/** A step skipped, kept below "You're all set" with Restore. */
function SkippedLine({
  step,
  write,
}: {
  step: SetupStep;
  write: SetupStateWrite;
}) {
  const { label } = stepPresentation(step);
  return (
    <ChecklistItem
      data-setup-step={step.kind}
      status="skipped"
      label={label}
      hint="Skipped"
      actions={<SkipToggle step={step} label={label} write={write} />}
    />
  );
}

/**
 * "You're all set": the server has recorded it, so the card will not be drawn again after this
 * visit; Hide setup takes it off now. Below it, each counted step skipped, with Restore, which
 * brings the card back with the step open.
 */
function AllSet({
  write,
  setup,
}: {
  write: SetupStateWrite;
  setup: SetupAnswer;
}) {
  // Each counted step skipped is listed with its Restore, which brings the card back with it
  // open. A step not counted ("Pick a style" while it is Later) is not: "all set" is judged over
  // the counted steps, so restoring it could not bring the card back.
  const skipped = setup.known
    ? setup.steps.filter(step => step.status === "skipped" && stepCounted(step))
    : [];
  const done = setup.known ? setup.done : 0;
  const counted = setup.known ? setup.skipped : 0;
  const { container, announcement } = useFocusAfterChange(
    setup.known ? setup.steps : undefined
  );
  return (
    <div
      ref={container}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)]"
      data-setup-checklist=""
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div
        className="flex flex-wrap items-center gap-x-3.5 gap-y-2"
        data-testid="setup-all-set"
      >
        <ChecklistMark status="done" />
        <div className="min-w-36 flex-1">
          <p
            className="text-sm font-medium text-foreground outline-none"
            tabIndex={-1}
            data-setup-all-set-title=""
          >
            You&apos;re all set
          </p>
          <p className="text-[12.5px] text-muted-foreground">
            {allSetSummary(done, counted)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(STEP_BUTTON, "ml-auto")}
          onClick={write.dismiss}
          disabled={write.isWriting}
        >
          Hide setup
        </Button>
      </div>
      {skipped.length > 0 && (
        <ol
          aria-label="Skipped steps"
          className="mt-2 border-t border-border"
          data-setup-skipped-list=""
        >
          {skipped.map(step => (
            <SkippedLine key={step.kind} step={step} write={write} />
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * "You're all set", once any sample-content outcome waiting on the person has been seen: a load
 * that finished setup keeps its outcome on the card until they continue.
 */
function AllSetAfterOutcome({
  sample,
  write,
  retry,
}: {
  sample: ReturnType<typeof useSampleRun>;
  write: SetupStateWrite;
  retry: () => void;
}) {
  return sample.awaitingContinue ? (
    <SampleContentPanel sample={sample} retry={retry} />
  ) : (
    <AllSet write={write} setup={sample.card.setup} />
  );
}

/** A known answer, as the card draws its steps from. */
type CountedSetup = Extract<SetupAnswer, { known: true }>;

/**
 * Whether the card is all set, and the steps it draws while it is not. All set when the
 * host found it so, or when every step the card draws is done though the host could not tell
 * (`drawnSetup`) and the host has since recorded it (`useRetirement`); until then the steps are
 * drawn, every one done.
 */
function useDrawnSetup(
  card: SetupCardData,
  sample: { sampleRefused: boolean; answeredHere: boolean; settled: boolean },
  write: Pick<SetupStateWrite, "retire" | "clearFailure">
): { allSet: boolean; counted: CountedSetup | undefined } {
  const { sampleRefused, answeredHere, settled } = sample;
  const drawn =
    card.setup.known && !card.allSet
      ? drawnSteps(card.setup.steps, sampleRefused, answeredHere)
      : undefined;
  const drawnAllSet = drawn !== undefined && setupAllSet(drawn);
  const retirement = useRetirement(
    drawnAllSet,
    sampleRefused,
    write,
    card,
    settled
  );
  const allSet = card.allSet || (drawnAllSet && retirement === "recorded");
  return { allSet, counted: drawn?.known && !allSet ? drawn : undefined };
}

/** A change that could not be saved, said once to assistive technology: the header shows it. */
function SaveFailure({ message }: { message: string | undefined }) {
  if (message === undefined) return null;
  return (
    <p role="alert" className="sr-only">
      {message}
    </p>
  );
}

/**
 * The checklist: the bar, one line per step, and sample content's load or outcome under them
 * while one is on show.
 */
function SetupChecklist({
  listed,
  write,
  singles,
  sample,
  storage,
  samplePanel,
}: {
  listed: CountedSetup;
  write: SetupStateWrite;
  singles: SinglesListControl;
  sample: SampleRunState;
  storage: StorageCheckState;
  samplePanel: React.ReactNode;
}) {
  const { container, announcement } = useFocusAfterChange(listed.steps);
  return (
    <div
      ref={container}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)]"
      data-testid="setup-card"
      data-setup-checklist=""
    >
      <p role="status" className="sr-only">
        {storage.said ?? announcement}
      </p>
      {storage.alert !== undefined && (
        <p role="alert" className="sr-only">
          {storage.alert}
        </p>
      )}
      <Checklist label="Setup steps" done={listed.done} total={listed.total}>
        {listed.steps.map(step => (
          <StepLine
            key={step.kind}
            step={step}
            write={write}
            singles={singles}
            sample={sample}
            storage={storage}
          />
        ))}
      </Checklist>
      <SaveFailure message={write.failed} />
      {samplePanel}
    </div>
  );
}

/**
 * "N of M done" in the frame's header beside the title, with "· K skipped" after it as a button to
 * the first skipped step while any is, or the words of a change that could not be saved, where
 * they are seen; answers the count's words while steps are listed.
 */
function useSetupInFrame(
  listed: CountedSetup | undefined,
  failed: string | undefined
): string | undefined {
  const progress =
    listed === undefined ? undefined : progressText(listed.done, listed.total);
  const skipped = listed?.skipped ?? 0;
  useCardTitleCountAction(
    failed ?? progress,
    failed === undefined && skipped > 0
      ? { words: `${skipped} skipped`, activate: focusFirstSkipped }
      : undefined
  );
  return progress;
}

/** Not known is its own answer: never drawn as steps waiting, nor as finished. */
function NotKnown({ retry }: { retry: () => void }) {
  return (
    <FrameState
      state={{
        kind: "error",
        message: "We couldn't check your setup just now.",
        retry,
      }}
    />
  );
}

export const SetupCard: React.FC<DeclaredComponentProps> = ({
  data,
  refreshing,
  retry,
}) => {
  const write = useSetupState(retry);
  // The card's data to draw is the sample step's: while a load or its outcome is on show, a later
  // read that could not check setup keeps the last one that could, so the run stays on screen.
  const sample = useSampleRun(data as SetupCardData, retry, refreshing);
  const { card } = sample;
  const [singlesOpen, setSinglesOpen] = useState(false);
  const singlesListId = useId();
  const storage = useStorageCheck(retry);
  const { allSet, counted: listed } = useDrawnSetup(card, sample, write);
  const progress = useSetupInFrame(listed, write.failed);

  if (!card.setup.known) return <NotKnown retry={retry} />;
  if (allSet) {
    return <AllSetAfterOutcome sample={sample} write={write} retry={retry} />;
  }
  if (listed === undefined || progress === undefined) return null;
  return (
    <SetupChecklist
      listed={listed}
      write={write}
      singles={{
        open: singlesOpen,
        listId: singlesListId,
        onToggle: () => setSinglesOpen(open => !open),
      }}
      sample={sample}
      storage={storage}
      samplePanel={<SampleContentPanel sample={sample} retry={retry} />}
    />
  );
};

SetupCard.displayName = "SetupCard";
