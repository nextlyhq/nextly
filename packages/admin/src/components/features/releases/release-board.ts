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
    ? `${WHEN_LEAD[status]} ${releaseTimeSentence(text, zoneChoiceLabel(zone))}`
    : "Not scheduled";
}

/**
 * The zones the board's releases were scheduled in, each once, for the zone
 * control to offer first: only the columns whose time is a scheduled one,
 * by the same rule the tiles name a zone by.
 */
export function releaseBoardScheduledZones(
  columns: Partial<Record<ReleaseListTab, readonly Pick<Release, "timezone">[]>>
): string[] {
  const zones = new Set<string>();
  for (const [tab, releases] of Object.entries(columns) as [
    ReleaseListTab,
    readonly Pick<Release, "timezone">[],
  ][]) {
    for (const release of releases) {
      const zone = releaseWhenZone(release, tab);
      if (zone) zones.add(zone);
    }
  }
  return [...zones];
}

/** How many of a column's releases the board does not show. */
export function releaseBoardMore(total: number, shown: number): number {
  return Math.max(0, total - shown);
}
