/**
 * System Alert Emails Query Hooks
 *
 * TanStack Query hooks for the site's "Email system alerts" setting, shown
 * in Settings › Background Jobs to the people who receive system alerts.
 *
 * Query Keys:
 * - `["systemAlertEmails"]` — singleton query key
 *
 * @module hooks/queries/useSystemAlertEmails
 * @experimental
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  getSystemAlertEmails,
  updateSystemAlertEmails,
  type SystemAlertEmailsRecord,
} from "@admin/services/systemAlertEmailsApi";

const systemAlertEmailsKeys = {
  all: () => ["systemAlertEmails"] as const,
};

/**
 * The setting as the server reads it now. Asked only where `enabled` says
 * the person may read it: the route refuses anyone else, and a refused query
 * would be asked again by every reader that mounts. Read fresh on every visit
 * (`gcTime: 0`), since a server restarted with the variable set can hold the
 * emails off between two visits.
 */
export function useSystemAlertEmails(
  enabled: boolean
): UseQueryResult<SystemAlertEmailsRecord, Error> {
  return useQuery<SystemAlertEmailsRecord, Error>({
    queryKey: systemAlertEmailsKeys.all(),
    queryFn: getSystemAlertEmails,
    gcTime: 0,
    enabled,
  });
}

/**
 * Turn the setting on or off. The server's answer replaces the cached read,
 * so the section shows what was stored rather than what was asked.
 */
export function useUpdateSystemAlertEmails(): UseMutationResult<
  SystemAlertEmailsRecord,
  Error,
  { enabled: boolean },
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<SystemAlertEmailsRecord, Error, { enabled: boolean }>({
    mutationFn: data => updateSystemAlertEmails(data),
    onSuccess: data => {
      queryClient.setQueryData(systemAlertEmailsKeys.all(), data);
    },
  });
}
