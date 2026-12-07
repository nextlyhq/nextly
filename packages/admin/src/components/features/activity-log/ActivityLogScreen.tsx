"use client";

import { useMemo, useState, type JSX, type ReactNode } from "react";

import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { useCollectionLabel } from "@admin/components/features/widgets/frame/collection-label";
import {
  useActivityLog,
  useActivityLogFilters,
  type ActivityLogResult,
} from "@admin/hooks/queries/useActivityLog";
import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { useSearchParams } from "@admin/hooks/useSearchParams";
import type { SearchParams } from "@admin/lib/search-params";

import type { ControlNames } from "./activity-filter-options";
import {
  NO_FILTERS,
  isFiltered,
  openRowOf,
  parseActivityLogAddress,
  readParamsOf,
  serializeActivityLogFilters,
  type ActivityLogFilters as Filters,
  type FilterNames,
} from "./activity-log-address";
import {
  dayKeyOf,
  dayLabel,
  zoneLabel,
  type SiteClock,
} from "./activity-log-time";
import type {
  ActivityLogChoice,
  ActivityLogFilterChoices,
} from "./activity-log-types";
import {
  rowViewOf,
  sessionWords,
  type RowContext,
  type RowView,
} from "./activity-row-model";
import type { TargetRef } from "./activity-sentences";
import { ActivityDetailPanel, type DetailContext } from "./ActivityDetailPanel";
import {
  ActivityLogBody,
  CountLine,
  ListNotes,
  LoadMoreFooter,
  bodyStateOf,
} from "./ActivityLogBody";
import { ActivityLogFilters } from "./ActivityLogFilters";
import { ActivityLogList } from "./ActivityLogList";
import { RetentionLine } from "./RetentionLine";
import {
  useLoadMore,
  useOpenRow,
  useRefusedFilters,
  useTargetHref,
  writeFilters,
} from "./use-activity-log-page";

/** The width from which the filters sit inline and rows keep a time column. */
const WIDE_QUERY = "(min-width: 1024px)";

/**
 * What the header's actions are handed: the view as it stands, so an action
 * (an export) can act on exactly what the page shows.
 */
export interface ActivityLogView {
  filters: Filters;
  /** The read's parameters for these filters, measured now. */
  readParams: () => URLSearchParams;
  loading: boolean;
  failed: boolean;
  /** Nothing to show and nothing filtered: a new site's log. */
  empty: boolean;
  filtered: boolean;
  names: FilterNames;
}

export interface ActivityLogScreenProps {
  /** The header's actions, given the view as it stands. None by default. */
  actions?: (view: ActivityLogView) => ReactNode;
}

/** A URL's query as `URLSearchParams`, every repeated value kept. */
function paramsOf(params: SearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    for (const each of Array.isArray(value) ? value : [value]) {
      out.append(key, each);
    }
  }
  return out;
}

/** The names the chips and selects need, from the read's choices and loaded rows. */
function namesOf(
  choices: ActivityLogFilterChoices | undefined,
  rows: readonly RowView[],
  collection: (slug: string) => string,
  today: string
): FilterNames & ControlNames {
  const labelIn = (
    list: readonly { id: string; label: string }[] | undefined,
    id: string
  ) => list?.find(choice => choice.id === id)?.label;
  return {
    today,
    collection,
    type: id => labelIn(choices?.types, id) ?? id,
    source: id => labelIn(choices?.sources, id) ?? id,
    action: id => labelIn(choices?.actions, id) ?? id,
    who: value => {
      const [kind, ...rest] = value.split(":");
      const id = rest.join(":");
      if (kind === "user") return labelIn(choices?.who.people, id);
      const key = labelIn(choices?.who.keys, id);
      return key ? `API key ${key}` : undefined;
    },
    target: value => {
      const [kind, ...rest] = value.split(":");
      const id = rest.join(":");
      const targets = choices?.targets;
      switch (kind) {
        case "collection":
        case "single":
          return collection(id);
        case "settings":
          return labelIn(targets?.settings, id);
        case "user":
          return labelIn(targets?.people, id);
        case "role":
          return labelIn(targets?.roles, id);
        case "key":
          return labelIn(targets?.keys, id);
        default:
          return undefined;
      }
    },
    entry: (slug, id) =>
      rows.find(
        row =>
          row.item.target?.kind === "entry" &&
          row.item.target.slug === slug &&
          row.item.target.id === id &&
          row.item.target.label
      )?.item.target?.label ?? undefined,
    person: id => labelIn(choices?.who.people, id),
    plugin: (parameter, value) => {
      const plugin = choices?.plugins?.find(p => p.parameter === parameter);
      return {
        label: plugin?.label ?? parameter,
        value: plugin?.choices?.find(c => c.value === value)?.label ?? value,
      };
    },
    session: id => {
      const row = rows.find(each => each.session === id);
      return row ? sessionWords(row) : undefined;
    },
    day: day => dayLabel(day, today),
  };
}

/** What the details panel is handed, from the page's clock, choices and links. */
function detailContextOf(parts: {
  clock: SiteClock;
  zone: string;
  hrefOf: (ref: TargetRef) => string | undefined;
  collection: (slug: string) => string;
  role: ((id: string) => string | undefined) | undefined;
  choices: ActivityLogFilterChoices | undefined;
  session: string | undefined;
  onWho: (who: string) => void;
  onSession: (session: string) => void;
}): DetailContext {
  const { choices } = parts;
  const labelIn = (
    list: readonly ActivityLogChoice[] | undefined,
    id: string
  ) => list?.find(choice => choice.id === id)?.label;
  return {
    ...parts,
    actionLabel: id => labelIn(choices?.actions, id),
    sourceLabel: id => labelIn(choices?.sources, id),
    // AI is on where the read offers the agent filter; until it answers, no
    // session link is offered rather than one that may be refused.
    sessionsOffered: choices?.agents !== undefined,
  };
}

/** Only one agent session's rows: Source is Agents, the session chosen. */
function sessionOf(filters: Filters, session: string): Filters {
  return { ...filters, sources: ["agents"], session, plugins: {} };
}

/** The list, the read's choices and the rows as the page draws them. */
function useActivityLogData(filters: Filters, clock: SiteClock, today: string) {
  const list = useActivityLog(filters, clock.timeZone);
  const choicesRead = useActivityLogFilters();
  const choices = choicesRead.data;
  const collection = useCollectionLabel();
  const rowContext: RowContext = useMemo(
    () => ({
      names: {
        collection,
        role: (id: string) =>
          choices?.targets.roles.find(role => role.id === id)?.label,
      },
      clock,
      today,
    }),
    [collection, clock, today, choices]
  );
  const rows = useMemo(
    () => list.items.map(item => rowViewOf(item, rowContext)),
    [list.items, rowContext]
  );
  const names = useMemo(
    () => namesOf(choices, rows, collection, today),
    [choices, rows, collection, today]
  );
  return { list, choicesRead, choices, collection, rowContext, rows, names };
}

/** Where the list stands: its state, how many rows show, and what to note above it. */
function pageSummaryOf(
  list: ActivityLogResult,
  rows: number,
  dropping: boolean,
  choices: ActivityLogFilterChoices | undefined,
  shownIn: { filtered: boolean; zone: string }
) {
  // Only a first page that failed with nothing loaded is the list failing;
  // a refused filter being dropped is the list being read again.
  const failedFirst = list.loadFailed && !dropping;
  const state = bodyStateOf({
    isLoading: list.isLoading || dropping,
    failedFirst,
    rows,
    hasNext: list.hasNext,
  });
  const shown = `${rows}${list.hasNext ? "+" : ""}`;
  const settled = state !== "loading" && state !== "failed";
  const filtered = shownIn.filtered ? " · filtered" : "";
  return {
    failedFirst,
    state,
    settled,
    count: settled
      ? `${shown} shown, newest first${filtered} · times in ${shownIn.zone}`
      : null,
    showRowsLabel: settled ? `Show ${shown} rows` : "Show rows",
    // Rows left out by the list or by the choices.
    incomplete: list.incomplete || choices?.incomplete === true,
  };
}

/** The site's clock, from General Settings: its zone and its 12- or 24-hour time. */
function useSiteClock(): SiteClock {
  const { timezone, timeFormat } = useAdminDateFormatter();
  const timeZone = timezone ?? "UTC";
  return useMemo(
    () => ({
      timeZone,
      ...(timeFormat === "12h" ? { hour12: true } : {}),
      ...(timeFormat === "24h" ? { hour12: false } : {}),
    }),
    [timeZone, timeFormat]
  );
}

/**
 * Settings › Activity log: every row of the activity and security records
 * the reader may see, newest first and grouped by day, with Load more; the
 * filters, kept in the address; the retention line; and a row's details.
 *
 * The read decides which rows the reader sees, row by row: the page filters
 * for display only, never for safety.
 */
export function ActivityLogScreen({
  actions,
}: ActivityLogScreenProps = {}): JSX.Element {
  const search = useSearchParams();
  const address = useMemo(() => paramsOf(search), [search]);
  const filters = useMemo(() => parseActivityLogAddress(address), [address]);
  const filterKey = serializeActivityLogFilters(filters);

  const clock = useSiteClock();
  const [now] = useState(() => new Date());
  const today = dayKeyOf(now, clock.timeZone);
  const zone = zoneLabel(clock.timeZone, now);
  const wide = useMediaQuery(WIDE_QUERY);

  const { list, choicesRead, choices, collection, rowContext, rows, names } =
    useActivityLogData(filters, clock, today);
  const hrefOf = useTargetHref();
  const filtered = isFiltered(filters);
  const setFilters = (next: Filters) => writeFilters(next, address);
  const clear = () => setFilters(NO_FILTERS);

  const refused = useRefusedFilters(list.error, filters, filterKey, address);
  const more = useLoadMore(list, rows.length, filterKey);
  const row = useOpenRow(openRowOf(address), rows, list.isLoading, rowContext);
  // A filter set from the panel replaces the entry opening it added.
  const filterFromPanel = (next: Filters) => {
    row.release();
    writeFilters(next, address, true);
  };

  const detailContext = detailContextOf({
    clock,
    zone,
    hrefOf,
    collection,
    role: rowContext.names.role,
    choices,
    session: filters.session,
    onWho: who => filterFromPanel({ ...NO_FILTERS, who }),
    onSession: session => filterFromPanel(sessionOf(filters, session)),
  });

  const summary = pageSummaryOf(list, rows.length, refused.dropping, choices, {
    filtered,
    zone,
  });
  const { failedFirst, state, settled } = summary;
  const view: ActivityLogView = {
    filters,
    readParams: () => readParamsOf(filters, clock.timeZone, new Date()),
    loading: list.isLoading,
    failed: failedFirst,
    empty: state === "empty" && !filtered,
    filtered,
    names,
  };
  const retry = () => {
    list.refetch();
    void choicesRead.refetch();
  };
  const footer = (
    <LoadMoreFooter
      hasNext={list.hasNext}
      loadingMore={list.isLoadingMore}
      loadedMore={more.loadedMore}
      onLoadMore={more.loadMore}
    />
  );

  return (
    <SettingsLayout
      title="Activity log"
      description="Every change on this site, and who or what made it."
      crumb="Activity log"
      actions={actions?.(view)}
    >
      <div className="grid gap-3.5">
        {/* Close under the intro it qualifies, as the prototype sets it. */}
        <div className="-mt-6">
          <RetentionLine retention={choices?.retention} />
        </div>
        <ActivityLogFilters
          filters={filters}
          onChange={setFilters}
          choices={choices}
          names={names}
          chipNames={names}
          wide={wide}
          zone={zone}
          showRowsLabel={summary.showRowsLabel}
        />
        <div className="grid gap-2.5">
          <CountLine
            count={summary.count}
            onClear={filtered && wide ? clear : undefined}
          />
          <ListNotes
            loaded={more.loaded}
            notice={refused.notice}
            incomplete={summary.incomplete}
            loadMoreFailed={list.loadMoreFailed}
            refreshFailed={list.refreshFailed}
            privacy={settled}
            onRetryLoadMore={more.loadMore}
            onRetryRefresh={retry}
          />
          <ActivityLogBody
            state={state}
            filtered={filtered}
            footer={footer}
            onRetry={list.refetch}
            onClear={clear}
            list={
              <ActivityLogList
                rows={rows}
                hrefOf={hrefOf}
                session={filters.session}
                sessionsOffered={detailContext.sessionsOffered}
                onOpen={row.open}
                onSession={session => setFilters(sessionOf(filters, session))}
                footer={footer}
              />
            }
          />
        </div>
      </div>
      <ActivityDetailPanel
        state={row.detail}
        context={detailContext}
        onClose={row.close}
        returnFocus={row.returnFocus}
      />
    </SettingsLayout>
  );
}
