"use client";

/**
 * The strip at the top of the Releases page, drawn while any release is
 * stopped or overdue.
 *
 * It names the first few of them, each with its state, linked to its page,
 * when it was due and why it needs attention, says how many there are in all,
 * and leads to the Needs attention tab, where all of them are. What counts as
 * stopped or overdue is the server's rule for that tab, read as the tab reads
 * it, so the strip and the tab always agree.
 *
 * Why a stopped release stopped is what its checks say now, asked of the
 * releases it names in one read, as the list asks of a page of rows: how many
 * of its documents need a fix, or that nothing stops it any longer. An
 * overdue release missed its time, which its state already says. Until the
 * checks first answer, or once they fail, no reason is given rather than a
 * guess. Asked again at each refresh of the strip, the last answer stands
 * until the new one lands, as the list's own readiness does: dropped for the
 * moment of each minute's refresh, every reason would blink.
 *
 * Its time line is the board's own for the Needs attention column, read on
 * the page's chosen clock, so a release's time reads the same in the strip,
 * the list and the board.
 *
 * Not drawn while nothing needs attention, nor while the read is on its way:
 * a strip that appears only to say "nothing" is noise above every visit. A
 * failed read draws nothing either, since the Needs attention tab's own count
 * already says its read failed.
 *
 * @module components/features/releases/ReleaseAttentionStrip
 */
import { useMemo, useState, type JSX } from "react";

import { AlertTriangle } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  useReleasesNeedingAttention,
  useReleasesReadiness,
} from "@admin/hooks/queries/useReleases";
import type { Release, ReleaseReadinessEntry } from "@admin/types/releases";

import { releaseBoardWhen } from "./release-board";
import {
  useReleaseZoneChoice,
  type ReleaseZoneChoice,
} from "./release-calendar-zones";
import { releaseRowStatus, summariseReadiness } from "./release-list";
import { ReleaseStatusBadge } from "./ReleaseListCells";
import { useMinuteClock } from "./useMinuteClock";

/** How many releases the strip names: enough to act on, few enough to stay a strip. */
const STRIP_RELEASES = 3;

/** Where "View all" leads: the Releases list on its Needs attention tab. */
const ATTENTION_TAB_HREF = `${ROUTES.RELEASES}?tab=attention`;

const LINK_CLASS =
  "font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

export interface ReleaseAttentionStripProps {
  /**
   * Called as "View all" is followed, so a page showing its calendar can turn
   * to the list, where the tab it leads to is drawn.
   */
  onShowAll?: () => void;
  /**
   * The zone the page reads its times in, shared with the list and the
   * board; the reader's own zone where the page offers no choice.
   */
  zoneChoice?: ReleaseZoneChoice;
}

/**
 * Why a release the strip names needs attention, or `null` when that is not
 * known: an overdue one missed its time; a stopped one needs as many
 * documents fixed as its checks find, or nothing more than scheduling again.
 */
function attentionReason(
  release: Release,
  status: "stopped" | "overdue",
  checks: ReleaseReadinessEntry | undefined
): string | null {
  if (status === "overdue") return "Missed its time";
  // A release left holding nothing, the hidden counted too, has no document
  // to stop it, so needs no checks to say so.
  const total = release.memberCounts?.total;
  if (total === 0) return "Nothing stops it now";
  if (checks === undefined || !checks.checked) return null;
  const { needFix } = summariseReadiness(total ?? 0, checks);
  if (needFix === 0) return "Nothing stops it now";
  return `${needFix} ${needFix === 1 ? "document needs" : "documents need"} a fix`;
}

/**
 * Whether the strip's read has first answered (or failed), so whether the
 * strip is drawn is known. Kept once known: a later read only refreshes it.
 * The page holds what stands under the strip until then, so a strip drawn
 * once its read lands does not push the tabs and the list down.
 */
export function useAttentionStripKnown(): boolean {
  const read = useReleasesNeedingAttention(STRIP_RELEASES);
  const settled = read.data !== undefined || read.isError;
  const [known, setKnown] = useState(settled);
  if (settled && !known) setKnown(true);
  return known || settled;
}

export function ReleaseAttentionStrip({
  onShowAll,
  zoneChoice,
}: ReleaseAttentionStripProps): JSX.Element | null {
  const read = useReleasesNeedingAttention(STRIP_RELEASES);
  const ownZone = useReleaseZoneChoice();
  const zone = zoneChoice ?? ownZone;
  const now = useMinuteClock();
  // The checks of the stopped releases named, asked in one read, again
  // whenever the strip's own read is. An overdue release's reason is its
  // time, and a release holding nothing has nothing to check.
  const ids = useMemo(
    () =>
      (read.data?.items ?? [])
        .filter(
          release =>
            release.state === "blocked" &&
            (release.memberCounts?.total ?? 0) > 0
        )
        .map(release => release.id),
    [read.data]
  );
  const checks = useReleasesReadiness(ids, read.dataUpdatedAt);
  const total = read.data?.meta.total ?? 0;
  if (read.data === undefined || total === 0) return null;

  const checkOf = (id: string): ReleaseReadinessEntry | undefined =>
    checks.data?.items.find(entry => entry.releaseId === id);
  const rows = read.data.items;
  const more = total - rows.length;
  const heading =
    total === 1
      ? "1 release needs attention"
      : `${total} releases need attention`;

  return (
    // The border at full strength: faded, it fell below the 3:1 a boundary needs against the page.
    <section
      aria-labelledby="release-attention-strip"
      className="mb-6 rounded-md border border-danger-border bg-danger-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2
          id="release-attention-strip"
          className="flex items-center gap-2 text-sm font-semibold text-foreground"
        >
          <AlertTriangle className="size-4 text-destructive" aria-hidden />
          {heading}
        </h2>
        <Link
          href={ATTENTION_TAB_HREF}
          onClick={onShowAll}
          className={`text-sm ${LINK_CLASS}`}
        >
          View all in Needs attention
        </Link>
      </div>
      <ul className="mt-2 flex flex-col gap-1.5">
        {rows.map(release => {
          const status = releaseRowStatus(release, "attention");
          const when = releaseBoardWhen(release, "attention", zone, now);
          const reason =
            status === "stopped" || status === "overdue"
              ? attentionReason(
                  release,
                  status,
                  checks.isError ? undefined : checkOf(release.id)
                )
              : null;
          return (
            // The state and the name on one line, and when and why on a
            // quieter line under them: on a narrow screen a run of "·"
            // pieces wraps with its separators at the start of a line.
            <li key={release.id} className="flex flex-col gap-0.5 text-sm">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <ReleaseStatusBadge status={status} />
                <Link
                  href={buildRoute(ROUTES.RELEASES_DETAIL, { id: release.id })}
                  className={LINK_CLASS}
                >
                  {release.title}
                </Link>
              </span>
              <span className="text-xs text-muted-foreground">
                {when}
                {reason ? (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className="font-medium text-foreground">
                      {reason}
                    </span>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {more > 0 ? (
        <p className="mt-1.5 text-xs text-muted-foreground">and {more} more</p>
      ) : null}
    </section>
  );
}
