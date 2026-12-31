"use client";

import { Alert, AlertDescription, Button, Skeleton } from "@nextlyhq/ui";
import type React from "react";
import { useCallback } from "react";

import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { DeleteWebhookDialog } from "@admin/components/features/webhooks/DeleteWebhookDialog";
import { EditWebhookLayout } from "@admin/components/features/webhooks/EditWebhookLayout";
import { EndpointHealthNotice } from "@admin/components/features/webhooks/EndpointHealthNotice";
import { RotateSecretDialog } from "@admin/components/features/webhooks/RotateSecretDialog";
import { resendOffer } from "@admin/components/features/webhooks/status";
import { WebhookCredentialPanel } from "@admin/components/features/webhooks/WebhookCredentialPanel";
import { WebhookForm } from "@admin/components/features/webhooks/WebhookForm";
import { WebhookSecretModal } from "@admin/components/features/webhooks/WebhookSecretModal";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { toast } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import {
  useUpdateWebhook,
  useWebhook,
  useWebhookEventTypes,
} from "@admin/hooks/queries/useWebhooks";
import { useCan } from "@admin/hooks/useCan";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import {
  useEndpointHealthActions,
  useFailingLastError,
} from "@admin/hooks/useEndpointHealthActions";
import { useRouter } from "@admin/hooks/useRouter";
import { useWebhookDeletion } from "@admin/hooks/useWebhookDeletion";
import { useWebhookSecretActions } from "@admin/hooks/useWebhookSecretActions";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { navigateTo } from "@admin/lib/navigation";
import {
  toFormValues,
  toUpdateInput,
  type WebhookFormValues,
} from "@admin/lib/webhook-validation";

/**
 * This page renders the settings chrome in several branches — loading,
 * error and the resolved document — and its identity is the same in all of
 * them. Stated once here so the branches cannot drift apart.
 */
const WEBHOOK_PAGE = {
  title: "Edit Webhook",
  description: "Update the endpoint, events, and headers",
  crumb: "Edit Webhook",
  parentCrumb: { label: "Webhooks", href: ROUTES.SETTINGS_WEBHOOKS },
} as const;
const EditWebhookContent: React.FC<{ id: string }> = ({ id }) => {
  const { data: webhook, isLoading, isError, error } = useWebhook(id);
  // The tab names the webhook being edited once it has arrived.
  useDocumentTitle(webhook?.name);
  const { mutate: doUpdate, isPending } = useUpdateWebhook();
  const eventTypes = useWebhookEventTypes();
  const secretActions = useWebhookSecretActions(id);
  // `null` while the document is loading — the hook refuses to delete on it.
  const deletion = useWebhookDeletion(id, webhook?.name ?? null);
  // Enable, Send test and the resend offer, for the notice at the top.
  const healthActions = useEndpointHealthActions(id, webhook ?? null);
  const sayEnabled = healthActions.enabled;
  // A failing endpoint's notice names its newest delivery that failed.
  const lastFailure = useFailingLastError(id, webhook ?? null);

  // Reaching this page requires update-webhooks (registry-gated). Delete is a
  // separate grant, but `update-webhooks` is the management umbrella that
  // satisfies it too, so either one shows the control. (Both hooks are called
  // unconditionally — the OR is on their results, not the calls.)
  const canDeleteWebhooks = useCan("delete-webhooks");
  const canManageWebhooks = useCan("update-webhooks");
  const canDelete = canDeleteWebhooks || canManageWebhooks;
  // "Send from this staging site" is a safety setting of the site as well
  // as a change to the webhook: the server asks both permissions for it.
  const canChangeSettings = useCan("update-settings");

  // Answers the form with the endpoint as saved, which the form resets to, so
  // a save that keeps the page open leaves nothing unsaved; `null` when
  // nothing was saved, which leaves the form as it is.
  const handleSubmit = useCallback(
    (values: WebhookFormValues) =>
      new Promise<WebhookFormValues | null>(resolve => {
        if (!webhook) {
          resolve(null);
          return;
        }
        const input = toUpdateInput(values, { original: webhook });
        // An empty patch would fail the server's "at least one field" rule;
        // a no-op save is a no-op, not an error.
        if (Object.keys(input).length === 0) {
          toast.info("No changes to save.");
          resolve(null);
          return;
        }
        doUpdate(
          { id, input },
          {
            onSuccess: saved => {
              toast.success("Endpoint updated", {
                description: `"${values.name}" has been saved.`,
              });
              resolve(toFormValues(saved));
              // A save that enabled an endpoint the site had disabled opens
              // the resend offer, which is answered here, so the page stays.
              if (input.enabled === true && resendOffer(saved) !== null) {
                sayEnabled(saved);
                return;
              }
              navigateTo(ROUTES.SETTINGS_WEBHOOKS);
            },
            onError: (err: Error) => {
              toast.error("Update failed", {
                description: apiErrorMessage(err),
              });
              resolve(null);
            },
          }
        );
      }),
    [doUpdate, id, sayEnabled, webhook]
  );

  if (isError) {
    return (
      <PageErrorFallback
        error={error ?? new Error("Failed to load endpoint")}
      />
    );
  }

  if (isLoading || !webhook) {
    return <Skeleton className="h-130 w-full rounded-lg" />;
  }

  return (
    <>
      {/*
       * The ORDER is the layout's, not this page's. Stated there once so a
       * later edit here cannot quietly put the secret back below the form —
       * moving these props around changes nothing about where they render.
       */}
      <EditWebhookLayout
        notice={
          <EndpointHealthNotice
            webhook={webhook}
            actions={healthActions}
            deliveriesHref={buildRoute(ROUTES.SETTINGS_WEBHOOKS_DELIVERIES, {
              id,
            })}
            lastFailure={lastFailure}
          />
        }
        credential={
          <WebhookCredentialPanel
            secrets={webhook.secrets}
            canManage={canManageWebhooks}
            onReveal={secretActions.reveal}
            isRevealing={secretActions.isRevealing}
            onRotate={() => secretActions.setConfirmingRotate(true)}
            isRotating={secretActions.isRotating}
            onExpireOld={secretActions.expireOld}
            isExpiring={secretActions.isExpiring}
            deliveriesHref={buildRoute(ROUTES.SETTINGS_WEBHOOKS_DELIVERIES, {
              id,
            })}
          />
        }
        configuration={
          <WebhookForm
            // Not remounted when Enable in the notice turns the endpoint on:
            // the form moves its Enabled switch alone, so the person's other
            // unsaved edits (a corrected URL) stay to be saved.
            defaultValues={toFormValues(webhook)}
            eventTypes={eventTypes.data}
            eventTypesFailed={eventTypes.isError}
            existingHeaderNames={
              webhook.headers ? Object.keys(webhook.headers) : []
            }
            savedUrlPrefix={webhook.urlPrefix}
            canChangeStagingSwitch={canManageWebhooks && canChangeSettings}
            onSubmit={handleSubmit}
            isPending={isPending}
            submitLabel="Save changes"
            pendingLabel="Saving…"
          />
        }
        dangerZone={
          canDelete ? (
            <div className="mt-6 flex justify-end">
              <Button
                type="button"
                variant="destructive"
                onClick={() => deletion.setConfirming(true)}
              >
                Delete endpoint
              </Button>
            </div>
          ) : undefined
        }
      />

      <WebhookSecretModal
        open={secretActions.revealed !== null}
        secrets={secretActions.revealed}
        oneTime={false}
        onClose={secretActions.dismissRevealed}
      />

      <WebhookSecretModal
        open={secretActions.rotated !== null}
        secrets={
          secretActions.rotated !== null ? [secretActions.rotated] : null
        }
        oneTime
        canRevealLater
        onClose={secretActions.dismissRotated}
      />

      <RotateSecretDialog
        open={secretActions.confirmingRotate}
        onOpenChange={secretActions.setConfirmingRotate}
        webhookName={webhook.name}
        onConfirm={secretActions.rotate}
        isPending={secretActions.isRotating}
      />

      <DeleteWebhookDialog
        open={deletion.confirming}
        onOpenChange={deletion.setConfirming}
        webhook={webhook}
        onConfirm={deletion.confirm}
        isPending={deletion.isDeleting}
      />
    </>
  );
};

export default function EditWebhookPage(): React.JSX.Element {
  const { route } = useRouter();
  const id =
    route?.params?.id && typeof route.params.id === "string"
      ? route.params.id
      : null;

  if (!id) {
    return (
      <PageContainer type="form">
        <SettingsLayout {...WEBHOOK_PAGE}>
          <Alert variant="destructive">
            <AlertDescription>
              Invalid endpoint ID. Please go back and try again.
            </AlertDescription>
          </Alert>
          <div className="mt-4">
            <Link href={ROUTES.SETTINGS_WEBHOOKS}>
              <Button variant="outline">Back to Webhooks</Button>
            </Link>
          </div>
        </SettingsLayout>
      </PageContainer>
    );
  }

  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="form">
        <SettingsLayout {...WEBHOOK_PAGE}>
          <EditWebhookContent id={id} />
        </SettingsLayout>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
