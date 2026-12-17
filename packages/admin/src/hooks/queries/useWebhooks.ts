"use client";

/**
 * Webhook query hooks.
 *
 * TanStack Query hooks for webhook endpoint CRUD, secret reveal, and the
 * connectivity test. Mutations invalidate the base `["webhooks"]` key so the
 * list refetches after a change (the house style — no optimistic updates).
 * Reveal and test are actions, not cache mutations, so they invalidate nothing;
 * the calling page reads their result via an `onSuccess` at the call site.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { deliveryKeys } from "@admin/hooks/queries/useDeliveries";
import { webhookApi } from "@admin/services/webhookApi";
import type {
  CreateWebhookInput,
  CreatedWebhook,
  ResendMissedEventsResult,
  RotateWebhookInput,
  UpdateWebhookInput,
  WebhookEndpointSummary,
  WebhookEventTypeEntry,
  WebhookTestResult,
} from "@admin/types/webhooks";

export const webhookKeys = {
  all: () => ["webhooks"] as const,
  lists: (): readonly ["webhooks", "list"] =>
    [...webhookKeys.all(), "list"] as const,
  detail: (id: string): readonly ["webhooks", "detail", string] =>
    [...webhookKeys.all(), "detail", id] as const,
  eventTypes: (): readonly ["webhooks", "event-types"] =>
    [...webhookKeys.all(), "event-types"] as const,
};

/**
 * The event types an endpoint may subscribe to, as the server lists them:
 * core's and every enabled plugin's. The list changes only when the server
 * starts with other plugins, so it is held for five minutes rather than read
 * on every screen, and read again after that, so a tab left open across a
 * restart picks up the new list.
 */
export function useWebhookEventTypes(): UseQueryResult<
  WebhookEventTypeEntry[],
  Error
> {
  return useQuery<WebhookEventTypeEntry[], Error>({
    queryKey: webhookKeys.eventTypes(),
    queryFn: () => webhookApi.listWebhookEventTypes(),
    staleTime: 5 * 60_000,
  });
}

/**
 * All endpoints. 30s stale keeps the list fresh across a settings session.
 * `enabled` lets a caller skip the fetch when the user can't read the list
 * (e.g. a create-only role that would otherwise get a 403).
 */
export function useWebhooks(options?: {
  enabled?: boolean;
}): UseQueryResult<WebhookEndpointSummary[], Error> {
  return useQuery<WebhookEndpointSummary[], Error>({
    queryKey: webhookKeys.lists(),
    queryFn: () => webhookApi.listWebhooks(),
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  });
}

/**
 * One endpoint, for the edit page. `enabled: false` lets a caller read an
 * endpoint another page already loaded without asking for it, as the browser
 * tab's title does on a delivery's page.
 */
export function useWebhook(
  id: string,
  options?: { enabled?: boolean }
): UseQueryResult<WebhookEndpointSummary, Error> {
  return useQuery<WebhookEndpointSummary, Error>({
    queryKey: webhookKeys.detail(id),
    queryFn: () => webhookApi.getWebhook(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
  });
}

/**
 * Create an endpoint. The result carries the one-time signing secret; the page
 * captures it in `onSuccess` and shows the reveal modal — it is gone after.
 */
export function useCreateWebhook(): UseMutationResult<
  CreatedWebhook,
  Error,
  CreateWebhookInput,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<CreatedWebhook, Error, CreateWebhookInput>({
    mutationFn: input => webhookApi.createWebhook(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}

/** Patch an endpoint (also enable/disable via `{ enabled }`). */
export function useUpdateWebhook(): UseMutationResult<
  WebhookEndpointSummary,
  Error,
  {
    id: string;
    input: UpdateWebhookInput;
  },
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<
    WebhookEndpointSummary,
    Error,
    { id: string; input: UpdateWebhookInput }
  >({
    mutationFn: ({ id, input }) => webhookApi.updateWebhook(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}

/** Soft-delete an endpoint. */
export function useDeleteWebhook(): UseMutationResult<
  void,
  Error,
  string,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: id => webhookApi.deleteWebhook(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}

/**
 * Rotate the signing secret. Invalidates the endpoint cache so the secret
 * lifecycle (primary + any overlapping secret) refetches; the page captures the
 * one-time new secret from the result in `onSuccess`.
 */
export function useRotateSecret(): UseMutationResult<
  CreatedWebhook,
  Error,
  {
    id: string;
    input: RotateWebhookInput;
  },
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<
    CreatedWebhook,
    Error,
    { id: string; input: RotateWebhookInput }
  >({
    mutationFn: ({ id, input }) => webhookApi.rotateSecret(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}

/** Retire overlapping secrets now; refetch so the lifecycle reflects it. */
export function useExpireOldSecrets(): UseMutationResult<
  WebhookEndpointSummary,
  Error,
  string,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<WebhookEndpointSummary, Error, string>({
    mutationFn: id => webhookApi.expireOldSecrets(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}

/** Reveal the signing secret(s) on demand (an action, not a cache mutation). */
export function useRevealSecret(): UseMutationResult<
  string[],
  Error,
  string,
  unknown
> {
  return useMutation<string[], Error, string>({
    mutationFn: id => webhookApi.revealSecret(id),
  });
}

/** Send a test ping and return its outcome. */
export function useTestEndpoint(): UseMutationResult<
  WebhookTestResult,
  Error,
  string,
  unknown
> {
  return useMutation<WebhookTestResult, Error, string>({
    mutationFn: id => webhookApi.testEndpoint(id),
  });
}

/**
 * Resend the events an endpoint missed while the site had it disabled. The
 * endpoint is read again, since the offer ends, and so is its delivery log,
 * where the resent events appear. Read again on a refusal too: a 409 means
 * the offer was answered elsewhere, and the page must stop offering it.
 */
export function useResendMissedEvents(): UseMutationResult<
  ResendMissedEventsResult,
  Error,
  string,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<ResendMissedEventsResult, Error, string>({
    mutationFn: id => webhookApi.resendMissedEvents(id),
    onSettled: (_result, _error, id) => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
      void queryClient.invalidateQueries({
        queryKey: deliveryKeys.endpoint(id),
      });
    },
  });
}

/**
 * Decline the resend offer; the endpoint is read again, without it, and on
 * a refusal too, since that means the offer was answered elsewhere.
 */
export function useDeclineMissedEvents(): UseMutationResult<
  void,
  Error,
  string,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: id => webhookApi.declineMissedEvents(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all() });
    },
  });
}
