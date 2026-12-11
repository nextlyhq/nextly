"use client";

/**
 * The Releases Board: the list's four tabs as columns, side by side.
 *
 * Read-only on purpose. A release changes column by itself, when its moment
 * passes or its run stops, so dragging one between columns would add nothing
 * and could schedule or publish by accident. A tile opens the release, where
 * every action is offered with its checks.
 *
 * Each column reads its own tab through the list's read, a few releases with
 * the tab's true count, and leads to the rest in the List view, on that tab.
 *
 * @module components/features/releases/ReleaseBoard
 */

import { useMemo, type JSX } from "react";

import { AlertCircle } from "@admin/components/icons";
import { Button, Skeleton } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  useReleaseBoardColumn,
  useReleasesReadiness,
} from "@admin/hooks/queries/useReleases";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { cn } from "@admin/lib/utils";
import type {
  Release,
  ReleaseKind,
  ReleaseListTab,
} from "@admin/types/releases";

import {
  RELEASE_BOARD_COLUMNS,
  RELEASE_BOARD_LIMIT,
  releaseBoardMore,
  releaseBoardReadiness,
  releaseBoardWhen,
  type ReleaseBoardReadiness,
} from "./release-board";
import type { ReleaseZoneChoice } from "./release-calendar-zones";
import {
  documentCount,
  releaseOwnerView,
  releaseRowStatus,
  releaseScheduledZones,
} from "./release-list";
import { ReleaseCalendarZoneControl } from "./ReleaseCalendarZoneControl";
import {
  ReleaseStatusBadge,
  SINGLES_HIDDEN_EMPTY,
  SingleDocumentMark,
  type ReleaseRowReadiness,
} from "./ReleaseListCells";
import { useMinuteClock } from "./useMinuteClock";

export interface ReleaseBoardProps {
  /** Turns the page to the List view, on `tab`: where a column's rest is. */
  onShowTab: (tab: ReleaseListTab) => void;
  /**
   * The zone the board's times are read in: the page's one choice, shared
   * with the List and the Calendar.
   */
  zoneChoice: ReleaseZoneChoice;
  /**
   * Only releases of this kind, as the list is filtered: `release` while
   * "Hide single documents" is on. Asked of the server, so each column
   * count and its "+N more" count only what the column can show.
   */
  kind?: ReleaseKind;
}

export function ReleaseBoard({
  onShowTab,
  kind,
  zoneChoice,
}: ReleaseBoardProps): JSX.Element {
  const now = useMinuteClock();
  // The zones the board's scheduled releases were set in, offered first in
  // the zone control. The same reads the Scheduled and Needs attention
  // columns make, so they cost no request of their own.
  const upcoming = useReleaseBoardColumn("upcoming", RELEASE_BOARD_LIMIT, kind);
  const attention = useReleaseBoardColumn(
    "attention",
    RELEASE_BOARD_LIMIT,
    kind
  );
  // One instant per minute, so the open zone list's offsets are not worked
  // out again on every render.
  const at = useMemo(() => new Date(now), [now]);
  const scheduledZones = useMemo(
    () =>
      releaseScheduledZones({
        upcoming: upcoming.data?.items ?? [],
        attention: attention.data?.items ?? [],
      }),
    [upcoming.data, attention.data]
  );
  return (
    <div className="flex flex-col gap-3">
      {/* The calendar's own control, above the board: the zone it names is
          the one every tile's time is read in. */}
      <div className="flex justify-end">
        <ReleaseCalendarZoneControl
          zone={zoneChoice.zone}
          readerZone={zoneChoice.reader}
          scheduledZones={scheduledZones}
          at={at}
          onChange={zoneChoice.onChange}
        />
      </div>
      {/* Four columns where there is room, two on a tablet, one on a phone:
          each column stands on its own, so a narrow screen stacks them in
          order. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {RELEASE_BOARD_COLUMNS.map(column => (
          <BoardColumn
            key={column.tab}
            tab={column.tab}
            label={column.label}
            kind={kind}
            zone={zoneChoice}
            now={now}
            onShowTab={onShowTab}
          />
        ))}
      </div>
    </div>
  );
}

function BoardColumn({
  tab,
  label,
  kind,
  zone,
  now,
  onShowTab,
}: {
  tab: ReleaseListTab;
  label: string;
  kind: ReleaseKind | undefined;
  zone: ReleaseZoneChoice;
  now: number;
  onShowTab: (tab: ReleaseListTab) => void;
}) {
  // The list's own read of this tab, every column on the fast cadence, so a
  // release moves column on the board as soon as it moves tab in the list.
  const read = useReleaseBoardColumn(tab, RELEASE_BOARD_LIMIT, kind);
  const releases = read.data?.items ?? [];
  const readinessOf = useColumnReadiness(tab, releases, read.dataUpdatedAt);
  const total = read.data?.meta.total;
  const more =
    total === undefined ? 0 : releaseBoardMore(total, releases.length);
  return (
    <section
      aria-label={label}
      className="flex min-h-[12rem] flex-col gap-2 rounded-lg border border-border bg-card p-2.5"
    >
      <h2 className="flex items-center gap-1.5 px-1 pt-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
        {total !== undefined ? (
          <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-foreground">
            {total}
          </span>
        ) : null}
      </h2>
      <BoardColumnBody
        read={read}
        tab={tab}
        kind={kind}
        zone={zone}
        now={now}
        readinessOf={readinessOf}
      />
      {more > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => onShowTab(tab)}
        >
          +{more} more
        </Button>
      ) : null}
    </section>
  );
}

/**
 * What the checks say about each release in a column, from ONE read, as the
 * list reads a page: asked only for the releases with something to check (a
 * release with no documents has nothing to be ready, and in Done nothing is
 * left to get ready), and asked again whenever the column is read again.
 */
function useColumnReadiness(
  tab: ReleaseListTab,
  releases: readonly Release[],
  readAt: number
): (releaseId: string) => ReleaseRowReadiness {
  const ids = useMemo(
    () =>
      tab === "done"
        ? []
        : releases
            .filter(release => (release.memberCounts?.total ?? 0) > 0)
            .map(release => release.id),
    [tab, releases]
  );
  const read = useReleasesReadiness(ids, readAt);
  return useMemo(() => {
    if (read.isError) return () => ({ status: "failed" });
    if (read.data === undefined) return () => ({ status: "pending" });
    const byId = new Map(
      read.data.items.map(entry => [entry.releaseId, entry])
    );
    return (releaseId: string) => ({
      status: "known",
      entry: byId.get(releaseId),
    });
  }, [read.isError, read.data]);
}

/**
 * What a column holds under its heading: its releases, or why there are
 * none to draw (still loading, not loaded, or nothing in the tab).
 */
function BoardColumnBody({
  read,
  tab,
  kind,
  zone,
  now,
  readinessOf,
}: {
  read: ReturnType<typeof useReleaseBoardColumn>;
  tab: ReleaseListTab;
  kind: ReleaseKind | undefined;
  zone: ReleaseZoneChoice;
  now: number;
  readinessOf: (releaseId: string) => ReleaseRowReadiness;
}) {
  const releases = read.data?.items ?? [];
  if (read.isLoading) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (read.isError && read.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-2 px-1 py-2">
        <p className="text-sm text-muted-foreground">
          These releases could not be loaded.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void read.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (releases.length === 0) {
    return (
      <p className="px-1 py-2 text-sm text-muted-foreground">
        {/* With single documents hidden, the List's words: the column is
              not empty for want of releases, and says what left them out. */}
        {kind === "release" ? SINGLES_HIDDEN_EMPTY : "Nothing here"}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {releases.map(release => (
        <li key={release.id}>
          <BoardTile
            release={release}
            tab={tab}
            zone={zone}
            now={now}
            readiness={readinessOf(release.id)}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * One release: its title (marked when it holds one document, as its row in
 * the list is), when it moves, its documents and its owner, and one line on
 * whether it is ready, or why it stopped. Where the column alone does not say
 * how it stands (stopped or overdue, published or cancelled), its status as
 * the list draws it.
 */
function BoardTile({
  release,
  tab,
  zone,
  now,
  readiness,
}: {
  release: Release;
  tab: ReleaseListTab;
  zone: ReleaseZoneChoice;
  now: number;
  readiness: ReleaseRowReadiness;
}) {
  const { user: me } = useDashboardUser();
  const owner = releaseOwnerView({
    createdBy: release.createdBy,
    owner: release.owner,
    me,
  });
  const status = releaseRowStatus(release, tab);
  const showsStatus = tab === "attention" || tab === "done";
  const documents =
    release.memberCounts === undefined
      ? null
      : documentCount(release.memberCounts.total);
  return (
    <Link
      href={buildRoute(ROUTES.RELEASES_DETAIL, { id: release.id })}
      // Hovered in the muted surface the calendar's chips use: the accent
      // surface takes a site's brand colour, which the tile's muted text
      // does not hold its contrast on.
      className="flex flex-col gap-1 rounded-md border border-border bg-background p-2.5 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* The title and the mark on one line where they fit. The space
          between them is for the link name: without it a screen reader
          runs the title and the mark together as one word. */}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">{release.title}</span>{" "}
        {release.kind === "single" ? <SingleDocumentMark /> : null}
      </span>{" "}
      {showsStatus ? (
        <span className="self-start">
          <ReleaseStatusBadge status={status} />
        </span>
      ) : null}
      <span className="text-xs text-muted-foreground">
        {releaseBoardWhen(release, tab, zone, now)}
      </span>
      <span className="text-xs text-muted-foreground">
        {[documents, owner.label].filter(Boolean).join(" · ")}
      </span>{" "}
      {/* The space keeps the readiness words apart from the owner's name in
          the link's name, as the one after the title does. */}
      <TileReadiness
        readiness={releaseBoardReadiness(release, tab, readiness)}
      />
    </Link>
  );
}

/**
 * A tile's readiness line. Something to do is drawn in the danger text with
 * its icon, as the list's "needs a fix" is; the words carry it, and the
 * colour only repeats them. While the check is on its way, a line as tall as
 * the words it stands for, so the tile keeps its height when they come.
 */
function TileReadiness({ readiness }: { readiness: ReleaseBoardReadiness }) {
  if (readiness.kind === "none") return null;
  if (readiness.kind === "pending") {
    return (
      <span className="flex h-4 items-center">
        <Skeleton className="h-2.5 w-24" aria-busy="true" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex items-center gap-1 text-xs",
        readiness.needsAction
          ? "font-medium text-danger-text"
          : "text-muted-foreground"
      )}
    >
      {readiness.needsAction ? (
        <AlertCircle className="size-3 shrink-0" aria-hidden />
      ) : null}
      {readiness.text}
    </span>
  );
}
