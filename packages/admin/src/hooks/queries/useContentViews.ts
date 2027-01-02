"use client";

/**
 * The Content panel's numbers as the admin reads them: how many drafts and
 * scheduled changes the reader may open. A View's page of rows is read by
 * `useContentViewPage`, a module of its own so that only the Views' pages
 * load it, never the panel every screen draws.
 *
 * @module hooks/queries/useContentViews
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useRouter } from "@admin/hooks/useRouter";
import {
  type ContentViewCounts,
  type ContentViewName,
  fetchContentViewCounts,
} from "@admin/services/contentViewsApi";

/**
 * The query keys of the Views, under the dashboard's root: every write that
 * refreshes the dashboard (an entry saved, created or deleted, a Single
 * saved) refreshes the Views' numbers and pages with it. `useContentViewPage`
 * keys its pages from here, so the numbers and the pages share one root.
 */
export const contentViewKeys = {
  all: () => ["dashboard", "content-views"] as const,
  counts: () => ["dashboard", "content-views", "counts"] as const,
  page: (view: ContentViewName, limit: number, before: string | null) =>
    ["dashboard", "content-views", "page", view, limit, before] as const,
};

/** How long the panel's numbers stand before a move to another page reads them again. */
const COUNTS_FRESH_FOR = 30 * 1000;

/**
 * The panel's numbers. The panel draws its rows whatever this answers: the
 * numbers fill in when they arrive, and a read that failed draws no numbers
 * and offers to ask again. Every row of the Views observes this one read, so
 * a failure is not asked again as each one mounts (`retryOnMount: false`),
 * and is asked once more at most. Read again as the admin moves to another
 * page once they are older than half a minute, so a draft saved on the way
 * shows in the number.
 */
export function useContentViewCounts(): {
  data: ContentViewCounts | undefined;
  isPending: boolean;
  error: Error | null;
  retry: () => void;
} {
  const query = useQuery({
    queryKey: contentViewKeys.counts(),
    queryFn: fetchContentViewCounts,
    staleTime: COUNTS_FRESH_FOR,
    retry: 1,
    retryOnMount: false,
  });
  useCountsAgainOnNavigation();
  return {
    data: query.data,
    isPending: query.isPending && !query.isError,
    error: query.error ?? null,
    retry: () => void query.refetch(),
  };
}

/**
 * Read the panel's numbers again as the admin moves to another page, when
 * they are stale; not on the first draw, which the panel's own read answers,
 * and never while a failed read waits to be asked again by hand.
 */
function useCountsAgainOnNavigation(): void {
  const queryClient = useQueryClient();
  const { pathname } = useRouter();
  const shownAt = useRef(pathname);
  useEffect(() => {
    if (shownAt.current === pathname) return;
    shownAt.current = pathname;
    const key = contentViewKeys.counts();
    if (queryClient.getQueryState(key)?.status !== "success") return;
    void queryClient.refetchQueries({ queryKey: key, stale: true });
  }, [pathname, queryClient]);
}
