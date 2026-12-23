"use client";

/**
 * Settings › Environments' reads and changes: how the site behaves
 * (`GET /api/environment/settings`), the test inbox
 * (`PATCH /api/environment/test-inbox`), and a held send's release or
 * discard (`POST /api/environment/held-sends/:id/release|discard`).
 *
 * A change reads the page again, and the held banner's answer with it, so
 * what waits is counted once, by the server, wherever it is shown.
 *
 * @module components/features/environments/settings/useEnvironmentsSettings
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { toast } from "@admin/components/ui";
import { fetcher } from "@admin/lib/api/fetcher";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";

import {
  parseEnvironmentSettings,
  type EnvironmentSettings,
} from "./environments-settings-model";

/** The page's query key. */
const SETTINGS_KEY = ["environment", "settings"] as const;

/** The held banner's query key (`useHeldRoute`), read again after a change. */
const HELD_KEY = ["environment", "held"] as const;

/**
 * How the site behaves, read into what the page draws; null where the answer
 * can't be read. Never cached past the page: what waits changes with every
 * send.
 */
export function useEnvironmentsSettings(): UseQueryResult<
  EnvironmentSettings | null,
  Error
> {
  return useQuery<unknown, Error, EnvironmentSettings | null>({
    queryKey: SETTINGS_KEY,
    queryFn: () => fetcher<unknown>("/environment/settings", {}, true),
    select: parseEnvironmentSettings,
    gcTime: 0,
  });
}

/** Read the page and the held banner again after a change. */
function useRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }),
      queryClient.invalidateQueries({ queryKey: HELD_KEY }),
    ]);
  };
}

/** The server's word on a change: what it says happened. */
interface ChangeAnswer {
  message: string;
}

/** Set the test inbox, or remove it with an empty address. */
export function useChangeTestInbox(): UseMutationResult<
  ChangeAnswer,
  Error,
  string
> {
  const refresh = useRefresh();
  return useMutation<ChangeAnswer, Error, string>({
    mutationFn: address =>
      fetcher<ChangeAnswer>(
        "/environment/test-inbox",
        {
          method: "PATCH",
          body: JSON.stringify({
            address: address.trim() === "" ? null : address.trim(),
          }),
        },
        true
      ),
    // Said here, and before the page is read again: that read redraws the
    // field from what is stored, and a word left to the field's own call is
    // never said once the field is gone.
    onSuccess: async answer => {
      toast.success(answer.message);
      await refresh();
    },
    onError: error => {
      toast.error("The test inbox could not be saved", {
        description: apiErrorMessage(error, "Try again in a moment."),
      });
    },
  });
}

/** A held send, and what a person does with it. */
export interface HeldSendDecision {
  id: string;
  action: "release" | "discard";
}

/** Release or discard a held send. */
export function useDecideHeldSend(): UseMutationResult<
  ChangeAnswer,
  Error,
  HeldSendDecision
> {
  const refresh = useRefresh();
  return useMutation<ChangeAnswer, Error, HeldSendDecision>({
    mutationFn: ({ id, action }) =>
      fetcher<ChangeAnswer>(
        `/environment/held-sends/${encodeURIComponent(id)}/${action}`,
        { method: "POST" },
        true
      ),
    // Said here, before the page is read again: releasing or discarding the
    // last one can take the whole list away, and its word with it.
    onSuccess: answer => {
      toast.success(answer.message);
    },
    onError: (error, { action }) => {
      toast.error(
        action === "release"
          ? "It could not be released"
          : "It could not be discarded",
        { description: apiErrorMessage(error, "Try again in a moment.") }
      );
    },
    onSettled: refresh,
  });
}
