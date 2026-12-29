/**
 * What is connected to the site: its parts, each part's pages, what "revoke
 * all" would end, and ending one or all.
 *
 * Query keys start with `["connected"]`, so an end reads the whole list again.
 *
 * @module hooks/queries/useConnected
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuthSession } from "@admin/hooks/queries/useAuthSession";
import type { ListResponse } from "@admin/lib/api/response-types";
import {
  endAllConnections,
  endConnection,
  getConnections,
  getConnectionsEnding,
  getConnectionSources,
  type Connection,
  type ConnectionsEnding,
  type ConnectionSources,
} from "@admin/services/connectedApi";

type Pages = InfiniteData<ListResponse<Connection>>;

const connectedKeys = {
  all: () => ["connected"] as const,
  sources: () => ["connected", "sources"] as const,
  lists: () => ["connected", "list"] as const,
  /** One source's lists, whoever's they hold. */
  source: (source: string) => ["connected", "list", source] as const,
  list: (source: string, everybody: boolean) =>
    ["connected", "list", source, everybody ? "everybody" : "mine"] as const,
  ending: () => ["connected", "ending"] as const,
};

/** The parts of the list, read fresh on every visit. */
export function useConnectionSources(): UseQueryResult<
  ConnectionSources,
  Error
> {
  const { data: session } = useAuthSession();
  return useQuery<ConnectionSources, Error>({
    queryKey: connectedKeys.sources(),
    queryFn: getConnectionSources,
    gcTime: 0,
    enabled: session?.isAuthenticated === true,
  });
}

/**
 * One part's connections, a page at a time: everybody's, or the person's own.
 * What was read as everybody's is never shown to somebody who may see their
 * own alone, whether or not that can be read.
 */
export function useConnections(
  source: string,
  everybody: boolean
): UseInfiniteQueryResult<Pages, Error> {
  return useInfiniteQuery({
    queryKey: connectedKeys.list(source, everybody),
    queryFn: ({ pageParam }) => getConnections(source, pageParam),
    initialPageParam: 1,
    getNextPageParam: ({ meta }) => (meta.hasNext ? meta.page + 1 : undefined),
    gcTime: 0,
  });
}

/** What "revoke all" would end now, counted anew each time it is asked. */
export function useConnectionsEnding(): UseQueryResult<
  ConnectionsEnding,
  Error
> {
  return useQuery<ConnectionsEnding, Error>({
    queryKey: connectedKeys.ending(),
    queryFn: getConnectionsEnding,
    gcTime: 0,
    staleTime: 0,
  });
}

/**
 * An end, after which the list is read again whether it was made or refused:
 * what the page shows may be what was wrong. One that was made is first taken
 * out of what the page holds (`forget`), so it is not shown as standing where
 * the list can't be read again.
 */
function useEnd<Ask>(
  mutationFn: (ask: Ask) => Promise<string>,
  forget: (queryClient: QueryClient, ask: Ask) => void
): UseMutationResult<string, Error, Ask> {
  const queryClient = useQueryClient();
  return useMutation<string, Error, Ask>({
    mutationFn,
    onSuccess: (_message, ask) => forget(queryClient, ask),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: connectedKeys.all() }),
  });
}

/** `pages` without the connection `id`, whether it stands alone or under another. */
function without(pages: Pages, id: string): Pages {
  const alone = pages.pages.some(page =>
    page.items.some(item => item.id === id)
  );
  return {
    ...pages,
    pages: pages.pages.map(({ items, meta }) => ({
      items: items
        .filter(item => item.id !== id)
        .map(item =>
          item.through === undefined
            ? item
            : { ...item, through: item.through.filter(each => each.id !== id) }
        ),
      meta: alone ? { ...meta, total: meta.total - 1 } : meta,
    })),
  };
}

/** End one connection. Answers the sentence the server says it in. */
export const useEndConnection = (): UseMutationResult<
  string,
  Error,
  Pick<Connection, "source" | "id">
> =>
  useEnd(endConnection, (queryClient, { source, id }) =>
    queryClient.setQueriesData<Pages>(
      { queryKey: connectedKeys.source(source) },
      pages => (pages === undefined ? undefined : without(pages, id))
    )
  );

/**
 * End all of what was counted. What of it stands after that is the server's
 * to say, so nothing read before it is shown.
 */
export const useEndAllConnections = (): UseMutationResult<
  string,
  Error,
  Pick<ConnectionsEnding, "of" | "version">
> =>
  useEnd(
    endAllConnections,
    queryClient =>
      void queryClient.resetQueries({ queryKey: connectedKeys.lists() })
  );
