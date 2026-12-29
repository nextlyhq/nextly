/**
 * The site's AI access setting: reading it, and changing the level.
 *
 * Query key: `["aiAccess"]`, the one setting.
 *
 * @module hooks/queries/useAIAccess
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
  changeAIAccess,
  getAIAccess,
  type AIAccessChange,
  type AIAccessView,
} from "@admin/services/aiAccessApi";

const aiAccessKeys = { all: () => ["aiAccess"] as const };

/**
 * The setting as the server reads it now. Read fresh on every visit
 * (`gcTime: 0`): another person may have changed it between two, and a level
 * kept from before would be shown as the one in force.
 */
export function useAIAccess(): UseQueryResult<AIAccessView, Error> {
  const { data: session } = useAuthSession();
  return useQuery<AIAccessView, Error>({
    queryKey: aiAccessKeys.all(),
    queryFn: getAIAccess,
    gcTime: 0,
    enabled: session?.isAuthenticated === true,
  });
}

/**
 * Change the level. The server's answer replaces the read. A change that
 * failed has the setting read again before it is reported, since what the
 * page shows may be what was wrong: somebody else changed the level, or this
 * change was made and only its answer was lost.
 */
export function useChangeAIAccess(): UseMutationResult<
  AIAccessView,
  Error,
  AIAccessChange
> {
  const queryClient = useQueryClient();
  const queryKey = aiAccessKeys.all();
  return useMutation<AIAccessView, Error, AIAccessChange>({
    mutationFn: changeAIAccess,
    onSuccess: async view => {
      // A read sent before the change would put the old level back over it.
      await queryClient.cancelQueries({ queryKey });
      // Only where the page is still open: written after it was left, the
      // answer would start a kept copy, which the next visit shows as in force.
      if (queryClient.getQueryCache().find({ queryKey }) === undefined) return;
      queryClient.setQueryData<AIAccessView>(queryKey, view);
    },
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
}
