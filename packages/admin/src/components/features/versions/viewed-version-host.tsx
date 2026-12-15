"use client";

/**
 * The document side of reading a past version, as one host.
 *
 * The history panel publishes the chosen version through
 * `DocumentHistoryContext`; SOMEBODY has to hold that state, provide it, and
 * answer by drawing the version instead of the live document. Both document
 * editors do — the entry editor and the Single editor — and every piece of
 * that answer is the same: which arrival states render as the version, when a
 * restore may be offered, how the version's own body is laid out. Written
 * twice, the two editors would answer those questions separately and drift
 * while both looked correct, so the panel's counterpart lives here once and
 * each editor mounts it.
 *
 * @module components/features/versions/viewed-version-host
 */

import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { FieldConfig } from "nextly/config";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type JSX,
} from "react";
import { createPortal } from "react-dom";

import { EntryFormToolbarSlots } from "@admin/components/features/entries/EntryForm/EntryFormToolbarSlots";
import { ReadOnlyDocumentForm } from "@admin/components/features/entries/EntryForm/ReadOnlyDocumentForm";
import {
  EntryLocaleProvider,
  useEntryLocale,
  type EntryLocaleContextValue,
} from "@admin/components/features/entries/EntryLocaleContext";
import { TranslationFieldProvider } from "@admin/components/features/entries/TranslationMode/TranslationFieldContext";
import {
  usePlaceContentShown,
  useShowPlaceContent,
} from "@admin/components/shared/target-slot/PlaceTabs";
import {
  Alert,
  AlertDescription,
  Button,
  Skeleton,
} from "@admin/components/ui";
import {
  useBaselineDiff,
  useBaselineVisit,
  useVersionDiff,
  useVersions,
} from "@admin/hooks/queries/useVersions";
import { useLocalization } from "@admin/hooks/useLocalization";
import {
  computeMainFields,
  type TakeoverType,
} from "@admin/lib/builder/takeoverLayout";
import { navigateTo } from "@admin/lib/navigation";
import { cn } from "@admin/lib/utils";
import type { VersionDiff, VersionScope } from "@admin/services/versionApi";

import { ChangeMoveStatus } from "./ChangeNav";
// The choice's own module, not `history-address`: that one ships in the shell.
import { useComparedWithAddress } from "./compared-with-address";
import {
  ChangesLayoutProvider,
  ChangesLayoutToggle,
  layoutFor,
  useChangesLayoutPreference,
} from "./diff/changes-layout";
import { SideLabelsProvider } from "./diff/diff-primitives";
import { fieldPathLabel } from "./diff/field-path";
import {
  useDocumentHistory,
  type DocumentHistoryValue,
  type EditorRestoreSurface,
  type RestoreAffordance,
  type ViewedVersion,
} from "./document-history-context";
import { restoreIntoEditor } from "./restore-into-editor";
import {
  removedFieldsOf,
  restorePlan,
  restoreRowReason,
  restoresInEditor,
  type RestoreRow,
} from "./restore-plan";
import { RestoreInDocumentContext } from "./RestoreFieldsDialog";
import { snapshotToFormValues } from "./snapshot-to-form-values";
import { useChangeNavigation } from "./useChangeNavigation";
import {
  useVersionActions,
  versionOnScreen,
  type VersionActions,
} from "./version-actions";
import {
  changeOrder,
  changesStateOf,
  diffForPair,
  versionChangesOf,
  type ChangesState,
  type VersionChanges,
} from "./version-changes";
import {
  baselineOptions,
  baselineRefusalOf,
  CANDIDATE_BASELINES,
  comparedWithPhrase,
  PREVIOUS_BASELINE,
  useOfferedBaselines,
  type OfferedBaselines,
  type Predecessor,
} from "./version-pairing";
import type { ComparisonFrom } from "./version-search-params";
import {
  VersionChangesForm,
  type VersionFieldRestore,
} from "./VersionChangesForm";
import { VersionComparisonBar } from "./VersionComparisonBar";
import { versionsHref } from "./versions-href";
import { WithheldFieldsProvider } from "./withheld-fields-context";

/**
 * Whether the editor's write affordances are withheld: they act on the LIVE
 * document, which is not what is on screen while a version is being read, and
 * a colleague's claim refuses them the rest of the time. One answer for every
 * surface that offers a write — the header's actions, the submission path,
 * the rail, the Languages menu — so none of them disagrees about when a write
 * is offered.
 *
 * Takes the published version rather than reading the context: the editors
 * call this in their own body, ABOVE the provider they render, where a
 * context read would return the default and report no version on screen even
 * while one is.
 */
export function writeActionsHeld(
  viewing: ViewedVersion | null,
  baseDisabled: boolean
): boolean {
  return viewing !== null || baseDisabled;
}

/**
 * Whether the editor's autosave may record a recovery point. Recording is for
 * editing: a real save in flight is about to change the document underneath
 * the snapshot, and a past version on screen is a document nobody is tending.
 * Reading is not editing.
 */
export function mayRecordRecovery(
  isSubmitting: boolean,
  viewing: ViewedVersion | null
): boolean {
  return !isSubmitting && viewing === null;
}

/**
 * The locale context a snapshot renders under, derived from the editor's own.
 *
 * Presentation comes from the VERSION: a snapshot captured in Arabic is read
 * right-to-left even while the editor is in English, because that is how it
 * was written. Every seam that ACTS on the live editor is withheld: locale
 * switching, translation mode, the inline source hint and copy-from-language,
 * because reading a version must not be able to write to the document that is
 * temporarily not on screen.
 *
 * The version's tab panels are wrapped in it as well, so a plugin's preview
 * (the SEO tab's levels among them) describes the version's language rather
 * than the live editor's.
 */
export function snapshotLocaleContext(
  outer: EntryLocaleContextValue,
  locale: string,
  defaultLocale: string | undefined,
  getLocale: (code: string | undefined) => { rtl?: boolean } | undefined
): EntryLocaleContextValue {
  return {
    ...outer,
    locale,
    rtl: getLocale(locale)?.rtl ?? false,
    isNonDefaultLocale: !!defaultLocale && locale !== defaultLocale,
    sourceValues: undefined,
    onLocaleChange: undefined,
    seedFromLocale: undefined,
    onSeedHandled: undefined,
    onEnterTranslationMode: undefined,
    fetchSourceValues: undefined,
  };
}

export interface ViewedVersionHost {
  /** The version on screen in place of the live document, or null for live. */
  viewingVersion: ViewedVersion | null;
  /** The context value the editor provides above its header and its body. */
  documentHistory: DocumentHistoryValue;
  /**
   * The body layout for the version on screen, from that version's own
   * values. The takeover layout is value-driven, so computing it from the live
   * document would show today's layout over yesterday's document — omitting
   * fields the version stored, or offering fields it never had. Null while
   * nothing is being read.
   */
  historicalFields: FieldConfig[] | null;
  /**
   * The version's OWN values as the form reads them, over every field the
   * document declares — including condition controllers that
   * `historicalFields` filters out of the RENDERED set. A form built from the
   * filtered list alone would leave those controllers undefined and judge the
   * version's own conditional fields against values it never had. Also what a
   * held toolbar slot displays, so a mode-switch plugin labels the historical
   * body with the version's mode, not today's. Null while nothing is being
   * read.
   */
  historicalValues: Record<string, unknown> | null;
  /**
   * The comparison of the version on screen, resolved HERE — the one
   * reading the frame, the comparison bar and every count shares, instead
   * of each asking for its own behind its own key. Null while the live
   * document shows.
   */
  compared: ComparedVersionRead | null;
}

/** The version on screen while the live document shows: asked for nothing. */
const NO_VERSION: ViewedVersion = {
  versionNo: 0,
  snapshot: undefined,
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "collection", slug: "", entryId: "" },
  comparedWith: { kind: "unknown" },
  about: null,
};

/** The comparison of the version on screen, resolved once for every reader. */
export interface ComparedVersionRead {
  /** The choice, normalised: the version shown named as itself is the default. */
  compare: ComparisonFrom;
  /**
   * Chooses another baseline: the picker's write-back, from the same address
   * the choice is read from, so the one reading above answers the choice the
   * moment it is made.
   */
  setCompare: (next: ComparisonFrom) => void;
  comparison: ViewedComparison;
  offered: OfferedBaselines;
  changes: ViewedVersionChanges;
}

/**
 * The comparison of the version on screen, from the "Compared with" choice
 * the address keeps. One call per editor, in its host: everything below —
 * the frame's bar and marks, and any count a page derives — reads this one
 * answer, so no reader asks for a comparison of its own behind its own key.
 *
 * `enabled: false` (the live document on screen) stands the read on the
 * stand-in version and switches every query off.
 */
function useComparedVersion(
  viewing: ViewedVersion | null,
  enabled = true
): ComparedVersionRead {
  const { compare: chosen, setCompare } = useComparedWithAddress();
  const shown = viewing ?? NO_VERSION;
  // One reading of the choice: the version shown, named as its own baseline,
  // says nothing and reads as the default.
  const compare =
    viewing === null || chosen === viewing.versionNo
      ? PREVIOUS_BASELINE
      : chosen;
  // The reads stay mounted while the version is closed, so each opening is
  // named a visit of its own: "the version you last looked at" is asked
  // afresh, never answered from the previous opening.
  const visit = useBaselineVisit(enabled && viewing !== null);
  const offered = useOfferedBaselines(
    shown.scope,
    shown.versionNo,
    enabled && viewing !== null,
    visit
  );
  const comparison = useViewedComparison(shown, compare, offered, enabled);
  const changes = useViewedChanges(shown, comparison, enabled);
  return { compare, setCompare, comparison, offered, changes };
}

/**
 * Holds everything an editor needs to answer a published version, so each
 * editor states the wiring once and neither answers the panel differently.
 *
 * @param fields - the fields the editor draws, system fields included
 * @param takeoverTypes - the takeover field types, from the same source the
 *   live layout used
 * @param valueFields - every field the document declares, where the editor
 *   draws fewer (a plugin's switch keeps some off the type): the version's
 *   values are read over these, so a drawn field conditioned on one it does
 *   not draw is judged on the value the version stored. Defaults to `fields`.
 */
export function useViewedVersion(
  fields: FieldConfig[],
  takeoverTypes: TakeoverType[],
  /** The editor's version in a language; see `DocumentHistoryValue`. */
  versionFor?: (locale: string | null) => Promise<string | undefined>,
  /** The editor a restore puts values back into; see `DocumentHistoryValue`. */
  editor?: EditorRestoreSurface,
  valueFields: FieldConfig[] = fields
): ViewedVersionHost {
  // Which past version the document area is showing, or null for the live
  // document. Held by the component that swaps the document, and published
  // downward because the panel that chooses it is mounted from the header,
  // several levels below.
  const [viewingVersion, setViewingVersion] = useState<ViewedVersion | null>(
    null
  );
  // Published by the history panel while it is mounted, so the version's own
  // actions can offer restoring without a second copy of the permission or the mutation.
  const [restoreAffordance, setRestoreAffordance] =
    useState<RestoreAffordance | null>(null);
  const documentHistory = useMemo<DocumentHistoryValue>(
    () => ({
      viewing: viewingVersion,
      setViewing: setViewingVersion,
      restore: restoreAffordance,
      setRestore: setRestoreAffordance,
      ...(versionFor ? { versionFor } : {}),
      ...(editor ? { editor } : {}),
    }),
    [viewingVersion, restoreAffordance, versionFor, editor]
  );

  // One normalization of the version's snapshot, over EVERY declared field.
  // The layout below renders a filtered subset of it; the form and the held
  // toolbar read the whole map, so condition controllers the layout omits
  // still hold the values the version stored. A failed read's leftover
  // snapshot (a refetch keeps the previous answer beside its error) is not
  // the version's values, so a failed read hands over none.
  const historicalValues = useMemo(() => {
    if (!viewingVersion || viewingVersion.error) return null;
    return snapshotToFormValues(valueFields, viewingVersion.snapshot);
  }, [viewingVersion, valueFields]);

  const historicalFields = useMemo(() => {
    if (!viewingVersion || !historicalValues) return null;
    return computeMainFields(fields, {
      takeoverTypes,
      values: historicalValues,
    });
  }, [viewingVersion, historicalValues, fields, takeoverTypes]);

  // The comparison the version's own frame draws, resolved here: the one
  // reading every consumer shares, instead of each asking behind its own
  // key. While the live document shows the reads are switched off.
  const compared = useComparedVersion(viewingVersion, viewingVersion !== null);

  return {
    viewingVersion,
    documentHistory,
    historicalFields,
    historicalValues,
    compared: viewingVersion === null ? null : compared,
  };
}

/**
 * The controller value a takeover toolbar slot should DISPLAY while a past
 * version is on screen: the version's own value, because the hidden live
 * form's value would label the historical body with today's mode — the one
 * thing on screen that disagrees with the version below it. Undefined while
 * the live document is on screen, so the slot falls back to the live form.
 *
 * A version that never stored the controller resolves to NULL, not undefined:
 * an explicit override with no value, so the slot shows an empty mode rather
 * than silently falling back to the live form's — the two cases mean opposite
 * things and only differ by that one distinction.
 */
export function historicalToolbarValue(
  historicalValues: Record<string, unknown> | null,
  viewingVersion: ViewedVersion | null,
  controllerField: string
): unknown {
  return viewingVersion !== null
    ? (historicalValues?.[controllerField] ?? null)
    : undefined;
}

/**
 * The takeover mode switch, wired for both document editors at once.
 *
 * The plugin slot displays and writes the controller field, so while a past
 * version is on screen it needs the history-aware pair: the version's own
 * value to display, and a write callback that declines. Assembling that pair
 * here is what keeps the two editors from drifting back into hand-rolled
 * copies of it.
 */
function VersionAwareToolbarSlots({
  context,
  controllerField,
  writesHeld,
  viewingVersion,
  historicalValues,
}: {
  context: "collection" | "single";
  controllerField?: string;
  writesHeld: boolean;
  viewingVersion: ViewedVersion | null;
  historicalValues: Record<string, unknown> | null;
}) {
  return (
    <EntryFormToolbarSlots
      context={context}
      controllerField={controllerField}
      writesHeld={writesHeld}
      value={
        controllerField !== undefined
          ? historicalToolbarValue(
              historicalValues,
              viewingVersion,
              controllerField
            )
          : undefined
      }
    />
  );
}

/**
 * The toolbar slot element for one editor, with the history-aware wiring
 * applied. A factory rather than a component so the editor can embed it in
 * its header's `toolbarSlot` without remounting the plugin subtree.
 */
export function versionAwareToolbarSlots(
  host: ViewedVersionHost,
  baseDisabled: boolean,
  context: "collection" | "single",
  controllerField?: string
): ReactNode {
  return (
    <VersionAwareToolbarSlots
      context={context}
      controllerField={controllerField}
      writesHeld={writeActionsHeld(host.viewingVersion, baseDisabled)}
      viewingVersion={host.viewingVersion}
      historicalValues={host.historicalValues}
    />
  );
}

/**
 * A past version's actions on a phone: the moves through its changes, Back to
 * current and Restore this version, in a bar at the bottom, under the thumb.
 * Wider screens carry the same actions in the document bar and the
 * comparison bar, under the same names (on a phone, Restore shows its first
 * word and speaks the whole name).
 */
/**
 * Where the reader is among the changes, in the phone bar's few words. Says
 * "No changes" only once the comparison has answered; while it is read, or if
 * it failed, it says so rather than claiming the versions are the same.
 */
function phonePositionText(
  state: ChangesState,
  changed: number,
  position: number
): string {
  switch (state.kind) {
    case "reading":
      return "Reading…";
    case "failed":
      return "Not read";
    case "refused":
      return "Nothing to compare";
    case "first":
      return "First version";
    case "ready":
      if (changed > 0) return `${position + 1} of ${changed}`;
      // Never "No changes" where the server found a difference.
      return state.whenNone === "system"
        ? "System fields only"
        : state.whenNone === "unseen"
          ? "None you can read"
          : "No changes";
  }
}

export function VersionPhoneBar({
  actions,
  state,
  changed,
  position,
  currentLabel,
  onMove,
}: {
  actions: VersionActions;
  state: ChangesState;
  changed: number;
  position: number;
  /** The change the position is on, named as its field is, for the move's announcement. */
  currentLabel?: string;
  onMove: (delta: -1 | 1) => void;
}) {
  // A move from this bar is said aloud as the wider bar's is: that bar is hidden here.
  const [moved, setMoved] = useState(false);
  const move = (delta: -1 | 1): void => {
    setMoved(true);
    onMove(delta);
  };
  // The moves only where there are changes to move between. With one change
  // or none they could only be disabled, and on a phone their width is what
  // the version's own actions need.
  const movable = changed > 1;
  return (
    <div
      role="toolbar"
      aria-label="Version actions"
      // Wraps deliberately where a narrow phone cannot fit the position and
      // both actions on one row: the actions drop to a row of their own,
      // still whole, rather than running off the edge.
      className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-2 border-t border-border bg-background px-3 py-2 sm:hidden"
    >
      <div className="flex items-center gap-1.5">
        {movable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="px-2"
            aria-label="Previous change"
            onClick={() => move(-1)}
          >
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
        {/* One line always: a position broken over two lines reads as two
            things. */}
        <span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
          {phonePositionText(state, changed, position)}
        </span>
        <ChangeMoveStatus
          moved={moved}
          position={position}
          changed={changed}
          currentLabel={currentLabel}
        />
        {movable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="px-2"
            aria-label="Next change"
            onClick={() => move(1)}
          >
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={actions.returnToCurrent}
        >
          Back to current
        </Button>
        {actions.restore ? (
          <Button
            type="button"
            size="sm"
            disabled={actions.restoreDisabled}
            onClick={actions.restore}
          >
            {/* "Restore" is what fits beside Back to current on a phone; the
                name spoken is the document bar's, which says which document
                state it brings back. The confirmation that follows says what
                happens to the live document. */}
            Restore <span className="sr-only">this version</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The comparison a version's changes are read from, or null for none. */
function baselineOf(viewing: ViewedVersion): number | null {
  return viewing.comparedWith.kind === "version"
    ? viewing.comparedWith.versionNo
    : null;
}

/**
 * The comparison the fields a version holds that the content type no longer
 * has are read from: the one the version view draws, against its predecessor;
 * for a version with none, against the newest in its language, since the
 * server names a removed field by the content type as it is now, whichever
 * pair holds it. None for a version that is both, the only one in its language.
 */
function removedFieldsPairOf(viewing: ViewedVersion | null): {
  from: number | null;
  to: number | null;
} {
  if (!viewing) return { from: null, to: null };
  const baseline = baselineOf(viewing);
  if (baseline !== null) return { from: baseline, to: viewing.versionNo };
  const newest = viewing.newestInLocale ?? null;
  return newest === null
    ? { from: null, to: null }
    : { from: viewing.versionNo, to: newest };
}

/**
 * The fields the version on screen holds that the content type no longer has,
 * as the comparison the version view draws names them: the history's restore
 * lists them disabled. Read from the same comparison, so it is fetched once.
 */
export function useViewedRemovedFields(
  scope: VersionScope,
  viewing: ViewedVersion | null
): ReadonlySet<string> {
  const { from, to } = removedFieldsPairOf(viewing);
  const diff = useVersionDiff({
    scope,
    from,
    to,
    enabled: from !== null && to !== null,
  });
  const data = to === null ? undefined : diffForPair(diff.data, from, to);
  return useMemo(
    () => removedFieldsOf(data ? versionChangesOf(data) : null),
    [data]
  );
}

/**
 * The comparison a version on screen is drawn from: the version it is compared
 * with (null until the server names it, for a baseline only it resolves), the
 * two versions oldest first, and the server's reason where it has nothing to
 * compare with.
 */
interface ViewedComparison {
  /** What the bar compares with, as the history pairs it. */
  comparedWith: Predecessor;
  /** The two versions, oldest first, or null until both are known. */
  pair: { from: number; to: number } | null;
  /** The baseline whose answer filled the pair's comparison, when one did. */
  seededBy?: string;
  /** The server's reason the chosen baseline has nothing to compare with. */
  refusal?: string;
  /** Whether asking the server for the chosen baseline failed otherwise. */
  failed: boolean;
  retry: () => void;
}

/** The server baseline a choice names, or null for the default or a number. */
function namedBaselineOf(compare: ComparisonFrom): string | null {
  return typeof compare === "string" && compare !== PREVIOUS_BASELINE
    ? compare
    : null;
}

/**
 * The version a choice names by number, or null. A version compared with
 * itself says nothing, so an address naming the shown version reads as the
 * default.
 */
function chosenVersionOf(
  compare: ComparisonFrom,
  shown: number
): number | null {
  return typeof compare === "number" && compare !== shown ? compare : null;
}

/** The version the server's answer compares the shown one with, once it is in. */
function answeredVersionOf(
  answer: UseQueryResult<VersionDiff, Error> | undefined,
  shown: number
): number | null {
  const data = answer?.data;
  return data !== undefined && data.to === shown ? data.from : null;
}

/** The version before the shown one, where the history knows it. */
function predecessorVersionOf(viewing: ViewedVersion): number | null {
  return viewing.comparedWith.kind === "version"
    ? viewing.comparedWith.versionNo
    : null;
}

/** What the bar says it compares with, as the history pairs it. */
function comparedWithOf(
  viewing: ViewedVersion,
  chosen: boolean,
  baseline: number | null
): Predecessor {
  if (!chosen) return viewing.comparedWith;
  return baseline !== null
    ? { kind: "version", versionNo: baseline }
    : { kind: "unknown" };
}

/**
 * Two versions oldest first, as the comparison page reads a change: a
 * baseline newer than the version on screen reads as what happened since it.
 */
function oldestFirst(
  baseline: number | null,
  shown: number
): { from: number; to: number } | null {
  return baseline === null
    ? null
    : { from: Math.min(baseline, shown), to: Math.max(baseline, shown) };
}

/** Why the server has nothing for a named baseline, or whether it failed. */
function answerTroubleOf(
  answer: UseQueryResult<VersionDiff, Error> | undefined
): { refusal?: string; failed: boolean } {
  if (answer?.isError !== true) return { failed: false };
  const refusal = baselineRefusalOf(answer.error);
  return refusal !== undefined ? { refusal, failed: false } : { failed: true };
}

/**
 * Resolves the "Compared with" choice to the version it names: the one before
 * the shown version (the default), a version by number, or the version a
 * server baseline answered with.
 */
function useViewedComparison(
  viewing: ViewedVersion,
  compare: ComparisonFrom,
  offered: ReturnType<typeof useOfferedBaselines>,
  enabled = true
): ViewedComparison {
  const shown = viewing.versionNo;
  const named = namedBaselineOf(compare);
  const ownAsk = baselineAskedOnItsOwn(named, enabled);
  const own = useBaselineDiffFor(viewing, ownAsk);
  const answer = namedAnswerOf(named, ownAsk, own, offered);
  const version = chosenVersionOf(compare, shown);
  const baseline = baselineVersionOf(viewing, named, answer, version);
  const trouble = answerTroubleOf(answer);
  return {
    comparedWith: comparedWithOf(
      viewing,
      named !== null || version !== null,
      baseline
    ),
    pair: oldestFirst(baseline, shown),
    ...seededByOf(named, baseline, shown),
    ...(trouble.refusal !== undefined ? { refusal: trouble.refusal } : {}),
    failed: trouble.failed,
    retry: () => void answer?.refetch(),
  };
}

/**
 * The server's answer for a named baseline: the one asked on its own, or
 * the picker's; none for the default or a version by number.
 */
function namedAnswerOf(
  named: string | null,
  ownAsk: string | null,
  own: UseQueryResult<VersionDiff, Error>,
  offered: ReturnType<typeof useOfferedBaselines>
): UseQueryResult<VersionDiff, Error> | undefined {
  if (named === null) return undefined;
  return ownAsk !== null ? own : offered.answers[named];
}

/**
 * The version the shown one is compared with: the one a named baseline's
 * answer names (none until it is in), else the version chosen by number,
 * else the one before it.
 */
function baselineVersionOf(
  viewing: ViewedVersion,
  named: string | null,
  answer: UseQueryResult<VersionDiff, Error> | undefined,
  version: number | null
): number | null {
  return named !== null
    ? answeredVersionOf(answer, viewing.versionNo)
    : (version ?? predecessorVersionOf(viewing));
}

/**
 * The named baseline whose answer fills the pair's comparison: one older
 * than the version shown, which the answer compares in that order.
 */
function seededByOf(
  named: string | null,
  baseline: number | null,
  shown: number
): { seededBy?: string } {
  return named !== null && baseline !== null && baseline < shown
    ? { seededBy: named }
    : {};
}

/**
 * The named baseline asked on its own, or none: one the picker does not ask
 * about (one a link names, say), since the candidates' answers are already
 * in hand. A read held off asks for nothing at all.
 */
function baselineAskedOnItsOwn(
  named: string | null,
  enabled: boolean
): string | null {
  return enabled && named !== null && !CANDIDATE_BASELINES.includes(named)
    ? named
    : null;
}

/** One baseline's answer for the version on screen; null asks for nothing. */
function useBaselineDiffFor(viewing: ViewedVersion, baseline: string | null) {
  return useBaselineDiff({
    scope: viewing.scope,
    baseline,
    to: viewing.versionNo,
  });
}

/**
 * What the version on screen changed against the one it is compared with,
 * read from the same comparison the comparison page draws.
 */
export interface ViewedVersionChanges {
  /** The changes themselves, or null while the comparison has none in hand. */
  changes: VersionChanges | null;
  /**
   * Where reading them stands. The fields the comparison covers readably are
   * `changes.readable`: the membership its total counts, which any narrower
   * count partitions.
   */
  state: ChangesState;
}

/**
 * What the version on screen changed against the one it is compared with,
 * read from the same comparison the comparison page draws.
 *
 * `enabled: false` turns every read off, for a caller that holds the answer
 * from elsewhere and would otherwise ask a second time behind its own key.
 */
function useViewedChanges(
  viewing: ViewedVersion,
  comparison: ViewedComparison,
  enabled = true
) {
  const { pair } = comparison;
  const diff = useVersionDiff({
    scope: viewing.scope,
    from: pair?.from ?? null,
    to: pair?.to ?? null,
    enabled: pair !== null && enabled,
    ...(comparison.seededBy !== undefined
      ? { seededBy: comparison.seededBy }
      : {}),
  });
  // Keyed on the pair: a diff kept on screen from the previous pair while
  // the next loads must not mark this version's fields.
  const data =
    pair === null ? undefined : diffForPair(diff.data, pair.from, pair.to);
  const changes = useMemo(() => (data ? versionChangesOf(data) : null), [data]);
  return { changes, state: viewedChangesState(comparison, diff, changes) };
}

/**
 * Where reading the version's changes stands: the comparison's own trouble
 * first (a refused baseline, a failed answer), then the changes' read.
 */
function viewedChangesState(
  comparison: ViewedComparison,
  diff: { isError: boolean; refetch: () => unknown },
  changes: VersionChanges | null
): ChangesState {
  return changesStateOf({
    comparedWith: comparison.comparedWith,
    failed: diff.isError || comparison.failed,
    retry: () => {
      if (comparison.failed) comparison.retry();
      else void diff.refetch();
    },
    changes,
    ...(comparison.refusal !== undefined
      ? { refusal: comparison.refusal }
      : {}),
  });
}

/** The top-level names a form lays out, in its order. */
function layoutNames(fields: readonly FieldConfig[]): string[] {
  return fields.flatMap(field =>
    "name" in field && typeof field.name === "string" ? [field.name] : []
  );
}

/**
 * The version's fields: its changes marked where they are known, the whole
 * version where they are not yet (or where it is the first), a skeleton while
 * it is read, and a plain refusal if it could not be.
 */
function VersionContent({
  viewing,
  fields,
  values,
  changes,
  order,
  current,
  restoreField,
  comparedWith,
}: {
  viewing: ViewedVersion;
  fields: FieldConfig[];
  values: Record<string, unknown>;
  changes: VersionChanges | null;
  order: readonly string[];
  current: string | null;
  /** "Restore this field" on each changed field, where restore is offered. */
  restoreField?: VersionFieldRestore;
  /** What the version is compared with, as a sentence names it. */
  comparedWith: string;
}) {
  const outerLocale = useEntryLocale();
  const { getLocale, defaultLocale } = useLocalization();
  const [showUnchanged, setShowUnchanged] = useState(false);
  if (viewing.error) {
    // A failed read must not render as an empty document: that is a
    // different and wrong claim about the version.
    return (
      <Alert variant="destructive">
        <AlertDescription>This version could not be loaded.</AlertDescription>
      </Alert>
    );
  }
  if (!versionOnScreen(viewing)) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <span className="sr-only" role="status">
          Loading version {viewing.versionNo}
        </span>
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="flex flex-col gap-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
      </div>
    );
  }
  // A snapshot captured in another language is presented in that language,
  // while every seam that acts on the live editor is withheld from it.
  const snapshotLocale =
    viewing.locale !== null
      ? snapshotLocaleContext(
          outerLocale,
          viewing.locale,
          defaultLocale,
          getLocale
        )
      : outerLocale;
  return (
    <EntryLocaleProvider value={snapshotLocale}>
      {/* No translation-field context: history is opened from inside
          translation mode without the mode exiting, and an inherited source
          would put a "use source" affordance on every historical field —
          writing into the version this area claims is frozen. Empty is the
          context's own answer for "offers nothing". */}
      <TranslationFieldProvider value={{}}>
        {/* What the read held back, so a field whose value was withheld says
            so where the value would be. It wraps both forms: a field is
            withheld whether or not what changed has been read yet. */}
        <WithheldFieldsProvider paths={viewing.withheld}>
          {changes ? (
            <VersionChangesForm
              fields={fields}
              values={values}
              changes={changes}
              order={order}
              current={current}
              showUnchanged={showUnchanged}
              onToggleUnchanged={() => setShowUnchanged(v => !v)}
              comparedWith={comparedWith}
              {...(restoreField ? { restoreField } : {})}
            />
          ) : (
            // Nothing to mark yet (the first version, or while what changed is
            // read): the version reads whole.
            <ReadOnlyDocumentForm fields={fields} values={values} mode="edit" />
          )}
        </WithheldFieldsProvider>
      </TranslationFieldProvider>
    </EntryLocaleProvider>
  );
}

/**
 * "Restore this field" for the version on screen: the same restore as
 * "Restore…", one field at a time, offered only where the history offers
 * restoring and an editor is there to take the value. Each field is judged
 * against the editor as it stands when the version is shown.
 */
function useFieldRestore(
  viewing: ViewedVersion,
  editor: EditorRestoreSurface | undefined,
  restore: RestoreAffordance | null,
  changes: VersionChanges | null
): VersionFieldRestore | undefined {
  // On a page that writes one language, where a shared field is restored
  // instead: the card leads there, as the restore list does.
  const restoreInDocument = useContext(RestoreInDocumentContext);
  const offered = Boolean(
    editor &&
      restore?.canRestore &&
      restoresInEditor(viewing.locale, editor.locale)
  );
  const rows = useMemo(() => {
    if (!offered || !editor || viewing.isLoading || viewing.error) return null;
    const snapshot =
      typeof viewing.snapshot === "object" && viewing.snapshot !== null
        ? (viewing.snapshot as Record<string, unknown>)
        : {};
    return restorePlan({
      fields: editor.fields,
      snapshot,
      current: editor.currentValues(),
      dirty: editor.dirtyFields(),
      withheld: viewing.withheld,
      canEdit: editor.canEdit,
      ...(editor.translatable ? { translatable: editor.translatable } : {}),
      removed: removedFieldsOf(changes),
      // As "Restore…" judges it: a version holding no language restores only
      // its shared fields on a translated document.
      versionLocale: viewing.locale,
    });
  }, [offered, editor, viewing, changes]);
  return useMemo(() => {
    if (!rows || !editor) return undefined;
    const restore = fieldRestoreOf(rows, editor, {
      versionNo: viewing.versionNo,
      savedAt: viewing.about?.createdAt ?? null,
      label: viewing.about?.label ?? null,
    });
    if (restoreInDocument === null) return restore;
    return {
      ...restore,
      inDocument: name => restoreInDocument(name, viewing.versionNo),
    };
  }, [rows, editor, viewing.versionNo, viewing.about, restoreInDocument]);
}

/**
 * "Restore this field" over the rows judged when the version was shown, with
 * whether the person may still change each field judged again as it is read
 * and as it is restored: the document can turn read-only after it was shown
 * (another editor takes it), and the field's restore is then withdrawn as
 * "Restore…" is; and a field read-only when shown is offered once it may be
 * changed again.
 */
export function fieldRestoreOf(
  rows: RestoreRow[],
  editor: EditorRestoreSurface,
  version: { versionNo: number; savedAt: string | null; label?: string | null }
): VersionFieldRestore {
  const byName = new Map(rows.map(row => [row.name, row]));
  const rowNow = (name: string): RestoreRow | undefined => {
    const row = byName.get(name);
    // Only whether the person may change the field moves while the version
    // is on screen; a hidden, removed or language-less field stays as judged.
    if (!row || (row.disabled && row.disabled !== "read-only")) return row;
    if (editor.canEdit(name)) {
      if (!row.disabled) return row;
      // Read-only when shown, changeable now: offered as any changeable
      // field is, with the version's value the plan kept for it.
      const { disabled: _disabled, reason: _reason, ...offered } = row;
      return { ...offered, chosen: true };
    }
    return {
      ...row,
      chosen: false,
      disabled: "read-only",
      reason: restoreRowReason("read-only"),
    };
  };
  return {
    rowFor: rowNow,
    restore: name => {
      const row = rowNow(name);
      if (row?.chosen !== true) return;
      // The row as judged now, so one offered again since it was shown goes in.
      restoreIntoEditor({
        editor,
        rows: [row],
        names: [name],
        versionNo: version.versionNo,
        savedAt: version.savedAt,
        label: version.label ?? null,
      });
    },
  };
}

/**
 * The "Compared with" picker's choices for the version on screen: the version
 * before it (the default), each baseline the server has an answer for, and
 * every other version in its language the history has loaded.
 */
function useCompareChoices(
  viewing: ViewedVersion,
  compare: ComparisonFrom,
  offered: readonly string[]
) {
  const list = useVersions({
    scope: viewing.scope,
    ...(viewing.locale !== null ? { locale: viewing.locale } : {}),
  });
  // In the version's own language, known from the version itself rather
  // than from finding its row: a version beyond the loaded pages still has
  // every loaded version of its language to be compared with.
  const versions = useMemo(() => {
    const rows = list.data?.pages.flatMap(page => page.items) ?? [];
    return rows.filter(
      row =>
        row.versionNo !== null &&
        row.versionNo !== viewing.versionNo &&
        (row.locale ?? null) === viewing.locale
    );
  }, [list.data, viewing.versionNo, viewing.locale]);
  const baselines = useMemo(
    () =>
      baselineOptions({
        offered,
        chosen: compare,
        previousLabel: "The version before it (default)",
      }),
    [offered, compare]
  );
  // Older versions a page at a time, as the history list loads them.
  const loadOlder =
    list.hasNextPage === true && !list.isFetchingNextPage
      ? () => void list.fetchNextPage()
      : undefined;
  return { baselines, versions, loadOlder };
}

/**
 * "Open full comparison": the comparison on screen, on its own page. With the
 * version before it compared, the history's own link (which knows that pair
 * even before the bar does); with another baseline chosen, the pair the bar
 * shows, oldest first, so the page opens on what the reader was reading.
 * Offered only where the history offers it.
 */
function fullComparisonOf(
  viewing: ViewedVersion,
  compare: ComparisonFrom,
  pair: { from: number; to: number } | null,
  historyLink: (() => void) | undefined
): (() => void) | undefined {
  if (historyLink === undefined) return undefined;
  if (compare === PREVIOUS_BASELINE || pair === null) return historyLink;
  const href = versionsHref(viewing.scope, pair, viewing.locale);
  return () => navigateTo(href);
}

/**
 * Where the reader is among the version's changes, in the order its fields
 * are laid out, and the change the position is on, named as its field is in
 * the list below. Another baseline starts again at its first change; a move
 * made while a plugin's tab is open brings the content back first.
 */
function useVersionChangePosition(
  changes: VersionChanges | null,
  fields: FieldConfig[],
  compare: ComparisonFrom
) {
  const layout = useMemo(() => layoutNames(fields), [fields]);
  const order = useMemo(
    () => (changes ? changeOrder(changes, layout) : []),
    [changes, layout]
  );
  const {
    position,
    current,
    move: moveInPlace,
  } = useChangeNavigation(order, String(compare));
  // The bar stays on screen while a plugin's tab is open; a move from it
  // brings the content, where the changes are drawn, back first.
  const move = useMoveShowingContent(moveInPlace);
  const currentNode = current ? changes?.byField.get(current) : undefined;
  const currentLabel = currentNode ? fieldPathLabel(currentNode, 0) : undefined;
  return { order, position, current, move, currentLabel };
}

/**
 * The two sides of a split change, oldest first, named as the bar names
 * them: the version on screen by its name where it has one.
 */
function useSideLabels(
  viewing: ViewedVersion,
  pair: { from: number; to: number } | null
): { before: string; after: string } {
  return useMemo(() => {
    const shownName = viewing.about?.label
      ? `“${viewing.about.label}”`
      : `Version ${viewing.versionNo}`;
    const nameOf = (versionNo: number) =>
      versionNo === viewing.versionNo ? shownName : `Version ${versionNo}`;
    return {
      before: pair ? nameOf(pair.from) : "Before",
      after: pair ? nameOf(pair.to) : shownName,
    };
  }, [pair, viewing.about, viewing.versionNo]);
}

/**
 * The version's comparison bar: what the version is compared with and the
 * choice of another, where reading its changes stands, the moves between
 * them and the ways out. Drawn into the host's banner stack where the host
 * keeps a place for it, without its own card surface there.
 */
function ViewedVersionComparisonBar({
  viewing,
  compared,
  bannerSlot,
  lifecycle,
  layoutToggle,
  position,
  currentLabel,
  onMove,
}: {
  viewing: ViewedVersion;
  compared: ComparedVersionRead;
  bannerSlot: HTMLElement | null;
  lifecycle: boolean | undefined;
  /** The side-by-side toggle, where there is a change to draw either way. */
  layoutToggle: ReactNode;
  position: number;
  currentLabel: string | undefined;
  onMove: (delta: -1 | 1) => void;
}) {
  const { restore } = useDocumentHistory();
  // The picker's write-back, for choosing another baseline; the choice
  // itself and everything resolved from it are the host's one reading,
  // handed down — the write goes to the same address that reading is kept
  // from, so it answers the choice the moment it is made.
  const { compare, setCompare } = compared;
  const { pair, comparedWith } = compared.comparison;
  const choices = useCompareChoices(viewing, compare, compared.offered.offered);
  return (
    <VersionBanner slot={bannerSlot}>
      <VersionComparisonBar
        // Inside the host's band, the bar drops its own card surface.
        {...(bannerSlot
          ? { className: "mb-0 rounded-none border-0 bg-transparent p-0" }
          : {})}
        layoutToggle={layoutToggle}
        versionNo={viewing.versionNo}
        about={viewing.about}
        lifecycle={lifecycle}
        comparedWith={comparedWith}
        pair={pair}
        compare={{
          value: compare,
          options: choices.baselines,
          versions: choices.versions,
          ...(choices.loadOlder ? { loadOlder: choices.loadOlder } : {}),
          onChange: setCompare,
        }}
        changes={compared.changes.state}
        position={position}
        currentLabel={currentLabel}
        onMove={onMove}
        onBackToHistory={restore?.backToHistory}
        onOpenComparison={fullComparisonOf(
          viewing,
          compare,
          pair,
          restore?.compare
        )}
        onCompareCurrent={restore?.compareCurrent}
      />
    </VersionBanner>
  );
}

/**
 * One version on screen: its comparison bar, its fields, and on a phone its
 * actions at the bottom. Keyed by the version, so choosing another starts at
 * its first change with its unchanged fields folded.
 */
function ViewedVersionFrame({
  viewing,
  fields,
  values,
  actionsDisabled,
  bannerSlot,
  compared,
  lifecycle,
}: {
  viewing: ViewedVersion;
  fields: FieldConfig[];
  values: Record<string, unknown>;
  actionsDisabled: boolean;
  bannerSlot: HTMLElement | null;
  /** The comparison read, resolved by the host above this frame. */
  compared: ComparedVersionRead;
  lifecycle: boolean | undefined;
}) {
  const { restore, editor } = useDocumentHistory();
  const actions = useVersionActions(actionsDisabled);
  const { compare } = compared;
  const { changes, state } = compared.changes;
  const restoreField = useFieldRestore(viewing, editor, restore, changes);
  const { order, position, current, move, currentLabel } =
    useVersionChangePosition(changes, fields, compare);
  const [preference, setChangesLayout] = useChangesLayoutPreference();
  const { layout: changesLayout, splittable } = layoutFor(
    preference,
    changes?.byField.values() ?? []
  );
  const sideLabels = useSideLabels(viewing, compared.comparison.pair);
  return (
    // The reader's remembered layout, for every change drawn below.
    <ChangesLayoutProvider value={changesLayout}>
      <SideLabelsProvider value={sideLabels}>
        {/* Room under the last field for the phone's bottom bar, even where it
          wraps to two rows (6rem). The container
          the changes query, as on the comparison page: side by side, each
          change's two sides take columns only where this box has room. */}
        <div className="@container/diff @4xl/content:p-8 pt-6 pb-24 sm:pb-0">
          <ViewedVersionComparisonBar
            viewing={viewing}
            compared={compared}
            bannerSlot={bannerSlot}
            lifecycle={lifecycle}
            layoutToggle={
              order.length > 0 ? (
                <ChangesLayoutToggle
                  layout={changesLayout}
                  onChange={setChangesLayout}
                  splittable={splittable}
                />
              ) : null
            }
            position={position}
            currentLabel={currentLabel}
            onMove={move}
          />
          <VersionContent
            viewing={viewing}
            fields={fields}
            values={values}
            changes={changes}
            order={order}
            current={current}
            comparedWith={comparedWithPhrase(compare)}
            {...(restoreField ? { restoreField } : {})}
          />
          {actions ? (
            <VersionPhoneBar
              actions={actions}
              state={state}
              changed={order.length}
              position={position}
              currentLabel={currentLabel}
              onMove={move}
            />
          ) : null}
        </div>
      </SideLabelsProvider>
    </ChangesLayoutProvider>
  );
}

/**
 * A move among the version's changes that brings the page's content back
 * first where a plugin's tab is open: the changes are drawn in the content,
 * hidden behind the tab, so a move alone would scroll to and focus nothing
 * the reader sees. The move waits until the content is drawn again, then
 * lands as it would have.
 */
function useMoveShowingContent(
  move: (delta: -1 | 1) => void
): (delta: -1 | 1) => void {
  const contentShown = usePlaceContentShown();
  const showContent = useShowPlaceContent();
  // The move asked for while the content was hidden, made once it shows.
  const waiting = useRef<-1 | 1 | null>(null);
  useEffect(() => {
    const delta = waiting.current;
    if (!contentShown || delta === null) return;
    waiting.current = null;
    move(delta);
  }, [contentShown, move]);
  return delta => {
    if (contentShown) {
      move(delta);
      return;
    }
    waiting.current = delta;
    showContent();
  };
}

/**
 * The version's comparison bar, drawn into the host's banner stack when the
 * host keeps a place for it, and in place otherwise.
 *
 * A portal rather than moving the bar up to the host: the bar shares its
 * change navigation (which change is current, moving between them) with the
 * fields below, and that state is the frame's, keyed by the version. Drawn
 * through a portal it keeps that state and sits where the document's other
 * banners are, under the document bar.
 */
function VersionBanner({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) {
  return slot ? createPortal(children, slot) : <>{children}</>;
}

/**
 * The document area: the version while one is published, the editor's own
 * body otherwise.
 *
 * Reading a past version replaces the document rather than opening beside it:
 * the question an editor is asking is how this page read then, and that is
 * answered by the page. The live field tree stays mounted BENEATH the version,
 * hidden and inert — its form is a different one from the snapshot's, so
 * nothing typed here is disturbed and nothing historical can reach a save,
 * while rich-field components (a text editor's undo history, its selection)
 * survive the round trip back to the live document.
 *
 * The version is framed by one comparison bar, and each field it changed is
 * marked; unchanged fields fold away until asked for.
 *
 * @param fields - the RENDERED layout for the version, from the host's
 *   `historicalFields` — a subset of what the version stored
 * @param values - the version's full value map, from the host's
 *   `historicalValues`; the form is built from this so condition controllers
 *   the rendered layout omits still hold the values the version stored
 * @param actionsDisabled - why every write is refused right now (see
 *   `useVersionActions`)
 * @param children - the live document's body, hidden while a version is being
 *   read and rendered normally otherwise
 */
export function ViewedVersionBody({
  fields,
  values,
  actionsDisabled,
  bannerSlot = null,
  compared: comparedFromEditor,
  lifecycle,
  children,
}: {
  fields: FieldConfig[];
  values?: Record<string, unknown>;
  actionsDisabled: boolean;
  /**
   * Whether the document has the Draft/Published lifecycle; the version's
   * label names its state by it. True where the caller cannot say.
   */
  lifecycle?: boolean;
  /**
   * Where the host draws its document banners, for the version's comparison
   * bar to be drawn among them; null draws it at the top of the version.
   */
  bannerSlot?: HTMLElement | null;
  /**
   * The comparison read, resolved by the editor's own host, when it holds
   * one. Absent where the caller does not hold it — the body asks once
   * itself, and the editor's host asks nothing then.
   */
  compared?: ComparedVersionRead;
  children?: ReactNode;
}): JSX.Element {
  const { viewing } = useDocumentHistory();
  // The editors hand the host's one reading down; a caller that does not
  // hold one (the translation page's history) is answered here, with the
  // editor's reads switched off so nothing is asked a second time behind
  // its own key.
  const fallback = useComparedVersion(
    viewing,
    comparedFromEditor === undefined
  );
  const compared = comparedFromEditor ?? fallback;
  return (
    <>
      {/* The live field tree keeps ONE stable parent in both branches, and
          only the wrapper's hidden state toggles: moving the subtree in and
          out of a wrapper would change its React ancestry, which unmounts
          and remounts it — destroying exactly the rich field state (an
          editor's undo history, its selection) that hiding exists to
          preserve. Hidden removes the tree from the accessibility tree and
          from every pointer, so the read-only claim holds. */}
      <div
        aria-hidden={viewing ? true : undefined}
        className={cn(viewing && "hidden")}
      >
        {children}
      </div>
      {viewing ? (
        <ViewedVersionFrame
          key={viewing.versionNo}
          viewing={viewing}
          fields={fields}
          values={values ?? {}}
          actionsDisabled={actionsDisabled}
          bannerSlot={bannerSlot}
          compared={compared}
          lifecycle={lifecycle}
        />
      ) : null}
    </>
  );
}
