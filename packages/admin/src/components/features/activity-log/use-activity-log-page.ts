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
  withoutRefused,
  type ActivityLogFilters as Filters,
} from "./activity-log-address";
import { rowViewOf, type RowContext, type RowView } from "./activity-row-model";
import type { TargetRef } from "./activity-sentences";
import type { DetailState } from "./ActivityDetailPanel";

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

/**
 * A filter the read refused, dropped from the address once, with the
 * sentence that says so. A second refusal is shown as the error it is.
 */
export function useRefusedFilters(
  error: Error | null,
  filters: Filters,
  address: URLSearchParams
): { notice: string | null; dropping: boolean } {
  const [notice, setNotice] = useState<string | null>(null);
  const refused = notice === null ? refusedFilters(error, filters) : null;
  useEffect(() => {
    if (refused === null) return;
    setNotice(refused.aiOff ? AI_OFF_NOTICE : REFUSED_NOTICE);
    writeFilters(refused.next, address);
  }, [refused, address]);
  return { notice, dropping: refused !== null };
}

/**
 * Load more: what it found is said, and focus stays on the button, or moves
 * to the first row it loaded when nothing more follows. Whether a load has
 * happened is kept per set of filters, for the end-of-list line.
 */
export function useLoadMore(
  list: ActivityLogResult,
  shown: number,
  filterKey: string
): { loaded: string; loadedMore: boolean; loadMore: () => void } {
  const [loaded, setLoaded] = useState("");
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loadMore = () => {
    if (list.isLoadingMore) return;
    void list.loadMore().then(result => {
      setLoadedFor(filterKey);
      setLoaded(
        result.added === 0
          ? "No more rows were found."
          : `${result.added} older ${result.added === 1 ? "row" : "rows"} loaded`
      );
      if (result.more || result.added === 0) return;
      // The button gives way to the end of the list: focus goes to the
      // first row it loaded, rather than to the page's top.
      requestAnimationFrame(() => {
        document
          .querySelectorAll<HTMLElement>("[data-details-for]")
          [shown]?.focus();
      });
    });
  };
  return { loaded, loadedMore: loadedFor === filterKey, loadMore };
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
  return {
    detail,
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
