/**
 * The Activity log page's own behaviour, apart from how it is drawn: writing
 * filters to the address, dropping a filter the read refused, Load more and
 * where focus goes after it, the open row and Back, and where a target leads.
 *
 * @module components/features/activity-log/use-activity-log-page
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { ROUTES, buildRoute } from "@admin/constants/routes";
import {
  useActivityLogRow,
  type ActivityLogResult,
} from "@admin/hooks/queries/useActivityLog";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { isApiError, validationIssues } from "@admin/lib/api/parseApiError";
import { setSearchParams } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";

import {
  ROW_PARAM,
  addressValuesOf,
  serializeActivityLogFilters,
  withoutRefused,
  type ActivityLogFilters as Filters,
} from "./activity-log-address";
import { rowViewOf, type RowContext, type RowView } from "./activity-row-model";
import type { TargetRef } from "./activity-sentences";
import type { DetailState } from "./ActivityDetailPanel";
import { usePermissionNames } from "./use-permission-names";

/** What the page says when the read refused a filter the address held. */
const REFUSED_NOTICE =
  "A filter in this address wasn’t recognized, so it was left out.";
const AI_OFF_NOTICE =
  "AI is turned off for this site, so the agent filter isn’t available.";

/** The grant that opens a key's own page, as its route asks. */
const KEY_EDIT_PERMISSION = "update-api-keys";
/** The grant that opens a person's own page, as its route asks. */
const USER_EDIT_PERMISSION = "update-users";

/**
 * The filters written to the address, replacing what it held, as one history
 * entry replaced rather than added, so Back leaves the page rather than
 * stepping through each choice. The open row is kept unless `closeRow`.
 */
export function writeFilters(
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

/** A refusal dropped from the address: the words that say so, and the keys around it. */
interface Dropped {
  text: string;
  /** The filters the read refused. */
  fromKey: string;
  /** The filters left once the refused one was dropped. */
  forKey: string;
}

/**
 * A filter the read refused, dropped from the address once, with the
 * sentence that says so. The sentence stays while the filters it left stand,
 * and goes with the reader's next change. A second refusal of the filters it
 * left is shown as the error it is.
 */
export function useRefusedFilters(
  error: Error | null,
  filters: Filters,
  filterKey: string,
  address: URLSearchParams
): { notice: string | null; dropping: boolean } {
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const settled =
    dropped !== null &&
    (dropped.forKey === filterKey || dropped.fromKey === filterKey);
  const refused = settled ? null : refusedFilters(error, filters);
  useEffect(() => {
    if (refused === null) return;
    setDropped({
      text: refused.aiOff ? AI_OFF_NOTICE : REFUSED_NOTICE,
      fromKey: filterKey,
      forKey: serializeActivityLogFilters(refused.next),
    });
    writeFilters(refused.next, address);
  }, [refused, address, filterKey]);
  return {
    notice: dropped?.forKey === filterKey ? dropped.text : null,
    dropping: refused !== null,
  };
}

/** A sentence for screen readers, and the filters it was said under. */
interface Said {
  text: string;
  forKey: string;
}

/** What a Load more found, said to a screen reader. */
function loadedWords(result: { added: number; more: boolean }): string {
  if (result.added > 0) {
    return `${result.added} older ${result.added === 1 ? "row" : "rows"} loaded`;
  }
  return result.more
    ? "No rows you can see in this part of the log. Older rows haven’t been checked yet."
    : "No older rows. That’s everything kept for these filters.";
}

/**
 * Where focus goes once a Load more settles: the Load more button while more
 * follow, wherever it is drawn now; else the first row it loaded; else the
 * end of the list.
 */
function focusAfterLoad(
  result: { added: number; more: boolean },
  shown: number
) {
  requestAnimationFrame(() => {
    const target = result.more
      ? document.querySelector<HTMLElement>("[data-load-more]")
      : result.added > 0
        ? document.querySelectorAll<HTMLElement>("[data-details-for]")[shown]
        : document.querySelector<HTMLElement>("[data-list-end]");
    target?.focus();
  });
}

/**
 * Load more: what it found is said, a failure as a failure, and focus is
 * kept. A load whose filters changed while it ran is ignored: its answer is
 * the new view's, not the one asked about. What was said is cleared with a
 * change of filters, and said afresh each time, so the same count is heard
 * again.
 */
export function useLoadMore(
  list: ActivityLogResult,
  shown: number,
  filterKey: string
): { loaded: string; loadedMore: boolean; loadMore: () => void } {
  const [said, setSaid] = useState<Said | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const current = useRef(filterKey);
  current.current = filterKey;
  const say = (text: string, forKey: string) => {
    setSaid({ text: "", forKey });
    requestAnimationFrame(() => setSaid({ text, forKey }));
  };
  const loadMore = () => {
    if (list.isLoadingMore) return;
    const askedFor = filterKey;
    void list.loadMore().then(result => {
      if (current.current !== askedFor) return;
      if (result.failed) {
        say("Couldn’t load more rows.", askedFor);
        return;
      }
      setLoadedFor(askedFor);
      say(loadedWords(result), askedFor);
      focusAfterLoad(result, shown);
    });
  };
  return {
    loaded: said?.forKey === filterKey ? said.text : "",
    loadedMore: loadedFor === filterKey,
    loadMore,
  };
}

/** The open row and how it opens and closes. */
export interface OpenRow {
  detail: DetailState | null;
  open: (row: RowView) => void;
  close: () => void;
  /** Focus back on the row's details button once the panel closes. */
  returnFocus: () => void;
  /** Forget the entry opening added: a filter set from the panel replaces it. */
  release: () => void;
  /**
   * A permission's name as it reads now, by its id, once read: only while
   * the open row is a role's permissions row.
   */
  permission: ((id: string) => string | undefined) | undefined;
}

/**
 * The row whose details are open, from the address: one the loaded pages
 * hold, or one read by its address. Opening adds a history entry, so Back
 * closes the panel; closing steps back off it, or clears the row in place
 * for a panel a link opened.
 */
export function useOpenRow(
  openRow: string | null,
  rows: readonly RowView[],
  listLoading: boolean,
  context: RowContext
): OpenRow {
  const opener = useRef<string | null>(null);
  const pushed = useRef(false);
  const loadedRow = openRow
    ? rows.find(row => row.item.id === openRow)
    : undefined;
  const read = useActivityLogRow(
    openRow,
    openRow !== null && !loadedRow && !listLoading
  );
  let detail: DetailState | null = null;
  if (openRow && loadedRow) detail = { kind: "row", row: loadedRow };
  else if (openRow && read.data) {
    detail = { kind: "row", row: rowViewOf(read.data, context) };
  } else if (openRow) {
    detail = read.isError ? { kind: "missing" } : { kind: "loading" };
  }
  // The permissions' names, read only while a role's permissions row is open.
  const permission = usePermissionNames(detail);
  return {
    detail,
    permission,
    open: row => {
      opener.current = row.item.id;
      pushed.current = true;
      setSearchParams({ [ROW_PARAM]: row.item.id });
    },
    close: () => {
      if (pushed.current) {
        pushed.current = false;
        window.history.back();
      } else {
        setSearchParams({ [ROW_PARAM]: null }, { replace: true });
      }
    },
    returnFocus: () => {
      const id = opener.current;
      if (!id) return;
      document
        .querySelector<HTMLElement>(`[data-details-for="${CSS.escape(id)}"]`)
        ?.focus();
    },
    release: () => {
      pushed.current = false;
    },
  };
}

/**
 * Where a row's target leads, by the admin's one rule for opening a
 * document, and to a person or key only for a reader whose grants open
 * their page.
 */
export function useTargetHref(): (ref: TargetRef) => string | undefined {
  const addressOf = useDocumentAddress();
  const { hasPermission } = useCurrentUserPermissions();
  return useCallback(
    (ref: TargetRef): string | undefined => {
      switch (ref.kind) {
        case "entry":
          return addressOf(
            { kind: "collection", slug: ref.slug, id: ref.id },
            { locale: ref.locale }
          );
        case "single":
          return addressOf(
            { kind: "single", slug: ref.slug },
            { locale: ref.locale }
          );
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
}
