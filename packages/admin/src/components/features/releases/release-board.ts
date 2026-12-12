/**
 * What the Releases Board says, as plain functions: its columns and the line
 * each release's tile reads.
 *
 * The board is the list's four tabs side by side, so every column is a tab
 * and every rule about where a release belongs is the server's, read through
 * the same tab query the list pages through. Nothing here decides a column.
 *
 * @module components/features/releases/release-board
 */
import type { Release, ReleaseListTab } from "@admin/types/releases";

import {
  zoneChoiceLabel,
  type ReleaseZoneChoice,
} from "./release-calendar-zones";
import {
  describeNeedFix,
  describeReadiness,
  releaseRowStatus,
  releaseWhenInstant,
  releaseWhenZone,
  summariseReadiness,
  type ReleaseRowStatus,
} from "./release-list";
import { describeStopReason } from "./release-problems";
import { releaseTimeSentence, releaseTimeText } from "./release-time";
import type { ReleaseRowReadiness } from "./ReleaseListCells";

/** How many releases a column shows before it leads to the rest in the list. */
export const RELEASE_BOARD_LIMIT = 8;

/**
 * The columns, in the order a release moves through them, each named for the
 * state its releases are in: a column holds releases, where a tab is a place
 * the list can be turned to.
 */
export const RELEASE_BOARD_COLUMNS: readonly {
  tab: ReleaseListTab;
  label: string;
}[] = [
  { tab: "drafts", label: "Draft" },
  { tab: "upcoming", label: "Scheduled" },
  { tab: "attention", label: "Needs attention" },
  { tab: "done", label: "Done" },
];

/** What a tile says before its time, by where the release stands. */
const WHEN_LEAD: Record<ReleaseRowStatus, string> = {
  scheduled: "Goes live",
  overdue: "Was due",
  stopped: "Was due",
  draft: "Created",
  published: "Went live",
  cancelled: "Cancelled",
};

/**
 * What a release's time is called before it, by where the release stands:
 * a stopped one stopped before its time (the server stops a release as soon
 * as a problem appears) is still due then, so "Was due" only once that time
 * has passed. The board, the strip above the Releases page and a release's
 * own page all ask this, so they call one moment the same thing.
 */
export function releaseWhenLead(
  status: ReleaseRowStatus,
  scheduledAt: string | null | undefined,
  now: number
): string {
  if (status === "stopped" && scheduledAt && Date.parse(scheduledAt) > now) {
    return "Due";
  }
  return WHEN_LEAD[status];
}

/**
 * A tile's time line: what happens or happened, and when, in the zone chosen
 * above the board ("Goes live 28 Nov 2026, 09:00"), with the release's own
 * zone beside it where its clock reads differently, as the list's row says
 * it. The instant and its zone are the list's own for the tab, so the board
 * and the list never name a different moment.
 */
export function releaseBoardWhen(
  release: Pick<
    Release,
    | "state"
    | "scheduledAt"
    | "publishedAt"
    | "createdAt"
    | "updatedAt"
    | "timezone"
  >,
  tab: ReleaseListTab,
  zone: ReleaseZoneChoice,
  now: number
): string {
  const status = releaseRowStatus(release, tab);
  const text = releaseTimeText(releaseWhenInstant(release, tab), {
    readerZone: zone.zone,
    scheduledZone: releaseWhenZone(release, tab),
    now,
  });
  return text
    ? `${releaseWhenLead(status, release.scheduledAt, now)} ${releaseTimeSentence(text, zoneChoiceLabel(zone))}`
    : "Not scheduled";
}

/**
 * A tile's one readiness line: nothing, a line still being checked, or the
 * words, and whether they say something needs doing.
 */
export type ReleaseBoardReadiness =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "words"; text: string; needsAction: boolean };

/**
 * What a tile says about whether its release is ready, in the list row's own
 * words: "All 3 ready", "1 needs a fix", "Open to check" for a release too
 * large for the page's check, "Could not check" where the check failed. A
 * stopped release says instead why it stopped, where one problem explains it
 * ("Author can no longer publish 1 document"), and how many documents need a
 * fix where none does alone.
 *
 * Nothing for a release in Done, which has nothing left to get ready, or one
 * with no documents, which has nothing to check: the row says neither.
 */
export function releaseBoardReadiness(
  release: Pick<Release, "state" | "memberCounts">,
  tab: ReleaseListTab,
  readiness: ReleaseRowReadiness
): ReleaseBoardReadiness {
  const total = release.memberCounts?.total ?? 0;
  if (tab === "done" || total === 0) return { kind: "none" };
  if (readiness.status === "pending") return { kind: "pending" };
  const entry = readiness.status === "known" ? readiness.entry : undefined;
  if (entry === undefined) {
    return { kind: "words", text: "Could not check", needsAction: false };
  }
  if (!entry.checked) {
    return { kind: "words", text: "Open to check", needsAction: false };
  }
  const summary = summariseReadiness(total, entry);
  if (releaseRowStatus(release, tab) === "stopped") {
    const reason = describeStopReason(entry);
    if (reason !== null) {
      return { kind: "words", text: reason, needsAction: true };
    }
  }
  if (summary.needFix > 0) {
    return {
      kind: "words",
      text: describeNeedFix(summary.needFix),
      needsAction: true,
    };
  }
  return {
    kind: "words",
    text: describeReadiness(summary),
    needsAction: false,
  };
}

/** How many of a column's releases the board does not show. */
export function releaseBoardMore(total: number, shown: number): number {
  return Math.max(0, total - shown);
}
