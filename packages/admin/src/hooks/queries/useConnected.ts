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

import { apiKeyKeys } from "@admin/hooks/queries/useApiKeys";
import { useAuthSession } from "@admin/hooks/queries/useAuthSession";
import { isApiError } from "@admin/lib/api/parseApiError";
import type { ListResponse } from "@admin/lib/api/response-types";
import {
  endAllConnections,
  endConnection,
  getConnections,
  getConnectionsEnding,
  getConnectionSources,
  type Connection,
  type ConnectionScope,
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
  list: (source: string, of: ConnectionScope) =>
    ["connected", "list", source, of] as const,
  ending: (of: ConnectionScope) => ["connected", "ending", of] as const,
};

/**
 * For a read that says whose connections it asks for. Refused, the person may
 * not see everybody's any more, so what they may see is asked again and the
 * page follows it.
 */
function useScopedRead(): <T>(read: () => Promise<T>) => Promise<T> {
  const queryClient = useQueryClient();
  return async read => {
    try {
      return await read();
    } catch (error) {
      if (isApiError(error) && error.status === 403) {
        void queryClient.invalidateQueries({
          queryKey: connectedKeys.sources(),
        });
      }
      throw error;
    }
  };
}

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
  of: ConnectionScope
): UseInfiniteQueryResult<Pages, Error> {
  const scoped = useScopedRead();
  return useInfiniteQuery({
    queryKey: connectedKeys.list(source, of),
    queryFn: ({ pageParam }) =>
      scoped(() => getConnections(source, pageParam, of)),
    initialPageParam: 1,
    getNextPageParam: ({ meta }) => (meta.hasNext ? meta.page + 1 : undefined),
    gcTime: 0,
  });
}

/**
 * What "revoke all" of `of`'s connections would end now, counted anew each
 * time it is asked. A count of anybody else's is no answer to that.
 */
export function useConnectionsEnding(
  of: ConnectionScope
): UseQueryResult<ConnectionsEnding, Error> {
  const scoped = useScopedRead();
  return useQuery<ConnectionsEnding, Error>({
    queryKey: connectedKeys.ending(of),
    queryFn: async () => {
      const counted = await scoped(() => getConnectionsEnding(of));
      if (counted.of !== of) {
        throw new Error("What would be revoked couldn't be counted.");
      }
      return counted;
    },
    gcTime: 0,
    staleTime: 0,
  });
}

/**
 * An end, after which the list is read again whether it was made or refused:
 * what the page shows may be what was wrong. One that was made is first taken
 * out of what the page holds (`forget`), so it is not shown as standing where
 * the list can't be read again. The API keys are read again too: an agent's key
 * stands on their own page as well.
 */
function useEnd<Ask>(
  mutationFn: (ask: Ask) => Promise<string>,
  forget: (queryClient: QueryClient, ask: Ask) => void
): UseMutationResult<string, Error, Ask> {
  const queryClient = useQueryClient();
  return useMutation<string, Error, Ask>({
    mutationFn,
    onSuccess: (_message, ask) => forget(queryClient, ask),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: apiKeyKeys.all() });
      return queryClient.invalidateQueries({ queryKey: connectedKeys.all() });
    },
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
