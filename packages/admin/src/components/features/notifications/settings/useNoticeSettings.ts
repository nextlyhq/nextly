"use client";

/**
 * The person's notification settings, and saving or resetting them. Kept
 * under the Inbox's own query key, so a change refreshes the Inbox's lists and
 * counts at once: In the app on or off changes what they show.
 *
 * @module components/features/notifications/settings/useNoticeSettings
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

// From its own module, as the Inbox takes it.
import { toast } from "@admin/components/ui/toaster";

import { NOTICES_KEY } from "../useNotices";

import {
  noticeSettingsApi,
  type NoticeSetting,
  type NoticeSettingChange,
} from "./notice-settings-api";

/** The person's notification settings, for the Account settings section. */
export function useNoticeSettings(): UseQueryResult<NoticeSetting[], Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "settings"],
    queryFn: () => noticeSettingsApi.list(),
    staleTime: 10_000,
    retry: 1,
  });
}

/**
 * What a settings change that failed says: it was not saved, so the switch
 * goes back to where it was.
 */
function settingFailed(error: Error): void {
  toast.error("Your notification setting could not be saved", {
    description: error.message || "Try again in a moment.",
  });
}

/** Save one kind's change at once, then read every Inbox view and count again. */
export function useUpdateNoticeSetting(): UseMutationResult<
  NoticeSetting,
  Error,
  NoticeSettingChange
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: NoticeSettingChange) =>
      noticeSettingsApi.update(change),
    onError: settingFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}

/** "Reset to defaults", then read every Inbox view, count and setting again. */
export function useResetNoticeSettings(): UseMutationResult<
  { reset: number },
  Error,
  void
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => noticeSettingsApi.reset(),
    onError: settingFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}
