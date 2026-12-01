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
  releaseRowStatus,
  releaseWhenInstant,
  releaseWhenZone,
  type ReleaseRowStatus,
} from "./release-list";
import { releaseTimeSentence, releaseTimeText } from "./release-time";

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

/** How many of a column's releases the board does not show. */
export function releaseBoardMore(total: number, shown: number): number {
  return Math.max(0, total - shown);
}
