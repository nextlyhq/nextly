"use client";

/**
 * The document's Save and Publish as a builder-density pair that says the
 * document's state on its own controls: Save reads "Save", "Saving…",
 * "Retry save" or "✓ Saved", and Publish reads "Publish", "Publish
 * changes", "Publishing…", "Published" or "Scheduled", with its arrow
 * keeping the other ways to publish and Unpublish.
 *
 * Drawn BY THE ADMIN from the same model as the entry header (the document
 * actions, their reasons, the one save state), for a full-window surface
 * that replaces the header, so the two can't come to disagree. The entry
 * header keeps its own arrangement.
 *
 * Nothing else needs to repeat the state beside it: a pill beside it says
 * only where the document is in its life (`useDocumentLifeStage`).
 *
 * @module components/features/entries/EntryForm/DocumentSavePublish
 */
import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@nextlyhq/ui";
import {
  forwardRef,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type JSX,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { AlertTriangle, Check, Loader2 } from "@admin/components/icons";
import { useReleasesContaining } from "@admin/hooks/queries/useReleasesContaining";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useKeyboardShortcuts } from "@admin/hooks/useKeyboardShortcuts";
import { cn } from "@admin/lib/utils";
import type { Release, ReleaseDocumentRef } from "@admin/types/releases";

import {
  ActionOptionsMenu,
  COMPACT_MENU_CLASS,
  CompactLeadingAction,
  DOCUMENT_OPTIONS_LABEL,
  PUBLISH_OPTIONS_LABEL,
  type Bound,
} from "./DocumentActionBar";
import {
  useDocumentActionsContext,
  useHostedStored,
  useSaveChipDrawn,
} from "./DocumentActionsContext";
import { useDocumentIdentity } from "./EntryFormContext";
import { reofferedNotice } from "./keep-refusals";
import { pairRows } from "./pair-arrow";
import { PairChanges, PLACE_ATTRIBUTE } from "./pair-places";
import { PairContext, usePair, usePairPress } from "./pair-press";
import {
  LIFE_STAGE_LABEL,
  lifeStage,
  type LifeStage,
} from "./panels/pill-state";
import { useHostedRecoveryOffer } from "./RecoveryOfferContext";
import { ReviewStageMark } from "./ReviewStageMark";
import {
  CHECKING_ACCESS,
  LAST_VISIT_NOTICE,
  NOTHING_TO_SAVE,
  goesLiveText,
  publishButtonView,
  publishPlace,
  saveButtonView,
  type PublishButtonView,
  type SaveButtonView,
  type ScheduledPublish,
} from "./save-publish-state";
import { LastVisitChip, RecoveryOfferChip } from "./SaveStateIndicator";
import {
  inertWhen,
  settlingMark,
  useSettling,
  type Settling,
} from "./settled-press";
import {
  NOTHING_CHANGED_REASON,
  type DocumentActionBindings,
} from "./useDocumentActionBindings";

/**
 * The soonest publication of this document set for later, from the
 * scheduled releases holding it: the same read, under the same key, as the
 * document's scheduled-release banner, so asking it here sends nothing more.
 * A release that takes the document down is not a publication. Null where
 * none is scheduled, or where the reader may not read releases.
 */
export function useScheduledPublish(): ScheduledPublish | null {
  const identity = useDocumentIdentity();
  // The admin's one releases capability, as the banner asks it: creating or
  // publishing a release implies reading them.
  const canRead = useCurrentUserPermissions().capabilities.canViewReleases;
  const document: ReleaseDocumentRef | undefined =
    identity?.documentId === undefined
      ? undefined
      : {
          scopeKind: identity.kind,
          scopeSlug: identity.slug,
          entryId: identity.documentId,
        };
  const { data } = useReleasesContaining(document, canRead);
  return soonestPublish(data?.items ?? []);
}

/** The soonest scheduled release that publishes the document, if any. */
export function soonestPublish(
  releases: readonly Release[]
): ScheduledPublish | null {
  let soonest: Date | null = null;
  for (const release of releases) {
    if (release.state !== "scheduled" || release.memberAction !== "publish") {
      continue;
    }
    if (release.scheduledAt === null) continue;
    const at = new Date(release.scheduledAt);
    if (Number.isNaN(at.getTime())) continue;
    if (soonest === null || at < soonest) soonest = at;
  }
  return soonest === null ? null : { at: soonest };
}

/** Where the document is in its life, for a pill beside the pair. */
export interface DocumentLifeStage {
  stage: LifeStage;
  /** What the stage is called. */
  label: string;
  /** When a scheduled publication goes live, in words; absent otherwise. */
  detail?: string;
}

/**
 * Where the document is in its life (Draft, Published or Scheduled), from
 * its lifecycle status and its scheduled publications, never from its work:
 * unsaved work is the Save button's to say, and a live page that is behind
 * is the Publish button's. Null outside a document editor, and where the
 * collection has no lifecycle.
 */
export function useDocumentLifeStage(): DocumentLifeStage | null {
  const hosted = useDocumentActionsContext();
  const scheduled = useScheduledPublish();
  if (hosted === null || !hosted.lifecycle.hasStatus) return null;
  const stage = lifeStage(hosted.lifecycle.status, scheduled !== null);
  return {
    stage,
    label: LIFE_STAGE_LABEL[stage],
    ...(stage === "scheduled" && scheduled !== null
      ? { detail: goesLiveText(scheduled.at) }
      : {}),
  };
}

/**
 * The document's Save and, where the collection keeps drafts and this
 * person may publish, its Publish split button beside it. Elsewhere Save
 * leads alone, with its arrow holding what a compact bar keeps there.
 * Nothing outside a document editor.
 */
export function DocumentSaveAndPublish(): JSX.Element | null {
  const hosted = useDocumentActionsContext();
  if (hosted === null) return null;
  return <HostedSaveAndPublish hosted={hosted} />;
}

/** A failure the pair says in its notice, with its Retry when it has one. */
interface Failure {
  title: "Not saved" | "Not published";
  reason: string;
  retry: (() => void) | undefined;
}

function HostedSaveAndPublish({
  hosted,
}: {
  hosted: DocumentActionBindings;
}): JSX.Element {
  const stored = useHostedStored();
  const offer = useHostedRecoveryOffer();
  const scheduled = useScheduledPublish();
  // Drawn, so the document's Save keeps changes from the last visit while
  // they wait: the Save button makes that offer.
  useSaveChipDrawn();

  const { saveState, lifecycle } = hosted;
  const save = saveButtonView({
    saveState,
    storingAction: hosted.storingAction,
    failedAction: hosted.failedAction,
    dirty: hosted.dirty,
    writesPending: hosted.writesPending,
    writeFailure: hosted.writeFailure,
    pendingRecovery: hosted.keepsOffer,
    savedAt:
      (saveState.kind === "saved" ? saveState.at : null) ??
      hosted.lastStoredAt ??
      stored?.at ??
      null,
  });
  // What the pair draws, as the document's ⋯ rows read it too.
  const { reviewLead, withPublish, canSave, options, danger } =
    pairRows(hosted);
  const publish = withPublish
    ? publishButtonView({
        lifecycle,
        dirty: hosted.dirty,
        storingAction: hosted.storingAction,
        scheduled,
      })
    : null;
  const failure = failureOf(hosted);
  // Held while Publish stores the work, which it says itself.
  const held =
    hosted.storingAction === "publish" ? PUBLISHING_REASON : saveHeld(hosted);
  const publishHeld = publishReason(hosted);

  // A failed save's own Retry, and a Save otherwise: never a failed
  // Publish's Retry, which would put the work live from Save.
  const runSave = () => {
    void (saveState.kind === "failed" &&
    hosted.failedAction !== "publish" &&
    saveState.retry !== undefined
      ? saveState.retry()
      : hosted.run("save"));
  };

  // ⌘S on a document with nothing to save: said, politely, rather than
  // silently declined. The document's own shortcut saves where there is.
  const [nothingToSave, setNothingToSave] = useState(0);
  useKeyboardShortcuts(
    [
      {
        key: "s",
        ctrl: true,
        action: () => setNothingToSave(count => count + 1),
        description: "Save",
        when: () => canSave && save.kind === "saved",
        whenTyping: true,
      },
    ],
    { name: "document-nothing-to-save" }
  );

  const pair = usePair();
  // An arrow only where it has a row to hold: one that opens empty reads
  // as broken.
  const hasRows = options.length + danger.length > 0;
  const saveLeads = !withPublish && reviewLead === undefined;
  const savePlace = savePlaceOf(publish, reviewLead, hasRows);
  const saveArrow =
    canSave && saveLeads && hasRows ? (
      <SettlingArrow place={savePlace}>
        <ActionOptionsMenu
          options={options}
          dangerOptions={danger}
          optionsLabel={DOCUMENT_OPTIONS_LABEL}
          menuClassName={COMPACT_MENU_CLASS}
          triggerClassName={
            save.kind === "save" || save.kind === "retry"
              ? undefined
              : ARROW_QUIET
          }
        />
      </SettlingArrow>
    ) : null;
  const reviewStage = hosted.reviewPart?.stage ?? null;

  return (
    <PairContext.Provider value={pair}>
      <PairChanges
        places={pair.places}
        drawn={JSON.stringify([
          save.label,
          canSave,
          savePlace,
          reviewStage,
          reviewLead?.action.id,
        ])}
      >
        <FailureNotice failure={failure}>
          <div
            ref={pair.places.pair}
            className="flex shrink-0 items-center gap-1.5"
            data-testid="document-save-publish"
          >
            {/* Where the page stands in its review, first, before what moves it on. */}
            <ReviewStageMark
              part={hosted.reviewPart}
              live={lifecycle.status === "published"}
            />
            {offer !== null && hosted.dirty ? (
              // Changes from the last visit, after an edit since: Save stores
              // the edit, and the offer to put them back is here.
              <RecoveryOfferChip label="Earlier changes" offer={offer} />
            ) : null}
            <div
              className="flex items-center"
              {...{ [PLACE_ATTRIBUTE]: "save" }}
            >
              {!canSave ? null : save.kind === "offered" && offer !== null ? (
                <LastVisitChip
                  label={save.label}
                  offer={offer}
                  // In front of the author as the page opens: the Save button
                  // alone was too quiet a place for work from a last visit. So
                  // too when drawn again after a Save that stored nothing.
                  openOnArrival
                  reoffered={hosted.keepReoffered}
                  save={{
                    run: () => {
                      void hosted.run("save");
                    },
                    ...(hosted.bindings.save?.disabledReason === undefined
                      ? {}
                      : {
                          disabledReason: hosted.bindings.save.disabledReason,
                        }),
                  }}
                  trigger={
                    <SaveButton
                      view={save}
                      leads={saveLeads}
                      joined={saveArrow !== null}
                      place={savePlace}
                    />
                  }
                />
              ) : (
                <WithTooltip tooltip={held ?? tooltipOf(save)}>
                  <SaveButton
                    view={save}
                    leads={saveLeads}
                    joined={saveArrow !== null}
                    held={held}
                    onPress={runSave}
                    place={savePlace}
                  />
                </WithTooltip>
              )}
              {saveArrow}
            </div>
            <PublishPlace
              reviewLead={reviewLead}
              reviewStage={reviewStage}
              publish={publish}
              held={publishHeld}
              onPublish={() => {
                void hosted.publishLatest?.();
              }}
              options={options}
              danger={danger}
            />
            <PairLiveRegions
              save={save}
              publish={publish}
              failure={failure}
              nothingToSave={nothingToSave}
              // Drawn again after a Save that stored nothing, the offer is
              // announced with why, as its popover says it.
              offeredNotice={
                hosted.keepReoffered && offer !== null
                  ? reofferedNotice(offer.olderVersion === true)
                  : LAST_VISIT_NOTICE
              }
            />
          </div>
        </FailureNotice>
      </PairChanges>
    </PairContext.Provider>
  );
}

/**
 * What stands in Publish's place: the review's leading action where it
 * decides one, otherwise Publish saying the page's state, each with the
 * other ways to publish on its arrow; nothing where neither is offered.
 */
function PublishPlace({
  reviewLead,
  reviewStage,
  publish,
  held,
  onPublish,
  options,
  danger,
}: {
  reviewLead: Bound | undefined;
  /** The stage the part on screen stands in, where it stands in one. */
  reviewStage: string | null;
  publish: PublishButtonView | null;
  /** Why Publish can't run now, where it can't. */
  held: string | undefined;
  onPublish: () => void;
  options: Bound[];
  danger: Bound[];
}): JSX.Element | null {
  // An arrow only where it has a row to hold: one that opens empty reads
  // as broken.
  const hasRows = options.length + danger.length > 0;
  if (reviewLead !== undefined) {
    return (
      <SettlingLead
        step={leadStepOf(reviewLead, reviewStage)}
        place={[reviewLead.action.label, hasRows].join("|")}
        held={reviewLead.action.disabledReason !== undefined}
      >
        <CompactLeadingAction
          primary={reviewLead}
          options={options}
          danger={danger}
        />
      </SettlingLead>
    );
  }
  if (publish === null) return null;
  return (
    <div
      className="flex items-center"
      data-publish-split=""
      {...{ [PLACE_ATTRIBUTE]: "publish" }}
    >
      <WithTooltip
        tooltip={
          publishActs(publish) && held !== undefined ? held : tooltipOf(publish)
        }
      >
        <PublishButton
          view={publish}
          onPress={onPublish}
          reason={held}
          joined={hasRows}
        />
      </WithTooltip>
      {hasRows ? (
        <SettlingArrow place={publish.label}>
          <ActionOptionsMenu
            options={options}
            dangerOptions={danger}
            optionsLabel={PUBLISH_OPTIONS_LABEL}
            menuClassName={COMPACT_MENU_CLASS}
            triggerClassName={publishQuiet(publish) ? ARROW_QUIET : undefined}
          />
        </SettlingArrow>
      ) : null}
    </div>
  );
}

/**
 * What decides where Save is drawn: what stands after it (Publish and its
 * words, a review step leading in its place, the arrow beside either or
 * beside Save). A press on Save just as that changes is not taken: see
 * `useSettling`.
 */
function savePlaceOf(
  publish: PublishButtonView | null,
  reviewLead: Bound | undefined,
  hasRows: boolean
): string {
  // Publish's words only where Publish is drawn: a review step leading takes
  // its place, and Publish's words changing beside it then move nothing.
  const after =
    reviewLead === undefined ? (publish?.label ?? "") : reviewLead.action.label;
  return [after, reviewLead === undefined, hasRows].join("|");
}

/**
 * Whether a press on Save acts. Changes from the last visit still open their
 * offer while Save is held: Discard stays the author's, and the offer's Save
 * says why it waits.
 */
function saveActs(view: SaveButtonView, held: string | undefined): boolean {
  if (view.kind === "offered") return true;
  return (view.kind === "save" || view.kind === "retry") && held === undefined;
}

/**
 * Which review step leads in Publish's place: the step, and the stage it
 * leaves. Its words don't say it became another one, since two stages can
 * each be left by an "Approve"; nor does the step alone, since one step can
 * leave more than one stage. Nothing here changes when the same step is drawn
 * again, by an edit or by the review state read again.
 */
function leadStepOf(lead: Bound, stage: string | null): string {
  return JSON.stringify([stage, lead.action.id]);
}

/**
 * A review step leading in Publish's place, refusing a pointer press as it
 * appears, as Publish does, since it can come where Save stood a moment
 * before; and as it becomes another step, so the second press of a double
 * click on one doesn't take the next. The same step with other words, or an
 * arrow beside it, takes a press where it already stood. Pointer presses only:
 * the step and its arrow keep the focus order and take a keyboard press at
 * once.
 *
 * As a step arrives, its group is said to be disabled, which a script that
 * waits for a control to be enabled before it clicks waits out. The pointer
 * still reaches it: the page kept busy would pass a press through it for
 * longer than it settles.
 */
function SettlingLead({
  step,
  place,
  held,
  children,
}: {
  /** Which step leads; see `leadStepOf`. */
  step: string;
  /** What decides where it is drawn. */
  place: string;
  /** Whether its press says why it waits, rather than taking the step. */
  held: boolean;
  children: ReactNode;
}): JSX.Element {
  const arriving = useSettling(step, { fromArrival: true });
  const moving = useSettling(place, { fromArrival: false });
  return (
    <SettlingPart
      settling={[arriving, moving]}
      does={held ? "explain" : "take"}
      className="contents"
      {...(arriving.drawn ? { role: "group", "aria-disabled": true } : {})}
      {...{ [PLACE_ATTRIBUTE]: `step:${step}` }}
    >
      {children}
    </SettlingPart>
  );
}

/**
 * An arrow of the pair, refusing a pointer press as it comes beside its
 * button or moves with it: the button, or another control, may have stood
 * there. As the pair is first drawn it was where it was aimed at.
 */
function SettlingArrow({
  place,
  children,
}: {
  place: string;
  children: ReactNode;
}): JSX.Element {
  const pair = useContext(PairContext);
  const settling = useSettling(place, {
    fromArrival: pair?.places.pair.current != null,
  });
  return (
    <SettlingPart settling={[settling]} does="open" className="contents">
      {children}
    </SettlingPart>
  );
}

/**
 * Controls drawn elsewhere, refusing what `usePairPress` does while they
 * settle. Both halves of a press: a menu's arrow opens on the first, before
 * any click.
 */
function SettlingPart({
  settling,
  does,
  children,
  ...part
}: {
  settling: readonly Settling[];
  /** What a press on them does now; see `usePairPress`. */
  does: string;
  children: ReactNode;
} & ComponentPropsWithoutRef<"div">): JSX.Element {
  const press = usePairPress({ settling, does });
  const guarded = <E extends MouseEvent>(
    event: E,
    refused: (e: E) => boolean
  ) => {
    // An open menu's rows are drawn elsewhere on the page and have not moved,
    // though their events come through here.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (!refused(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      {...part}
      {...settlingMark(settling.some(each => each.drawn))}
      onPointerDownCapture={(event: PointerEvent) =>
        guarded(event, e => !press.down(e))
      }
      onClickCapture={event => guarded(event, press.refuses)}
    >
      {children}
    </div>
  );
}

/** The arrow beside a quiet Save that leads: no fill, as Save has none. */
const ARROW_QUIET =
  "border-input border-l-input bg-transparent text-foreground hover:bg-muted";

/**
 * Why Publish can't run now, where it can't: the offered Publish's own
 * reason (its permission, a colleague's lock, a store under way, errors on
 * the page), or that nothing here can publish what is on screen.
 */
function publishReason(hosted: DocumentActionBindings): string | undefined {
  // Held in its place while the person's access is asked: see
  // `publishPlace`.
  if (publishPlace(hosted.lifecycle) === "held") return CHECKING_ACCESS;
  if (hosted.publishLatest === undefined) return CANT_PUBLISH;
  const offered = hosted.actions.find(action => action.id === "publish");
  return offered?.disabledReason ?? hosted.bindings.publish?.disabledReason;
}

/** Why Publish is held where nothing here can publish the page. */
const CANT_PUBLISH = "This page can't be published from here.";

/**
 * Why Save can't run now, where it could otherwise: a colleague's lock,
 * errors on the page. Not "nothing has changed" or a store under way, which
 * its own states ("✓ Saved", "Saving…") already say.
 */
function saveHeld(hosted: DocumentActionBindings): string | undefined {
  const reason = hosted.bindings.save?.disabledReason;
  if (reason === NOTHING_CHANGED_REASON || reason === SAVING_REASON) {
    return undefined;
  }
  return reason;
}

/** The reason the model holds a store with while another runs. */
const SAVING_REASON = "Saving…";

/** Why Save is held while Publish stores the work. */
const PUBLISHING_REASON = "Publishing…";

/** Whether Publish's state is one a press acts on. */
function publishActs(view: PublishButtonView): boolean {
  return view.kind === "publish" || view.kind === "publish-changes";
}

/**
 * Whether Publish's state is quiet: the live page matches, or a publication
 * is set for later. Drawn without its fill, as "✓ Saved" is, so a page with
 * nothing to publish doesn't look like it has.
 */
function publishQuiet(view: PublishButtonView): boolean {
  return view.kind === "published" || view.kind === "scheduled";
}

/** What the failure the save state reports says, in the pair's notice. */
function failureOf(hosted: DocumentActionBindings): Failure | null {
  const { saveState } = hosted;
  if (saveState.kind !== "failed") return null;
  // A failed publish is tried again as Publish runs it: the publish of a
  // live page's edits is not an action `run` offers by name.
  const retry =
    hosted.failedAction === "publish" ? hosted.publishLatest : saveState.retry;
  return {
    title: hosted.failedAction === "publish" ? "Not published" : "Not saved",
    reason: saveState.message,
    retry:
      retry === undefined
        ? undefined
        : () => {
            void retry();
          },
  };
}

/** A view's tooltip, where it has one. */
function tooltipOf(view: SaveButtonView | PublishButtonView): string | null {
  return "tooltip" in view ? view.tooltip : null;
}

/** A control's tooltip, opened by pointer and by keyboard focus alike. */
function WithTooltip({
  tooltip,
  children,
}: {
  tooltip: string | null;
  children: ReactNode;
}): JSX.Element {
  if (tooltip === null) return <>{children}</>;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          <p>{tooltip}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * An inert state: it keeps its place in the Tab order (`aria-disabled`, not
 * `disabled`), so its tooltip, which says when, can be read by keyboard.
 */
const INERT = "aria-disabled:cursor-default aria-disabled:hover:opacity-100";

/** The Save button in each of its states; see `saveButtonView`. */
const SaveButton = forwardRef<
  HTMLButtonElement,
  {
    view: SaveButtonView;
    /** Whether it leads alone, drawn as the leading action. */
    leads: boolean;
    /** Whether an arrow is joined to it. */
    joined: boolean;
    /** Why it can't save now, where it otherwise would. */
    held?: string | undefined;
    onPress?: () => void;
    /** What decides where it is drawn; see `useSettling`. */
    place: string;
  } & ComponentPropsWithoutRef<"button">
>(function SaveButton(
  { view, leads, joined, held, onPress, place, onClick, ...trigger },
  ref
) {
  // Only a move counts: Save drawn as the page opens is where it was aimed.
  const settling = useSettling(place, { fromArrival: false });
  const press = usePairPress({
    settling: [settling],
    does: view.kind,
    unedited: view.kind === "save" ? "saved" : undefined,
  });
  const acts = saveActs(view, held);
  const quiet = view.kind === "saved" || view.kind === "saving";
  return (
    <Button
      ref={ref}
      type="button"
      size="sm"
      variant={leads && !quiet ? "default" : "outline"}
      data-action="save"
      data-state-kind={view.kind}
      {...trigger}
      aria-disabled={inertWhen(!acts, settling.drawn)}
      aria-busy={view.kind === "saving" ? true : undefined}
      {...settlingMark(settling.drawn)}
      {...(held === undefined || view.kind === "offered"
        ? {}
        : { "aria-description": held })}
      className={cn(
        "gap-1.5",
        INERT,
        quiet && "text-muted-foreground hover:bg-transparent",
        joined && "rounded-r-none",
        trigger.className
      )}
      onPointerDownCapture={press.down}
      onClick={event => {
        if (press.refuses(event) || !acts) {
          event.preventDefault();
          return;
        }
        onPress?.();
        // A trigger's own handler (the offer's popover opens on it).
        onClick?.(event);
      }}
    >
      <SaveMark view={view} />
      {view.label}
    </Button>
  );
});

/** The mark before Save's words: a spinner, a warning or a tick. */
function SaveMark({ view }: { view: SaveButtonView }): JSX.Element | null {
  switch (view.kind) {
    case "saving":
      return <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />;
    case "retry":
      return (
        <AlertTriangle
          className="size-3.5 text-danger-text"
          aria-hidden="true"
        />
      );
    case "saved":
      return <Check className="size-3.5" aria-hidden="true" />;
    default:
      return null;
  }
}

/** The Publish split's press in each of its states; see `publishButtonView`. */
const PublishButton = forwardRef<
  HTMLButtonElement,
  {
    view: PublishButtonView;
    onPress: () => void;
    /** Why it can't run now, where it can't. */
    reason: string | undefined;
    /** Whether its arrow is joined to it. */
    joined: boolean;
  } & ComponentPropsWithoutRef<"button">
>(function PublishButton(
  { view, onPress, reason, joined, onClick, ...trigger },
  ref
) {
  // Arriving counts too: a Publish that appears where Save stood a moment
  // ago is exactly the press to refuse. Its words and its arrow decide its
  // width, so where its edge is.
  const settling = useSettling(`${view.label}|${joined}`, {
    fromArrival: true,
  });
  const press = usePairPress({
    settling: [settling],
    does: view.kind,
    unedited: view.kind === "publish-changes" ? "published" : undefined,
  });
  const acts = publishActs(view);
  const held = acts && reason !== undefined;
  const quiet = publishQuiet(view);
  return (
    <Button
      ref={ref}
      type="button"
      size="sm"
      variant={quiet ? "outline" : "default"}
      data-action="publish"
      data-primary="true"
      data-state-kind={view.kind}
      {...trigger}
      aria-disabled={inertWhen(!acts, held, settling.drawn)}
      aria-busy={view.kind === "publishing" ? true : undefined}
      {...settlingMark(settling.drawn)}
      {...(held ? { "aria-description": reason } : {})}
      className={cn(
        "gap-1.5",
        INERT,
        quiet && "text-muted-foreground hover:bg-transparent",
        joined && "rounded-r-none",
        trigger.className
      )}
      onPointerDownCapture={press.down}
      onClick={event => {
        if (press.refuses(event) || held || !acts) {
          event.preventDefault();
          return;
        }
        onPress();
        onClick?.(event);
      }}
    >
      {view.kind === "publishing" ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      ) : null}
      {view.label}
    </Button>
  );
});

/**
 * A failed save or publish, said where it happened: a notice under the pair
 * with the reason and Retry, opened without taking focus from the editor
 * (the assertive announcement has already told a screen reader). It closes
 * on its own once the failure is over.
 */
function FailureNotice({
  failure,
  children,
}: {
  failure: Failure | null;
  children: ReactNode;
}): JSX.Element {
  const identity =
    failure === null ? null : `${failure.title}\u0000${failure.reason}`;
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Over once the failure is: the same failure again is a new one, and its
  // notice opens again.
  useEffect(() => {
    if (identity === null) setDismissed(null);
  }, [identity]);
  const open = identity !== null && identity !== dismissed;
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (!next) setDismissed(identity);
      }}
    >
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        align="end"
        className="w-72 text-sm"
        data-testid="document-save-publish-notice"
        onOpenAutoFocus={event => event.preventDefault()}
      >
        {failure === null ? null : (
          <>
            <p className="font-medium text-foreground">{failure.title}</p>
            <p className="mt-1 text-muted-foreground">{failure.reason}</p>
            {failure.retry === undefined ? null : (
              <div className="mt-3 flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setDismissed(identity);
                    failure.retry?.();
                  }}
                >
                  Retry
                </Button>
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The pair's spoken status. Settled states politely, once each time one is
 * reached ("Saved", "Published", changes from the last visit waiting, and
 * ⌘S with nothing to save); a failure assertively, with its reason; and
 * "Saving…" and "Publishing…" not at all, since where they come to rest is
 * what matters.
 */
function PairLiveRegions({
  save,
  publish,
  failure,
  nothingToSave,
  offeredNotice,
}: {
  save: SaveButtonView;
  publish: PublishButtonView | null;
  failure: Failure | null;
  nothingToSave: number;
  /** What changes from the last visit, on offer, are announced with. */
  offeredNotice: string;
}): JSX.Element {
  const [polite, setPolite] = useState<{ text: string; n: number }>({
    text: "",
    n: 0,
  });
  const say = (text: string) => setPolite(last => ({ text, n: last.n + 1 }));
  const before = useRef<{ save: string; publish: string | null } | null>(null);

  const saveKind = save.kind;
  const publishKind = publish?.kind ?? null;
  // A publish under way, until the live page is read back as matching: the
  // editor may read the published row a render after the publish settles.
  const publishing = useRef(false);
  const failed = failure !== null;
  useEffect(() => {
    if (publishKind === "publishing") publishing.current = true;
    if (failed) publishing.current = false;
  }, [publishKind, failed]);
  useEffect(() => {
    const last = before.current;
    before.current = { save: saveKind, publish: publishKind };
    if (last === null) {
      // On open, only what the author has to decide about.
      if (saveKind === "offered") say(offeredNotice);
      return;
    }
    if (publishKind === "published" && publishing.current) {
      publishing.current = false;
      say("Published");
    } else if (saveKind === "saved" && last.save !== "saved") {
      say("Saved");
    } else if (saveKind === "offered" && last.save !== "offered") {
      say(offeredNotice);
    }
    // A change of the notice alone says nothing: each saying above needs the
    // kind it reports to have just changed.
  }, [saveKind, publishKind, offeredNotice]);

  useEffect(() => {
    if (nothingToSave > 0) say(NOTHING_TO_SAVE);
  }, [nothingToSave]);

  const assertive =
    failure === null ? "" : `${failure.title}. ${failure.reason}`;
  return (
    <>
      <span
        role="status"
        aria-live="polite"
        className="sr-only"
        data-testid="document-save-publish-status"
      >
        {/* Keyed by each saying, so the same words said again are new. */}
        <span key={polite.n}>{polite.text}</span>
      </span>
      <span
        aria-live="assertive"
        className="sr-only"
        data-testid="document-save-publish-failure"
      >
        {assertive}
      </span>
    </>
  );
}
