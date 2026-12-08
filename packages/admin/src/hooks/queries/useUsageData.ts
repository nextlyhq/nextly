/**
 * Usage Data Query Hooks
 *
 * TanStack Query hooks for the site's "Share anonymous usage data" switch,
 * shown in Settings › General › Usage data.
 *
 * Query Keys:
 * - `["usageData"]` — singleton query key
 *
 * @module hooks/queries/useUsageData
 * @experimental
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuthSession } from "@admin/hooks/queries/useAuthSession";
import {
  getUsageData,
  updateUsageData,
  type UsageDataRecord,
} from "@admin/services/usageDataApi";

const usageDataKeys = {
  all: () => ["usageData"] as const,
};

/**
 * The switch as the server reads it now. Asked only of a signed-in session,
 * as the general settings are: the route answers anyone else 401, and a
 * refused query would be asked again by every reader that mounts. Read fresh
 * on every visit (`gcTime: 0`), since a server restarted with a variable set
 * can lock it between two visits.
 */
export function useUsageData(): UseQueryResult<UsageDataRecord, Error> {
  const { data: session } = useAuthSession();
  return useQuery<UsageDataRecord, Error>({
    queryKey: usageDataKeys.all(),
    queryFn: getUsageData,
    gcTime: 0,
    enabled: session?.isAuthenticated === true,
  });
}

/**
 * Turn the switch on or off. The server's answer replaces the cached read, so
 * the section shows what was stored rather than what was asked.
 */
export function useUpdateUsageData(): UseMutationResult<
  UsageDataRecord,
  Error,
  { enabled: boolean },
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<UsageDataRecord, Error, { enabled: boolean }>({
    mutationFn: data => updateUsageData(data),
    onSuccess: data => {
      queryClient.setQueryData(usageDataKeys.all(), data);
    },
  });
}
