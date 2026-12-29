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

const connectedKeys = {
  all: () => ["connected"] as const,
  sources: () => ["connected", "sources"] as const,
  list: (source: string) => ["connected", "list", source] as const,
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

/** One part's connections, a page at a time. */
export function useConnections(
  source: string
): UseInfiniteQueryResult<InfiniteData<ListResponse<Connection>>, Error> {
  return useInfiniteQuery({
    queryKey: connectedKeys.list(source),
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
 * what the page shows may be what was wrong.
 */
function useEnd<Ask>(
  mutationFn: (ask: Ask) => Promise<string>
): UseMutationResult<string, Error, Ask> {
  const queryClient = useQueryClient();
  return useMutation<string, Error, Ask>({
    mutationFn,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: connectedKeys.all() }),
  });
}

/** End one connection. Answers the sentence the server says it in. */
export const useEndConnection = (): UseMutationResult<
  string,
  Error,
  Pick<Connection, "source" | "id">
> => useEnd(endConnection);

/** End all of what was counted. */
export const useEndAllConnections = (): UseMutationResult<
  string,
  Error,
  Pick<ConnectionsEnding, "of" | "version">
> => useEnd(endAllConnections);
