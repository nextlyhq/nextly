/**
 * The site's AI access settings: reading and changing the level, and who may
 * connect AI apps.
 *
 * Query keys: `["aiAccess"]` and `["whoMayConnectAIApps"]`, one setting each.
 * Neither begins with the other, so a change of one never stops the other's
 * read.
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
  changeWhoMayConnect,
  getAIAccess,
  getWhoMayConnect,
  type AIAccessChange,
  type AIAccessView,
  type WhoMayConnectChange,
  type WhoMayConnectView,
} from "@admin/services/aiAccessApi";

type SettingKey = readonly ["aiAccess"] | readonly ["whoMayConnectAIApps"];

const AI_ACCESS: SettingKey = ["aiAccess"];
const WHO_MAY_CONNECT: SettingKey = ["whoMayConnectAIApps"];

/**
 * A setting as the server reads it now. Read fresh on every visit
 * (`gcTime: 0`): another person may have changed it between two, and one kept
 * from before would be shown as the one in force.
 */
function useSetting<View>(
  queryKey: SettingKey,
  read: () => Promise<View>
): UseQueryResult<View, Error> {
  const { data: session } = useAuthSession();
  return useQuery<View, Error>({
    queryKey,
    queryFn: read,
    gcTime: 0,
    enabled: session?.isAuthenticated === true,
  });
}

/**
 * Change a setting. The server's answer replaces the read. A change that
 * failed has the setting read again before it is reported, since what the
 * page shows may be what was wrong: somebody else changed it, or this change
 * was made and only its answer was lost.
 */
function useChangeSetting<View, Change>(
  queryKey: SettingKey,
  change: (change: Change) => Promise<View>
): UseMutationResult<View, Error, Change> {
  const queryClient = useQueryClient();
  return useMutation<View, Error, Change>({
    mutationFn: change,
    onSuccess: async view => {
      // A read sent before the change would put the old one back over it.
      await queryClient.cancelQueries({ queryKey });
      // Only where the page is still open: written after it was left, the
      // answer would start a kept copy, which the next visit shows as in force.
      if (queryClient.getQueryCache().find({ queryKey }) === undefined) return;
      queryClient.setQueryData<View>(queryKey, view);
    },
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
}

/** The AI access level as it is now. */
export const useAIAccess = (): UseQueryResult<AIAccessView, Error> =>
  useSetting(AI_ACCESS, getAIAccess);

/** Change the level. */
export const useChangeAIAccess = (): UseMutationResult<
  AIAccessView,
  Error,
  AIAccessChange
> => useChangeSetting(AI_ACCESS, changeAIAccess);

/** Who may connect AI apps as it is now, for whoever manages AI access. */
export const useWhoMayConnect = (): UseQueryResult<WhoMayConnectView, Error> =>
  useSetting(WHO_MAY_CONNECT, getWhoMayConnect);

/** Reads the version of who may connect AI apps as it was last read, when asked. */
export function useWhoMayConnectVersion(): () => string | null | undefined {
  const queryClient = useQueryClient();
  return () =>
    queryClient.getQueryData<WhoMayConnectView>(WHO_MAY_CONNECT)?.version;
}

/** Change who may connect AI apps. */
export const useChangeWhoMayConnect = (): UseMutationResult<
  WhoMayConnectView,
  Error,
  WhoMayConnectChange
> => useChangeSetting(WHO_MAY_CONNECT, changeWhoMayConnect);
