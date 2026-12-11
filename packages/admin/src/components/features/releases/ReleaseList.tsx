"use client";

/**
 * The release list: one table, four tabs.
 *
 * Upcoming, Needs attention, Drafts and Done, each with its count, and every
 * release in exactly one of them. Which tab a release is in is the server's
 * rule (`?tab=`), applied with the search and the single-document filter
 * before paging and counting, so each count is the number its tab pages
 * through and every page is a true page of it.
 *
 * Built from the admin's shared list parts — the tab strip, `ListView` with
 * its toolbar, empty states and pager, and the table's row menu — so it reads
 * and behaves like every other list in the admin.
 *
 * The tab lives in the address (`?tab=attention`), and so does an optional
 * narrowing of Needs attention to one of its parts (`?reason=overdue`), so a
 * count shown elsewhere can link to exactly the releases it counted.
 *
 * @module components/features/releases/ReleaseList
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type JSX,
} from "react";

import {
  CalendarClock,
  CheckCircle2,
  History,
  Pencil,
  Plus,
  Search,
} from "@admin/components/icons";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks";
import { outlineRowsFor } from "@admin/components/shared/loading-frame/list-rows";
import {
  ListToolbarOutline,
  ScreenOutline,
  TableOutline,
} from "@admin/components/shared/loading-frame/outlines";
import type { PaginationProps } from "@admin/components/shared/pagination/types";
import {
  Button,
  Label,
  Skeleton,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@admin/components/ui";
import {
  type NextlyColumn,
  rowActionsName,
} from "@admin/components/ui/table/data-table";
import { ListView, type ListEmpty } from "@admin/components/ui/table/list-view";
import { PAGINATION } from "@admin/constants/pagination";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  useReleaseListPage,
  useReleasesReadiness,
  useReleaseTabCounts,
} from "@admin/hooks/queries/useReleases";
import { useSearchParams } from "@admin/hooks/useSearchParams";
import { setSearchParams } from "@admin/lib/navigation";
import { getSearchParam } from "@admin/lib/search-params";
import { cn } from "@admin/lib/utils";
import {
  RELEASE_LIST_TABS,
  type Release,
  type ReleaseListParams,
  type ReleaseAttentionReason,
  type ReleaseListTab,
} from "@admin/types/releases";

import type { ReleaseZoneChoice } from "./release-calendar-zones";
import {
  RELEASE_TAB_LABEL,
  RELEASE_WHEN_HEADER,
  releaseRowStatus,
  releaseKindShown,
  releaseScheduledZones,
} from "./release-list";
import { ReleaseCalendarZoneControl } from "./ReleaseCalendarZoneControl";
import {
  ReleaseDocumentsCell,
  type ReleaseRowReadiness,
  ReleaseOwnerCell,
  ReleaseStatusBadge,
  ReleaseTitleCell,
  ReleaseWhenCell,
  SINGLES_HIDDEN_EMPTY,
} from "./ReleaseListCells";
import {
  ReleaseRowDialogs,
  rowActionsFor,
  type OpenDialog,
} from "./ReleaseRowMenu";
import { useClampedPage } from "./useClampedPage";
import { useMinuteClock } from "./useMinuteClock";
import { useTabStripOverflow } from "./useTabStripOverflow";

/** The releases list's name: its `registryKey`, and what its row count is kept under. */
const RELEASES_LIST = "releases";

/**
 * Rows per page: the sizes every admin table offers, starting at the middle
 * one, which holds a busy month of launches without scrolling past the pager.
 * The largest is also the most releases one readiness read answers for.
 */
const RELEASE_PAGE_SIZE: number = PAGINATION.TABLE_PAGE_SIZE_OPTIONS[1];
const RELEASE_PAGE_SIZE_OPTIONS = PAGINATION.TABLE_PAGE_SIZE_OPTIONS;

function isListTab(value: string | null): value is ReleaseListTab {
  return (
    value !== null && (RELEASE_LIST_TABS as readonly string[]).includes(value)
  );
}

function isAttentionReason(
  value: string | null
): value is ReleaseAttentionReason {
  return value === "stopped" || value === "overdue";
}

function releaseColumns(
  tab: ReleaseListTab,
  zone: ReleaseZoneChoice,
  now: number,
  readinessOf: (releaseId: string) => ReleaseRowReadiness
): NextlyColumn<Release>[] {
  return [
    {
      name: "title",
      header: "Release",
      hideLabelOnMobile: true,
      cell: ({ row }) => <ReleaseTitleCell release={row} />,
    },
    {
      name: "when",
      header: RELEASE_WHEN_HEADER[tab],
      cell: ({ row }) => (
        <ReleaseWhenCell release={row} tab={tab} zone={zone} now={now} />
      ),
    },
    {
      name: "documents",
      header: "Documents",
      cell: ({ row }) => (
        <ReleaseDocumentsCell
          release={row}
          tab={tab}
          readiness={readinessOf(row.id)}
        />
      ),
    },
    {
      name: "state",
      header: "State",
      cell: ({ row }) => (
        <ReleaseStatusBadge status={releaseRowStatus(row, tab)} />
      ),
    },
    {
      name: "owner",
      header: "Owner",
      cell: ({ row }) => <ReleaseOwnerCell release={row} />,
    },
  ];
}

/**
 * What an empty tab says, and the next step it offers.
 *
 * With no release anywhere, every tab explains what a release is instead:
 * "nothing is scheduled" tells someone who has never made one nothing they can
 * act on.
 */
function emptyStateFor(
  tab: ReleaseListTab,
  {
    anyRelease,
    drafts,
    onCreate,
    onShowDrafts,
  }: {
    anyRelease: boolean;
    drafts: number;
    onCreate?: () => void;
    onShowDrafts: () => void;
  }
): ListEmpty {
  const create = onCreate ? (
    <Button onClick={onCreate}>
      <Plus className="size-4" aria-hidden />
      New release
    </Button>
  ) : undefined;

  if (!anyRelease) {
    return {
      icon: <CalendarClock className="size-5" aria-hidden />,
      title: "Plan your first release",
      description:
        "A release groups documents that should change together at one moment: a launch, an embargo lifting, a price change. Add the documents, pick the time, and they all go live at once.",
      action: create,
    };
  }
  switch (tab) {
    case "upcoming":
      return {
        icon: <CalendarClock className="size-5" aria-hidden />,
        title: "Nothing is scheduled",
        description:
          drafts > 0
            ? "Scheduled releases appear here, the next to go live first. Schedule a draft to put it here."
            : "Scheduled releases appear here, the next to go live first.",
        action:
          drafts > 0 ? (
            <Button variant="outline" onClick={onShowDrafts}>
              View drafts
            </Button>
          ) : (
            create
          ),
      };
    case "attention":
      return {
        icon: <CheckCircle2 className="size-5" aria-hidden />,
        title: "Nothing needs attention",
        description:
          "A release that stops on a problem, or is still waiting ten minutes after its time, appears here so someone can act on it.",
      };
    case "drafts":
      return {
        icon: <Pencil className="size-5" aria-hidden />,
        title: "No drafts",
        description:
          "A new release starts here, and stays here until it is scheduled.",
        action: create,
      };
    case "done":
      return {
        icon: <History className="size-5" aria-hidden />,
        title: "Nothing has run yet",
        description:
          "Releases that went live or were cancelled are kept here, the most recent first.",
      };
  }
}

/**
 * What a tab says when the search or a filter left nothing in it.
 *
 * It names what narrowed the list, so the reader knows the releases are not
 * gone, and offers to undo exactly that.
 */
function filteredEmptyFor(
  tab: ReleaseListTab,
  {
    search,
    reason,
    onClear,
  }: {
    search: string;
    reason: ReleaseAttentionReason | undefined;
    onClear: () => void;
  }
): ListEmpty {
  const label = RELEASE_TAB_LABEL[tab];
  let description: string;
  let clear: string;
  if (search) {
    description = `Nothing in ${label} has “${search}” in its title or description.`;
    clear = "Clear search";
  } else if (reason) {
    description = `No release in ${label} is ${reason} right now.`;
    clear = "Show everything that needs attention";
  } else {
    description = SINGLES_HIDDEN_EMPTY;
    clear = "Show single documents";
  }
  return {
    icon: <Search className="size-5" aria-hidden />,
    title: `No ${label.toLowerCase()} releases match`,
    description,
    action: (
      <Button variant="outline" onClick={onClear}>
        {clear}
      </Button>
    ),
  };
}

/**
 * The count pill's shape, the same whether it holds a count or waits for one.
 * At least two digits wide (`2ch` of tabular figures, plus its padding): the
 * pill waiting for a count cannot know how many digits it will hold, and a
 * count past nine widening its tab once it lands would move every tab after
 * it. A count past 99 still widens it.
 */
const COUNT_PILL =
  "ml-2 inline-flex min-w-[calc(2ch+0.75rem)] justify-center rounded-full px-1.5 text-xs font-medium tabular-nums leading-5";

/**
 * A tab's label with its count drawn as a pill. The pill is hidden from
 * assistive technology, which reads the trigger's own name instead, so the
 * count is announced as "Drafts (2)" rather than run into the word. While the
 * counts are on their way an empty pill holds the count's place, so the tabs
 * do not widen, and the list under them does not move, when they land.
 */
function TabLabel({
  tab,
  count,
  counting,
}: {
  tab: ReleaseListTab;
  count: number | undefined;
  /** Whether the counts are still on their way. */
  counting: boolean;
}) {
  // Needs attention draws its count in the warning tone only while there is
  // something in it: an alarm-coloured zero would ask for attention it does
  // not need.
  const urgent = tab === "attention" && (count ?? 0) > 0;
  return (
    <>
      {RELEASE_TAB_LABEL[tab]}
      {count === undefined && counting ? (
        <span aria-hidden className={cn(COUNT_PILL, "bg-muted")}>
          {"\u00a0"}
        </span>
      ) : null}
      {count === undefined ? null : (
        <>
          {/* A space between the label and its count, which the tab's flex
              layout does not draw: without it the tab's words run together
              ("Upcoming3") and no longer match its spoken name. */}{" "}
          <span
            aria-hidden
            className={cn(
              COUNT_PILL,
              urgent
                ? "bg-danger-text text-danger-surface"
                : "bg-muted text-muted-foreground"
            )}
          >
            {count}
          </span>
        </>
      )}
    </>
  );
}

/**
 * A tab's accessible name: its label, and its count once known, after a
 * comma ("Upcoming, 3"). Never in brackets: a reader may leave out what is
 * bracketed, and the name must hold every word the tab shows, so someone
 * saying "Upcoming 3" reaches it.
 */
function tabName(tab: ReleaseListTab, count: number | undefined): string {
  return count === undefined
    ? RELEASE_TAB_LABEL[tab]
    : `${RELEASE_TAB_LABEL[tab]}, ${count}`;
}

/** The note above a Needs attention list narrowed to one of its parts. */
function reasonNotice(reason: ReleaseAttentionReason | undefined): ReactNode {
  if (!reason) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      Showing only {reason} releases.
      <Button
        variant="link"
        size="sm"
        className="h-auto px-0"
        onClick={() => setSearchParams({ reason: null })}
      >
        Show everything that needs attention
      </Button>
    </p>
  );
}

/**
 * A read that failed, said as a failure, with a way to try again.
 *
 * The admin's own section error state, so it reads like every other failed
 * section. Which read failed decides the words: a failed list is no list at
 * all, while failed counts leave the rows true but the tab totals unknown.
 */
function ReleaseReadFailure({
  listFailed,
  onRetry,
}: {
  listFailed: boolean;
  onRetry: () => void;
}) {
  return (
    <SectionErrorFallback
      title={
        listFailed
          ? "Releases could not be loaded"
          : "Release counts could not be loaded"
      }
      description={
        listFailed
          ? "This is a failed request, not an empty list. Try again in a moment."
          : "The number of releases in each tab is unknown, so a tab that looks empty may not be. Try again in a moment."
      }
      reset={onRetry}
    />
  );
}

/** The pager under a tab, or none for a tab with nothing in it. */
function pagerFor({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}): PaginationProps | undefined {
  if (total === 0) return undefined;
  return {
    currentPage: page,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    totalItems: total,
    pageSize,
    pageSizeOptions: RELEASE_PAGE_SIZE_OPTIONS,
    onPageChange,
    onPageSizeChange,
    itemLabel: total === 1 ? "release" : "releases",
    ariaLabel: "Release pages",
  };
}

/**
 * What the list is being asked, held in one place: the tab and its narrowing
 * from the address, the search, the single-document filter, and the page.
 *
 * The filter is the page's, handed in: it holds for the Calendar and the
 * Board too, and outlives the list while one of them is shown.
 *
 * The page belongs to one question. Held with the question it was chosen for,
 * so a new tab, search, filter or page size starts on its first page in the
 * same render, rather than fetching the old page number of a different list
 * first and resetting after.
 */
function useReleaseListQuestion({
  hideSingles,
  onHideSinglesChange: setHideSingles,
}: Pick<ReleaseListProps, "hideSingles" | "onHideSinglesChange">) {
  const params = useSearchParams();
  const linkedTab = getSearchParam(params, "tab");
  const linkedReason = getSearchParam(params, "reason");
  const tab: ReleaseListTab = isListTab(linkedTab) ? linkedTab : "upcoming";
  // Only Needs attention has parts to narrow to, so a reason carried onto any
  // other tab is ignored rather than sent and refused.
  const reason =
    tab === "attention" && isAttentionReason(linkedReason)
      ? linkedReason
      : undefined;

  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(RELEASE_PAGE_SIZE);
  const kind = releaseKindShown(hideSingles);

  const question = [tab, reason, search, kind, pageSize].join("|");
  const [paging, setPaging] = useState({ question, page: 0 });
  const page = paging.question === question ? paging.page : 0;

  return {
    tab,
    reason,
    search,
    setSearch,
    hideSingles,
    setHideSingles,
    kind,
    pageSize,
    setPageSize,
    page,
    setPage: (next: number) => setPaging({ question, page: next }),
    clearFilters: () => {
      setSearch("");
      setHideSingles(false);
      if (reason) setSearchParams({ reason: null });
    },
  };
}

function goToTab(next: ReleaseListTab) {
  setSearchParams({ tab: next === "upcoming" ? null : next, reason: null });
}

/** The switch that hides single-document releases. */
function HideSinglesSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch
        id="release-hide-singles"
        checked={checked}
        onCheckedChange={onChange}
      />
      <Label
        htmlFor="release-hide-singles"
        className="cursor-pointer whitespace-nowrap text-sm font-normal text-muted-foreground"
      >
        Hide single documents
      </Label>
    </div>
  );
}

/**
 * What the checks say about each release on the page, from ONE read.
 *
 * Asked only for the rows that have something to check: a release with no
 * documents has nothing to be ready, and in Done nothing is left to get
 * ready. The answer is looked up per row by id.
 *
 * The Board's columns read it too, one read per column, handing their
 * releases in as the rows and no placeholder: what a column shows is never a
 * placeholder page. Whether the rows are a placeholder stays with the caller.
 */
export function usePageReadiness(
  tab: ReleaseListTab,
  list: {
    rows: readonly Release[] | undefined;
    readAt: number;
    placeholder: boolean;
  }
): (releaseId: string) => ReleaseRowReadiness {
  // Not asked for a placeholder page: those rows are the last read's, and the
  // read that replaces them asks for its own.
  const rows = list.placeholder ? undefined : list.rows;
  const ids = useMemo(
    () =>
      tab === "done"
        ? []
        : (rows ?? [])
            .filter(row => (row.memberCounts?.total ?? 0) > 0)
            .map(row => row.id),
    [tab, rows]
  );
  // Asked again whenever the list is read again (its poll, or a refresh).
  const read = useReleasesReadiness(ids, list.readAt);
  return useMemo(() => {
    if (read.isError) return () => ({ status: "failed" });
    if (read.data === undefined) return () => ({ status: "pending" });
    const byId = new Map(
      read.data.items.map(entry => [entry.releaseId, entry])
    );
    return (releaseId: string) => {
      const entry = byId.get(releaseId);
      if (entry !== undefined) return { status: "known", entry };
      // While the answer shown is the previous question's, an id it has
      // nothing for is one the new question newly gained: its check is on
      // its way, not made and empty. Only a completed answer with no entry
      // means the check itself gave nothing back.
      return read.isPlaceholderData
        ? { status: "pending" }
        : { status: "known", entry: undefined };
    };
  }, [read.isError, read.data, read.isPlaceholderData]);
}

export interface ReleaseListProps {
  /** Offered only to a caller who may assemble a release. */
  onCreate?: () => void;
  /** Whether "Hide single documents" is on: the page's, for every view. */
  hideSingles: boolean;
  /** Turns "Hide single documents" on or off, for every view. */
  onHideSinglesChange: (hideSingles: boolean) => void;
  /**
   * The zone the list's times are read in: the page's one choice, shared
   * with the Calendar and the Board.
   */
  zoneChoice: ReleaseZoneChoice;
}

/** The list read one tab's question makes. */
function listParamsFor(
  q: ReturnType<typeof useReleaseListQuestion>
): ReleaseListParams {
  const params: ReleaseListParams = {
    tab: q.tab,
    page: q.page + 1,
    limit: q.pageSize,
  };
  if (q.reason) params.reason = q.reason;
  if (q.search) params.search = q.search;
  if (q.kind) params.kind = q.kind;
  return params;
}

/**
 * Whether any release may exist. "None at all" is said only when every count
 * answered zero with no search or filter in force and the page holds none
 * either: a count that has not answered, or failed, is unknown, never zero.
 */
function anyReleaseMayExist(
  q: ReturnType<typeof useReleaseListQuestion>,
  counts: ReturnType<typeof useReleaseTabCounts>,
  pageTotal: number
): boolean {
  if (q.search || q.hideSingles || pageTotal > 0) return true;
  if (counts.isPending || counts.isError) return true;
  return RELEASE_LIST_TABS.some(t => (counts.counts[t] ?? 0) > 0);
}

/**
 * Read the open page again whenever its own tab's count changes.
 *
 * The counts are re-read every minute and the page more slowly when nothing
 * on it is about to run, so a release can move into the open tab (an
 * Upcoming release turning overdue) and be counted beside a page that still
 * says the tab is empty. Following the count, rather than adding a timer of
 * its own, keeps the two telling the same story. A switch of tab is not a
 * change of count: the new tab's page is read anyway.
 */
function useRefreshOnOwnCount(
  tab: ReleaseListTab,
  count: number | undefined,
  refetch: () => unknown
): void {
  const seen = useRef({ tab, count });
  useEffect(() => {
    const before = seen.current;
    seen.current = { tab, count };
    if (before.tab !== tab || before.count === undefined) return;
    if (count !== undefined && count !== before.count) void refetch();
  }, [tab, count, refetch]);
}

/**
 * What one tab of the list reads, and what follows from it: the page and its
 * total, the counts, whether any release exists, and a failure to show.
 */
function useReleaseListData(q: ReturnType<typeof useReleaseListQuestion>) {
  const counts = useReleaseTabCounts({ search: q.search, kind: q.kind });
  const list = useReleaseListPage(listParamsFor(q));
  useRefreshOnOwnCount(q.tab, counts.counts[q.tab], list.refetch);
  useClampedPage(q, list.isPlaceholderData ? undefined : list.data?.meta.total);
  const readiness = usePageReadiness(q.tab, {
    rows: list.data?.items,
    readAt: list.dataUpdatedAt,
    placeholder: list.isPlaceholderData,
  });
  const total = list.data?.meta.total ?? 0;
  // Whether the counts have first answered, and whether the page has too. The
  // toolbar is drawn with the table, once both have: drawn while the outline
  // still stands, it would sit above the outline's own toolbar and push the
  // whole outline down.
  const firstCount = useFirstAnswerPending(counts.isPending);
  const firstAnswer = useFirstAnswerPending(counts.isPending || list.isPending);
  // A failed read is shown as a failure, with a retry, and never as an empty
  // tab: "Nothing needs attention" read from a request that failed tells an
  // editor a stopped release is fine.
  const failed = list.isError || counts.isError;
  return {
    counts,
    list,
    readiness,
    total,
    rows: list.data?.items ?? [],
    anyRelease: anyReleaseMayExist(q, counts, total),
    firstCount,
    firstAnswer,
    failure: failed ? (
      <ReleaseReadFailure
        listFailed={list.isError}
        onRetry={() => {
          void list.refetch();
          counts.refetch();
        }}
      />
    ) : null,
  };
}

/**
 * The list's outline: the table, under the toolbar's outline wherever the
 * list will draw a toolbar with the table. Decided once, when the outline is
 * first drawn: the counts can answer before the page does, and an outline
 * that then dropped its toolbar would draw its table up under the reader.
 * The list replaces the outline whole, which moves nothing.
 */
function ReleaseListOutline({
  toolbar,
  headers,
}: {
  toolbar: boolean;
  headers: readonly ReactNode[];
}): JSX.Element {
  const [drawsToolbar] = useState(toolbar);
  return (
    <ScreenOutline>
      <div className="space-y-4">
        {drawsToolbar ? <ListToolbarOutline /> : null}
        <TableOutline
          headers={headers}
          rows={outlineRowsFor(RELEASES_LIST)}
          list={RELEASES_LIST}
        />
      </div>
    </ScreenOutline>
  );
}

/**
 * The release list's outline drawn before the page knows what stands above
 * it (whether the attention strip is drawn): the tab strip and the list, as
 * the list's own outline draws them, so the list replaces it whole and
 * nothing that was drawn is pushed down when the strip arrives above.
 */
export function ReleaseBodyOutline(): JSX.Element {
  // Only the headers are read, so any zone will do; nothing is drawn in it.
  const headers = releaseColumns(
    "upcoming",
    { zone: "UTC", reader: "UTC", onChange: () => undefined },
    0,
    () => ({ status: "pending" })
  ).map(column => column.header);
  return (
    <ScreenOutline>
      <div className="space-y-6">
        {/* The tab strip's height, under its rule, as the strip draws it. */}
        <div className="flex h-10 items-center gap-6 border-b border-border">
          {RELEASE_LIST_TABS.map(tab => (
            <Skeleton key={tab} still className="h-3.5 w-20" />
          ))}
        </div>
        <div className="space-y-4">
          <ListToolbarOutline />
          <TableOutline
            headers={headers}
            rows={outlineRowsFor(RELEASES_LIST)}
            list={RELEASES_LIST}
          />
        </div>
      </div>
    </ScreenOutline>
  );
}

/**
 * Whether a read is still waiting for its first answer. Once it has answered,
 * a later read (the same question asked again, or a new one) is a recount,
 * and what was drawn from the first answer stays.
 */
function useFirstAnswerPending(pending: boolean): boolean {
  const [answered, setAnswered] = useState(!pending);
  if (!pending && !answered) setAnswered(true);
  return pending && !answered;
}

/**
 * The list toolbar's search and filter, offered once any release exists, and
 * held back altogether while the counts that decide it, or the page it is
 * drawn above, have not first answered.
 */
function toolbarFor(
  q: ReturnType<typeof useReleaseListQuestion>,
  anyRelease: boolean,
  searching: boolean,
  held: boolean,
  zoneControl: ReactNode
) {
  if (held) return {};
  if (!anyRelease) return { search: undefined, inlineFilters: undefined };
  return {
    search: {
      value: q.search,
      onChange: q.setSearch,
      placeholder: "Search by title or description",
      isLoading: searching,
    },
    inlineFilters: (
      <>
        <HideSinglesSwitch
          checked={q.hideSingles}
          onChange={q.setHideSingles}
        />
        {/* Beside the search, as drawn: the zone every time below is in. */}
        {zoneControl}
      </>
    ),
  };
}

/** The tab strip, its counts, and the fades where tabs run past its edge. */
function ReleaseTabStrip({
  tab,
  counts,
  counting,
}: {
  tab: ReleaseListTab;
  counts: Record<ReleaseListTab, number | undefined>;
  /** Whether the counts are still on their way. */
  counting: boolean;
}) {
  const strip = useTabStripOverflow(tab);
  return (
    <div ref={strip.ref} className="relative">
      <TabsList
        scrollable
        aria-label="Releases by state"
        className="justify-start"
      >
        {RELEASE_LIST_TABS.map(t => (
          <TabsTrigger key={t} value={t} aria-label={tabName(t, counts[t])}>
            <TabLabel tab={t} count={counts[t]} counting={counting} />
          </TabsTrigger>
        ))}
      </TabsList>
      {/* A fade where tabs run past the edge, so a cut-off tab reads as more
          to scroll to rather than as the end of the strip. Stops a pixel short
          of the rail, which stays drawn the full width. */}
      {strip.edges.start ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 bottom-px left-0 w-10 bg-gradient-to-r from-background to-transparent"
        />
      ) : null}
      {strip.edges.end ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 bottom-px right-0 w-10 bg-gradient-to-l from-background to-transparent"
        />
      ) : null}
    </div>
  );
}

export function ReleaseList({
  onCreate,
  hideSingles,
  onHideSinglesChange,
  zoneChoice,
}: ReleaseListProps): JSX.Element {
  const q = useReleaseListQuestion({ hideSingles, onHideSinglesChange });
  const data = useReleaseListData(q);
  const { counts, list, rows, total, anyRelease, failure } = data;
  const now = useMinuteClock();
  const columns = useMemo(
    () => releaseColumns(q.tab, zoneChoice, now, data.readiness),
    [q.tab, zoneChoice, now, data.readiness]
  );
  // The zones this page's releases were scheduled in, offered first.
  const scheduledZones = useMemo(
    () => releaseScheduledZones({ [q.tab]: rows }),
    [rows, q.tab]
  );
  const at = useMemo(() => new Date(now), [now]);
  const zoneControl = (
    <ReleaseCalendarZoneControl
      zone={zoneChoice.zone}
      readerZone={zoneChoice.reader}
      scheduledZones={scheduledZones}
      at={at}
      onChange={zoneChoice.onChange}
    />
  );

  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const openDialog = (next: OpenDialog) => {
    setDialog(next);
    setDialogOpen(true);
  };

  // Whether any release exists decides the toolbar, so until the counts first
  // say, the toolbar and the table stand as one outline the answer replaces
  // whole: a toolbar drawn on a guess and then taken away would move the list.
  // A later recount (a search, the filter) keeps the toolbar it already has,
  // so the search box keeps its focus and text; only the pills wait.
  const { firstCount, firstAnswer } = data;
  const panel = (
    <ListView<Release>
      {...toolbarFor(
        q,
        anyRelease,
        list.isFetching && Boolean(q.search),
        firstAnswer,
        zoneControl
      )}
      skeleton={
        <ReleaseListOutline
          // The toolbar's place, while the real toolbar is held back to come
          // with the table and a release may exist: the counts unknown, or
          // saying one does (a revisit with the counts kept and the page not
          // yet read, say). Once the list has first answered the real toolbar
          // stays drawn above a later outline (another tab's first page), so
          // that outline holds no second one.
          toolbar={anyRelease && firstAnswer}
          headers={columns.map(column => column.header)}
        />
      }
      hasActiveFilters={q.hideSingles || Boolean(q.reason)}
      columns={columns}
      rows={rows}
      getRowId={release => release.id}
      rowHref={release =>
        buildRoute(ROUTES.RELEASES_DETAIL, { id: release.id })
      }
      primaryColumn="title"
      rowActions={release => rowActionsFor(release, openDialog)}
      rowActionsLabel={release => rowActionsName(release.title)}
      registryKey={RELEASES_LIST}
      ariaLabel={`${RELEASE_TAB_LABEL[q.tab]} releases`}
      loading={list.isPending || firstCount}
      error={null}
      empty={emptyStateFor(q.tab, {
        anyRelease,
        drafts: counts.counts.drafts ?? 0,
        onCreate,
        onShowDrafts: () => goToTab("drafts"),
      })}
      emptyFiltered={filteredEmptyFor(q.tab, {
        search: q.search,
        reason: q.reason,
        onClear: q.clearFilters,
      })}
      slots={{
        beforeList: failure,
        beforeTable: reasonNotice(q.reason),
      }}
      pagination={pagerFor({
        total,
        page: q.page,
        pageSize: q.pageSize,
        onPageChange: q.setPage,
        onPageSizeChange: q.setPageSize,
      })}
    />
  );
  // With no rows to keep, a failure stands in the list's place rather than
  // above an empty state that would contradict it.
  const body = failure && rows.length === 0 ? failure : panel;

  return (
    <>
      <Tabs
        value={q.tab}
        onValueChange={next => isListTab(next) && goToTab(next)}
      >
        <ReleaseTabStrip
          tab={q.tab}
          counts={counts.counts}
          counting={counts.isPending}
        />
        {/* One panel per tab for the tablist's own wiring; only the open
            tab's panel holds the list. */}
        {RELEASE_LIST_TABS.map(t => (
          <TabsContent key={t} value={t} className="mt-6">
            {t === q.tab ? body : null}
          </TabsContent>
        ))}
      </Tabs>

      <ReleaseRowDialogs
        dialog={dialog}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      />
    </>
  );
}
