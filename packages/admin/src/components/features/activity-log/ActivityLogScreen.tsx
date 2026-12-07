"use client";

import { Button, Skeleton } from "@nextlyhq/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { useCollectionLabel } from "@admin/components/features/widgets/frame/collection-label";
import { AlertTriangle, Info, Lock, RotateCcw } from "@admin/components/icons";
import { ROUTES, buildRoute, withQuery } from "@admin/constants/routes";
import {
  useActivityLog,
  useActivityLogFilters,
  useActivityLogRow,
} from "@admin/hooks/queries/useActivityLog";
import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { useSearchParams } from "@admin/hooks/useSearchParams";
import { isApiError, validationIssues } from "@admin/lib/api/parseApiError";
import { setSearchParams } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import type { SearchParams } from "@admin/lib/search-params";

import type { ControlNames } from "./activity-filter-options";
import {
  NO_FILTERS,
  ROW_PARAM,
  addressValuesOf,
  isFiltered,
  openRowOf,
  parseActivityLogAddress,
  readParamsOf,
  withoutRefused,
  type ActivityLogFilters as Filters,
  type FilterNames,
} from "./activity-log-address";
import {
  dayKeyOf,
  dayLabel,
  zoneLabel,
  type SiteClock,
} from "./activity-log-time";
import type { ActivityLogFilterChoices } from "./activity-log-types";
import { rowViewOf, sessionWords, type RowView } from "./activity-row-model";
import type { TargetRef } from "./activity-sentences";
import {
  ActivityDetailPanel,
  type DetailContext,
  type DetailState,
} from "./ActivityDetailPanel";
import { ActivityLogFilters } from "./ActivityLogFilters";
import { ActivityLogList } from "./ActivityLogList";
import { RetentionLine } from "./RetentionLine";

/** The width from which the filters sit inline and rows keep a time column. */
const WIDE_QUERY = "(min-width: 1024px)";

/** What the page says when the read refused a filter the address held. */
const REFUSED_NOTICE =
  "A filter in this address wasn’t recognised, so it was left out.";
const AI_OFF_NOTICE =
  "AI is turned off for this site, so the agent filter isn’t available.";

/** The grant that opens a key's own page, as its route asks. */
const KEY_EDIT_PERMISSION = "update-api-keys";
/** The grant that opens a person's own page, as its route asks. */
const USER_EDIT_PERMISSION = "update-users";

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

/**
 * The filters written to the address, replacing what it held, as one history
 * entry replaced rather than added, so Back leaves the page rather than
 * stepping through each choice. The open row is kept unless `closeRow`.
 */
function writeFilters(
  next: Filters,
  address: URLSearchParams,
  closeRow = false
): void {
  const plugins = [...address.keys()].filter(key => key.includes("."));
  setSearchParams(
    {
      ...addressValuesOf(next, plugins),
      ...(closeRow ? { [ROW_PARAM]: null } : {}),
    },
    { replace: true }
  );
}

/** The fields a read refused, when they name filters the address holds. */
function refusedFilters(
  error: Error | null,
  filters: Filters
): { next: Filters; aiOff: boolean } | null {
  if (!error || !isApiError(error) || error.status !== 400) return null;
  const issues = validationIssues(error);
  const next = withoutRefused(filters, issues);
  return next === null
    ? null
    : { next, aiOff: issues.some(issue => issue.code === "AI_OFF") };
}

/** Placeholder rows while the first page is read. */
function LoadingRows(): JSX.Element {
  const widths = [62, 48, 70, 55, 66, 40];
  const lines = [34, 40, 28, 38, 30, 36];
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading activity"
      className="overflow-hidden rounded-lg border border-border bg-card"
    >
      {widths.map((width, index) => (
        <div
          key={width}
          className={`grid grid-cols-[28px_minmax(0,1fr)] items-center gap-3 px-3.5 py-3.5 lg:grid-cols-[44px_28px_minmax(0,1fr)] lg:px-5 ${
            index > 0 ? "border-t border-border" : ""
          }`}
        >
          <Skeleton className="hidden h-3 w-[34px] lg:block" />
          <Skeleton className="size-7 rounded-full" />
          <span className="grid gap-[7px]">
            <Skeleton className="h-3" style={{ width: `${width}%` }} />
            <Skeleton className="h-2.5" style={{ width: `${lines[index]}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** A quiet card in the list's place: empty, or not read far enough yet. */
function Quiet({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <div className="grid justify-items-center gap-1.5 px-5 py-8 text-center text-sm">
      <p>{title}</p>
      <p className="max-w-[52ch] text-[13px] text-muted-foreground">{detail}</p>
      {children}
    </div>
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
  const openRow = openRowOf(address);
  const filterKey = addressValuesOf(filters);

  const { timezone, timeFormat } = useAdminDateFormatter();
  const timeZone = timezone ?? "UTC";
  const clock: SiteClock = useMemo(
    () => ({
      timeZone,
      ...(timeFormat === "12h" ? { hour12: true } : {}),
      ...(timeFormat === "24h" ? { hour12: false } : {}),
    }),
    [timeZone, timeFormat]
  );
  const [now] = useState(() => new Date());
  const today = dayKeyOf(now, timeZone);
  const zone = zoneLabel(timeZone, now);
  const wide = useMediaQuery(WIDE_QUERY);

  const list = useActivityLog(filters, timeZone);
  const choicesRead = useActivityLogFilters();
  const choices = choicesRead.data;
  const collection = useCollectionLabel();
  const addressOf = useDocumentAddress();
  const { hasPermission } = useCurrentUserPermissions();

  const rows = useMemo(
    () =>
      list.items.map(item =>
        rowViewOf(item, { names: { collection }, clock, today })
      ),
    [list.items, collection, clock, today]
  );
  const names = useMemo(
    () => namesOf(choices, rows, collection, today),
    [choices, rows, collection, today]
  );
  const filtered = isFiltered(filters);
  // AI is on where the read offers the agent filter; until it answers, no
  // session link is offered rather than one that may be refused.
  const sessionsOffered = choices?.agents !== undefined;

  const setFilters = useCallback(
    (next: Filters) => writeFilters(next, address),
    [address]
  );

  // A filter the read refused is dropped once, and the page says so.
  // A second refusal is shown as the error it is, not dropped again.
  const [notice, setNotice] = useState<string | null>(null);
  const refused = notice === null ? refusedFilters(list.error, filters) : null;
  useEffect(() => {
    if (refused === null) return;
    setNotice(refused.aiOff ? AI_OFF_NOTICE : REFUSED_NOTICE);
    writeFilters(refused.next, address);
  }, [refused, address]);

  // Load more: what it found is said, and focus stays on the button, or
  // moves to the first new row when there is nothing more to load.
  const [loaded, setLoaded] = useState<string>("");
  const [loadedMore, setLoadedMore] = useState(false);
  const loadedFor = useRef(JSON.stringify(filterKey));
  if (loadedFor.current !== JSON.stringify(filterKey)) {
    loadedFor.current = JSON.stringify(filterKey);
    if (loadedMore) setLoadedMore(false);
  }
  const loadMore = async () => {
    if (list.isLoadingMore) return;
    const firstNew = rows.length;
    const result = await list.loadMore();
    setLoadedMore(true);
    setLoaded(
      result.added === 0
        ? "No more rows were found."
        : `${result.added} older ${result.added === 1 ? "row" : "rows"} loaded`
    );
    if (!result.more && result.added > 0) {
      // The button gives way to the end of the list: focus goes to the
      // first row it loaded, rather than to the page's top.
      requestAnimationFrame(() => {
        const buttons =
          document.querySelectorAll<HTMLElement>("[data-details-for]");
        buttons[firstNew]?.focus();
      });
    }
  };

  // The open row: a push, so Back closes it.
  const opener = useRef<string | null>(null);
  const pushedOpen = useRef(false);
  const open = (row: RowView) => {
    opener.current = row.item.id;
    pushedOpen.current = true;
    setSearchParams({ [ROW_PARAM]: row.item.id });
  };
  const close = () => {
    if (pushedOpen.current) {
      pushedOpen.current = false;
      window.history.back();
    } else {
      setSearchParams({ [ROW_PARAM]: null }, { replace: true });
    }
  };
  const returnFocus = () => {
    const id = opener.current;
    if (!id) return;
    document
      .querySelector<HTMLElement>(`[data-details-for="${CSS.escape(id)}"]`)
      ?.focus();
  };
  const loadedRow = openRow
    ? rows.find(row => row.item.id === openRow)
    : undefined;
  const rowRead = useActivityLogRow(
    openRow,
    openRow !== null && !loadedRow && !list.isLoading
  );
  const detail: DetailState | null = !openRow
    ? null
    : loadedRow
      ? { kind: "row", row: loadedRow }
      : rowRead.data
        ? {
            kind: "row",
            row: rowViewOf(rowRead.data, {
              names: { collection },
              clock,
              today,
            }),
          }
        : rowRead.isError
          ? { kind: "missing" }
          : { kind: "loading" };

  const hrefOf = useCallback(
    (ref: TargetRef): string | undefined => {
      switch (ref.kind) {
        case "entry":
          return addressOf({ kind: "collection", slug: ref.slug, id: ref.id });
        case "single":
          return addressOf({ kind: "single", slug: ref.slug });
        case "collection":
          return buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: ref.slug });
        case "user":
          return hasPermission(USER_EDIT_PERMISSION)
            ? buildRoute(ROUTES.USERS_EDIT, { id: ref.id })
            : undefined;
        case "key":
          return hasPermission(KEY_EDIT_PERMISSION)
            ? buildRoute(ROUTES.SETTINGS_API_KEYS_EDIT, { id: ref.id })
            : undefined;
      }
    },
    [addressOf, hasPermission]
  );

  const showSession = (session: string) =>
    setFilters({ ...filters, sources: ["agents"], session, plugins: {} });
  const detailContext: DetailContext = {
    clock,
    zone,
    hrefOf,
    historyHref: ref => {
      const href = hrefOf(ref);
      return href ? withQuery(href, { history: 1 }) : undefined;
    },
    collection,
    actionLabel: id => choices?.actions.find(action => action.id === id)?.label,
    sourceLabel: id => choices?.sources.find(source => source.id === id)?.label,
    sessionsOffered,
    session: filters.session,
    onWho: who => {
      pushedOpen.current = false;
      writeFilters({ ...NO_FILTERS, who }, address, true);
    },
    onSession: session => {
      pushedOpen.current = false;
      writeFilters(
        { ...filters, sources: ["agents"], session, plugins: {} },
        address,
        true
      );
    },
  };

  const failedFirst = list.isError && rows.length === 0 && refused === null;
  const firstEmptyWithMore =
    !list.isLoading && rows.length === 0 && list.hasNext;
  const shownWords = `${rows.length}${list.hasNext ? "+" : ""}`;
  const view: ActivityLogView = {
    filters,
    readParams: () => readParamsOf(filters, timeZone, new Date()),
    loading: list.isLoading,
    failed: failedFirst,
    empty: !list.isLoading && rows.length === 0 && !list.hasNext && !filtered,
    filtered,
    names,
  };

  const footer = list.hasNext ? (
    <div className="flex justify-center border-t border-border p-3.5">
      <Button
        variant="outline"
        aria-disabled={list.isLoadingMore}
        onClick={() => void loadMore()}
      >
        {list.isLoadingMore ? "Loading…" : "Load more"}
      </Button>
    </div>
  ) : loadedMore ? (
    <p className="border-t border-border p-3.5 text-center text-[12.5px] text-muted-foreground">
      That’s everything kept for these filters.
    </p>
  ) : null;

  let body: ReactNode;
  if (list.isLoading) {
    body = <LoadingRows />;
  } else if (failedFirst) {
    body = (
      <div className="rounded-lg border border-border bg-card">
        <div
          role="alert"
          className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 gap-y-1 p-5 text-sm"
        >
          <AlertTriangle
            className="mt-0.5 size-4 text-danger-text"
            aria-hidden
          />
          <p>The Activity log couldn’t be loaded.</p>
          <p className="col-start-2 text-[13px] text-muted-foreground">
            Check your connection and try again. Nothing was changed.
          </p>
          <div className="col-start-2 mt-2">
            <Button variant="outline" size="sm" onClick={list.refetch}>
              <RotateCcw className="size-4" aria-hidden />
              Try again
            </Button>
          </div>
        </div>
      </div>
    );
  } else if (firstEmptyWithMore) {
    body = (
      <div className="rounded-lg border border-border bg-card">
        <Quiet
          title="Nothing you can see in the newest part of the log."
          detail="Older rows haven’t been checked yet."
        />
        {footer}
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="rounded-lg border border-border bg-card">
        {filtered ? (
          <Quiet
            title="Nothing matches these filters."
            detail="Try fewer filters or a longer date range."
          >
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => setFilters(NO_FILTERS)}
            >
              Clear filters
            </Button>
          </Quiet>
        ) : (
          <Quiet
            title="Nothing has happened on this site yet."
            detail="Changes to content, settings and people, sign-ins, agents’ work and system runs appear here as they happen."
          />
        )}
      </div>
    );
  } else {
    body = (
      <ActivityLogList
        rows={rows}
        hrefOf={hrefOf}
        session={filters.session}
        sessionsOffered={sessionsOffered}
        onOpen={open}
        onSession={showSession}
        footer={footer}
      />
    );
  }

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
          showRowsLabel={
            list.isLoading ? "Show rows" : `Show ${shownWords} rows`
          }
        />
        <div className="grid gap-2.5">
          {!list.isLoading && !failedFirst && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground"
            >
              <span>
                {shownWords} shown, newest first
                {filtered ? " · filtered" : ""} · times in {zone}
              </span>
              {filtered && wide && (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-[13px]"
                  onClick={() => setFilters(NO_FILTERS)}
                >
                  Clear filters
                </Button>
              )}
            </div>
          )}
          <p role="status" className="sr-only">
            {loaded}
          </p>
          {notice && (
            <p
              role="status"
              className="flex items-start gap-2 text-[13px] text-muted-foreground"
            >
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {notice}
            </p>
          )}
          {(list.incomplete || choices?.incomplete === true) && (
            <p
              role="status"
              className="flex flex-wrap items-start gap-x-2 gap-y-1 text-[13px] text-muted-foreground"
            >
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Some rows may be missing, because a permission check couldn’t be
                answered just now.
              </span>
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-[13px]"
                onClick={() => {
                  list.refetch();
                  void choicesRead.refetch();
                }}
              >
                Try again
              </Button>
            </p>
          )}
          {list.isError && rows.length > 0 && (
            <p
              role="status"
              className="flex flex-wrap items-start gap-x-2 gap-y-1 text-[13px] text-muted-foreground"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>Couldn’t load more, so this shows what loaded before.</span>
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-[13px]"
                onClick={list.refetch}
              >
                Try again
              </Button>
            </p>
          )}
          {!list.isLoading && !failedFirst && (
            <p className="flex items-start gap-2 text-xs leading-[17px] text-muted-foreground">
              <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
              <span>
                Rows keep the names of changed fields, never their values,
                content or secrets. An entry’s own History holds its versions.
              </span>
            </p>
          )}
          {body}
        </div>
      </div>
      <ActivityDetailPanel
        state={detail}
        context={detailContext}
        onClose={close}
        returnFocus={returnFocus}
      />
    </SettingsLayout>
  );
}
