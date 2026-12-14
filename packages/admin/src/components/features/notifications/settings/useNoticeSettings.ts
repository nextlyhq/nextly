"use client";

/**
 * The person's notification settings, and saving or resetting them. Kept
 * under the Inbox's own query key, so a change refreshes the Inbox's lists and
 * counts at once: In the app on or off changes what they show.
 *
 * @module components/features/notifications/settings/useNoticeSettings
 */
import {
  useIsMutating,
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
  type NoticeSettings,
} from "./notice-settings-api";

/**
 * The person's notification settings, for the Account settings section, with
 * whether the site can send email at all.
 */
export function useNoticeSettings(): UseQueryResult<NoticeSettings, Error> {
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

/** What every row's save is filed under, so Reset can wait for them all. */
const SETTING_SAVE_KEY = [...NOTICES_KEY, "settings", "save"] as const;

/**
 * Whether any row's change is being saved: Reset waits until none is, since
 * a save landing after it would bring back a choice Reset said it removed.
 */
export function useNoticeSettingSaving(): boolean {
  return useIsMutating({ mutationKey: SETTING_SAVE_KEY }) > 0;
}

/** Save one kind's change at once, then read every Inbox view and count again. */
export function useUpdateNoticeSetting(): UseMutationResult<
  NoticeSetting,
  Error,
  NoticeSettingChange
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: SETTING_SAVE_KEY,
    mutationFn: (change: NoticeSettingChange) =>
      noticeSettingsApi.update(change),
    onError: settingFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}

/** What "Reset to defaults" is filed under, so every mount can see it out. */
const SETTINGS_RESET_KEY = [...NOTICES_KEY, "settings", "reset"] as const;

/**
 * Whether a Reset is being saved, by any mount of the section: one sent
 * before the person left and came back is still out, and a change sent
 * meanwhile could land first and be removed by it.
 */
export function useNoticeSettingsResetting(): boolean {
  return useIsMutating({ mutationKey: SETTINGS_RESET_KEY }) > 0;
}

/** "Reset to defaults", then read every Inbox view, count and setting again. */
export function useResetNoticeSettings(): UseMutationResult<
  { reset: number },
  Error,
  void
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: SETTINGS_RESET_KEY,
    mutationFn: () => noticeSettingsApi.reset(),
    onError: settingFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}
