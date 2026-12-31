/**
 * Usage Data Query Hooks
 *
 * TanStack Query hooks for the site's "Share anonymous usage data" switch,
 * shown in Settings › General › Usage data.
 *
 * Query Keys:
 * - `["usageData"]` — singleton query key
 * - `["usageData", "notice"]` — the usage data notice owed to the person
 *   signed in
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

import { toast } from "@admin/components/ui/toaster";
import { useAuthSession } from "@admin/hooks/queries/useAuthSession";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { settingsChangesAllowed } from "@admin/lib/permissions/settings-changes";
import {
  dismissUsageNotice,
  getUsageData,
  getUsageNotice,
  updateUsageData,
  type UsageDataRecord,
  type UsageNoticeRecord,
} from "@admin/services/usageDataApi";

const usageDataKeys = {
  all: () => ["usageData"] as const,
  notice: () => ["usageData", "notice"] as const,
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

/**
 * The usage data notice owed to the person signed in. Asked only of a
 * signed-in person who may change general settings, as the route asks: anyone
 * else would be refused on every dashboard visit, and is owed no notice.
 *
 * @experimental
 */
export function useUsageNotice(): UseQueryResult<UsageNoticeRecord, Error> {
  const { data: session } = useAuthSession();
  const { hasPermission } = useCurrentUserPermissions();
  const mayChange = settingsChangesAllowed(hasPermission).update;
  return useQuery<UsageNoticeRecord, Error>({
    queryKey: usageDataKeys.notice(),
    queryFn: getUsageNotice,
    enabled: session?.isAuthenticated === true && mayChange,
  });
}

/**
 * Keep that the person signed in has seen a notice version. The notice leaves
 * at once: the cached read says none is owed while the dismissal is on its
 * way, and a read already in flight is cancelled so it cannot bring the
 * notice back. Refused, the read is put back, so the notice returns, and a
 * toast says why. Kept here rather than at the call, so it also holds when the
 * notice has already left the page, as it does when its link is followed.
 *
 * @experimental
 */
export function useDismissUsageNotice(): UseMutationResult<
  UsageNoticeRecord,
  Error,
  number,
  { previous: UsageNoticeRecord | undefined }
> {
  const queryClient = useQueryClient();
  const key = usageDataKeys.notice();
  return useMutation<
    UsageNoticeRecord,
    Error,
    number,
    { previous: UsageNoticeRecord | undefined }
  >({
    mutationFn: version => dismissUsageNotice(version),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<UsageNoticeRecord>(key);
      queryClient.setQueryData<UsageNoticeRecord>(key, { version: null });
      return { previous };
    },
    onError: (error, _version, context) => {
      if (context?.previous)
        queryClient.setQueryData<UsageNoticeRecord>(key, context.previous);
      toast.error("The notice could not be dismissed", {
        description: error.message,
      });
    },
    // What the server says is owed after the dismissal.
    onSuccess: data => {
      queryClient.setQueryData<UsageNoticeRecord>(key, data);
    },
  });
}
