"use client";

/**
 * The pieces of the past-version host that `viewed-version-host` keeps in a
 * second file, so neither crosses the source-size limit: the version frame's
 * comparison bar, its change position and side labels, and the small pure
 * helpers behind the baseline answer.
 *
 * @module components/features/versions/viewed-version-pieces
 */

import type { UseQueryResult } from "@tanstack/react-query";
import type { FieldConfig } from "nextly/config";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  usePlaceContentShown,
  useShowPlaceContent,
} from "@admin/components/shared/target-slot/PlaceTabs";
import { useVersions } from "@admin/hooks/queries/useVersions";
import { navigateTo } from "@admin/lib/navigation";
import type { VersionDiff } from "@admin/services/versionApi";

import { fieldPathLabel } from "./diff/field-path";
import {
  useDocumentHistory,
  type ViewedVersion,
} from "./document-history-context";
import { useChangeNavigation } from "./useChangeNavigation";
import { changeOrder, type VersionChanges } from "./version-changes";
import type { useOfferedBaselines } from "./version-pairing";
import { baselineOptions, PREVIOUS_BASELINE } from "./version-pairing";
import type { ComparisonFrom } from "./version-search-params";
import { VersionComparisonBar } from "./VersionComparisonBar";
import { versionsHref } from "./versions-href";
import type { ComparedVersionRead } from "./viewed-version-host";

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

/**
 * The server's answer for a named baseline: the one asked on its own, or
 * the picker's; none for the default or a version by number.
 */
export function namedAnswerOf(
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
export function baselineVersionOf(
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
export function seededByOf(
  named: string | null,
  baseline: number | null,
  shown: number
): { seededBy?: string } {
  return named !== null && baseline !== null && baseline < shown
    ? { seededBy: named }
    : {};
}

/** The top-level names a form lays out, in its order. */
function layoutNames(fields: readonly FieldConfig[]): string[] {
  return fields.flatMap(field =>
    "name" in field && typeof field.name === "string" ? [field.name] : []
  );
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
export function useVersionChangePosition(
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
export function useSideLabels(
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
export function ViewedVersionComparisonBar({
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
