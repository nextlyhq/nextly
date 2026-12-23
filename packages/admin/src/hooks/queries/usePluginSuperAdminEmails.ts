/**
 * The emails plugins may send the site's owners: the list Settings shows,
 * and turning one off or back on.
 *
 * Query key: `["pluginSuperAdminEmails"]`, the whole list.
 *
 * @module hooks/queries/usePluginSuperAdminEmails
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
  listPluginSuperAdminEmails,
  setPluginSuperAdminEmail,
  type PluginSuperAdminEmailChoice,
  type PluginSuperAdminEmailSetting,
} from "@admin/services/pluginSuperAdminEmailsApi";

const pluginSuperAdminEmailKeys = {
  all: () => ["pluginSuperAdminEmails"] as const,
};

/**
 * Every declared event, with whether it is on. Asked only of a signed-in
 * owner: the route refuses anyone else, and a refused read is asked again by
 * every reader that mounts after it.
 */
export function usePluginSuperAdminEmails(
  isOwner: boolean
): UseQueryResult<PluginSuperAdminEmailSetting[], Error> {
  const { data: session } = useAuthSession();
  return useQuery<PluginSuperAdminEmailSetting[], Error>({
    queryKey: pluginSuperAdminEmailKeys.all(),
    queryFn: listPluginSuperAdminEmails,
    enabled: session?.isAuthenticated === true && isOwner,
  });
}

/** The list with `item` in place of the row for the same plugin and event. */
function withSetting(
  list: readonly PluginSuperAdminEmailSetting[] | undefined,
  item: PluginSuperAdminEmailSetting
): PluginSuperAdminEmailSetting[] | undefined {
  return list?.map(row =>
    row.plugin === item.plugin && row.event === item.event ? item : row
  );
}

/**
 * Turn one event off or back on. The list takes the server's answer for that
 * row, which is the stored state whether or not this change moved it (another
 * owner may have made the same choice first).
 */
export function useSetPluginSuperAdminEmail(): UseMutationResult<
  PluginSuperAdminEmailSetting,
  Error,
  PluginSuperAdminEmailChoice
> {
  const queryClient = useQueryClient();
  return useMutation<
    PluginSuperAdminEmailSetting,
    Error,
    PluginSuperAdminEmailChoice
  >({
    mutationFn: choice => setPluginSuperAdminEmail(choice),
    onSuccess: async item => {
      // A read of the list sent before this change would answer with the
      // state before it and put that back over the saved one: stop it first.
      await queryClient.cancelQueries({
        queryKey: pluginSuperAdminEmailKeys.all(),
      });
      queryClient.setQueryData<PluginSuperAdminEmailSetting[] | undefined>(
        pluginSuperAdminEmailKeys.all(),
        list => withSetting(list, item)
      );
    },
  });
}
