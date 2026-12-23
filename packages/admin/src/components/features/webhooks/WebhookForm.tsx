"use client";

/**
 * WebhookForm — presentational create/edit form for a webhook endpoint.
 *
 * The parent owns the mutation: this emits validated `WebhookFormValues` (mapped
 * to a create or a minimal-patch update by the caller). Header values are never
 * seeded back from a read — they are hidden and the editable list starts empty —
 * so the form states the "keep, replace, or remove" choice explicitly rather
 * than echoing the redacted placeholder.
 */

import { zodResolver } from "@hookform/resolvers/zod";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  FieldShell,
  FormActions,
  Grid,
  Input,
  Switch,
} from "@nextlyhq/ui";
import type React from "react";
import { useEffect, useRef } from "react";
import {
  Controller,
  useFieldArray,
  useForm,
  type Control,
  type UseFormReturn,
} from "react-hook-form";

import {
  SettingsRowGroup,
  SettingsSection,
} from "@admin/components/features/settings";
import { Info, Loader2, Plus, Trash2 } from "@admin/components/icons";
import { Form, FormField } from "@admin/components/ui/form";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { webhookEventChoices } from "@admin/lib/webhook-event-choices";
import {
  webhookFormSchema,
  type WebhookFormValues,
} from "@admin/lib/webhook-validation";
import type {
  WebhookEventType,
  WebhookEventTypeEntry,
} from "@admin/types/webhooks";

/**
 * The ticked types the server no longer lists, when the subscription is being
 * changed; none when the events are left as they were, which keeps them.
 */
function unavailableToChange(
  values: WebhookFormValues,
  original: WebhookFormValues | undefined,
  listed: readonly WebhookEventTypeEntry[] | undefined
): WebhookEventType[] {
  if (listed === undefined || values.allEvents) return [];
  const before = original?.allEvents ? [] : (original?.eventTypes ?? []);
  const unchanged =
    original !== undefined &&
    !original.allEvents &&
    before.length === values.eventTypes.length &&
    before.every(type => values.eventTypes.includes(type));
  if (unchanged) return [];
  return webhookEventChoices(listed, values.eventTypes)
    .filter(choice => choice.unavailable)
    .map(choice => choice.type);
}

/** What "Send from this staging site" says first, to everyone. */
const STAGING_SWITCH_LEAD =
  "This is a staging site: it sends this webhook's deliveries only while this is on.";

const EMPTY_VALUES: WebhookFormValues = {
  name: "",
  url: "",
  hasSavedUrl: false,
  allEvents: false,
  eventTypes: [],
  headers: [],
  clearExistingHeaders: false,
  enabled: true,
  sendFromStaging: null,
};

export interface WebhookFormProps {
  defaultValues?: WebhookFormValues;
  /**
   * The event types the server lists, which the subscription offers;
   * `undefined` while they load. Until they arrive, nothing is offered, so a
   * chosen type is never shown as unavailable only because the list is late.
   */
  eventTypes: readonly WebhookEventTypeEntry[] | undefined;
  /** The list could not be loaded. */
  eventTypesFailed?: boolean;
  /** Names of headers already configured (values are hidden), shown read-only. */
  existingHeaderNames?: string[];
  /**
   * On edit: the saved address's start (scheme, host, start of path). The
   * address itself is never sent back, so the field starts empty and a typed
   * address replaces it.
   */
  savedUrlPrefix?: string;
  /**
   * Whether the person may change "Send from this staging site", which the
   * form shows only where its values carry the switch (`sendFromStaging` not
   * `null`: on edit, on a staging site). Changing it asks the settings
   * permission as well as the webhook's, so without both it is shown, off
   * to the touch, saying who can.
   */
  canChangeStagingSwitch?: boolean;
  /**
   * Save the values. It may answer with a promise of the values the endpoint
   * holds once saved, or `null` when nothing was saved: the form then resets
   * to them, so a save that keeps the page open leaves nothing unsaved.
   */
  onSubmit: (
    values: WebhookFormValues
  ) => void | Promise<WebhookFormValues | null>;
  isPending: boolean;
  submitLabel: string;
  pendingLabel: string;
}

/**
 * "Send from this staging site", where the endpoint as read carries the
 * switch (`stored` not `null`): only a staging site's read does, so a new
 * endpoint and a local or production site's show none. Off to the touch for
 * a person who may not change settings, and saying who can.
 */
function StagingSwitchField({
  control,
  stored,
  canChange,
  isPending,
}: {
  control: Control<WebhookFormValues>;
  stored: boolean | null | undefined;
  canChange: boolean;
  isPending: boolean;
}): React.ReactElement | null {
  if (stored === undefined || stored === null) return null;
  const who = canChange
    ? "While off, each one is recorded as not sent."
    : "Only people who may change settings can switch it.";
  return (
    <FormField
      control={control}
      name="sendFromStaging"
      render={({ field, fieldState }) => (
        <FieldShell
          label="Send from this staging site"
          description={`${STAGING_SWITCH_LEAD} ${who}`}
          error={fieldState.error?.message}
        >
          <Switch
            checked={field.value === true}
            onCheckedChange={field.onChange}
            disabled={isPending || !canChange}
          />
        </FieldShell>
      )}
    />
  );
}

/**
 * A switch's stored value, as the page last read it, followed, value and
 * default alike, when something else on the page changes it, so every other
 * unsaved edit stays and a save sends the switch only where the person moved
 * it from what the page last read:
 *
 * - Enabled, when Enable in the endpoint's notice turns the endpoint on;
 * - "Send from this staging site", when that read-back brings another
 *   person's change, which a rename must not undo. A person who had switched
 *   it here loses nothing: a switch has two values, so a read that moved it
 *   moved it to theirs.
 *
 * Answers the value as last read.
 */
function useSwitchFollowsStored(
  form: UseFormReturn<WebhookFormValues>,
  defaultValues: WebhookFormValues | undefined,
  name: "enabled" | "sendFromStaging"
): boolean | null | undefined {
  const stored = defaultValues?.[name];
  const seen = useRef(stored);
  useEffect(() => {
    if (stored === undefined || stored === seen.current) return;
    seen.current = stored;
    // Each field by its own name, so its value keeps its own type.
    if (name === "sendFromStaging") {
      form.resetField("sendFromStaging", { defaultValue: stored });
    } else if (stored !== null) {
      form.resetField("enabled", { defaultValue: stored });
    }
  }, [form, name, stored]);
  return stored;
}

export const WebhookForm: React.FC<WebhookFormProps> = ({
  defaultValues,
  eventTypes,
  eventTypesFailed = false,
  existingHeaderNames,
  savedUrlPrefix,
  canChangeStagingSwitch = false,
  onSubmit,
  isPending,
  submitLabel,
  pendingLabel,
}) => {
  const form = useForm<WebhookFormValues>({
    resolver: zodResolver(webhookFormSchema),
    defaultValues: defaultValues ?? EMPTY_VALUES,
  });

  // Each switch follows its stored value when the page reads it again.
  useSwitchFollowsStored(form, defaultValues, "enabled");
  const storedStagingSwitch = useSwitchFollowsStored(
    form,
    defaultValues,
    "sendFromStaging"
  );

  const headers = useFieldArray({ control: form.control, name: "headers" });
  const allEvents = form.watch("allEvents");
  const selectedTypes = form.watch("eventTypes");
  const clearExistingHeaders = form.watch("clearExistingHeaders");
  const hasExistingHeaders = (existingHeaderNames?.length ?? 0) > 0;

  const toggleEventType = (type: WebhookEventType) => {
    const next = selectedTypes.includes(type)
      ? selectedTypes.filter(value => value !== type)
      : [...selectedTypes, type];
    form.setValue("eventTypes", next, { shouldValidate: true });
  };

  const handleSubmit = (values: WebhookFormValues) => {
    // A type the server no longer lists is kept while the events are left as
    // they were, but a changed subscription is judged afresh on save, and the
    // server refuses it. Said here, by name, rather than as a refused save.
    const stillUnavailable = unavailableToChange(
      values,
      defaultValues,
      eventTypes
    );
    if (stillUnavailable.length > 0) {
      form.setError("eventTypes", {
        message: `${stillUnavailable.join(", ")} can no longer be subscribed to. Untick ${stillUnavailable.length === 1 ? "it" : "them"} to change this endpoint's events, or leave the events as they were.`,
      });
      return;
    }
    const saving = onSubmit(values);
    if (saving instanceof Promise) {
      void saving.then(saved => {
        if (saved !== null) form.reset(saved);
      });
    }
  };

  const eventError = form.formState.errors.eventTypes?.message;
  const headersError =
    typeof form.formState.errors.headers?.message === "string"
      ? form.formState.errors.headers.message
      : undefined;

  return (
    <Form {...form}>
      <form
        onSubmit={e => {
          void form.handleSubmit(handleSubmit)(e);
        }}
        className="space-y-6"
      >
        <SettingsSection label="Endpoint">
          <FormField
            control={form.control}
            name="name"
            render={({ field, fieldState }) => (
              <FieldShell
                label="Name"
                description="A label to identify this endpoint."
                error={fieldState.error?.message}
              >
                <Input
                  placeholder="e.g. Orders sync"
                  autoFocus
                  disabled={isPending}
                  {...field}
                />
              </FieldShell>
            )}
          />

          <FormField
            control={form.control}
            name="url"
            render={({ field, fieldState }) => (
              <FieldShell
                label="Payload URL"
                description={
                  // On edit the saved address is named by its start only: it
                  // is stored encrypted and never sent back, as a credential
                  // field here never shows its value.
                  savedUrlPrefix === undefined
                    ? "The HTTPS endpoint that receives signed events."
                    : `Saved address: ${savedUrlPrefix}… It is stored encrypted, so only its start is shown. Enter a new address to replace it.`
                }
                error={fieldState.error?.message}
              >
                <Input
                  placeholder={
                    savedUrlPrefix === undefined
                      ? "https://example.com/webhooks"
                      : "Leave empty to keep the saved address"
                  }
                  inputMode="url"
                  disabled={isPending}
                  {...field}
                />
              </FieldShell>
            )}
          />

          <FormField
            control={form.control}
            name="enabled"
            render={({ field, fieldState }) => (
              <FieldShell
                label="Enabled"
                description="Disabled endpoints receive no deliveries."
                error={fieldState.error?.message}
              >
                <Switch
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={isPending}
                />
              </FieldShell>
            )}
          />

          <StagingSwitchField
            control={form.control}
            stored={storedStagingSwitch}
            canChange={canChangeStagingSwitch}
            isPending={isPending}
          />
        </SettingsSection>

        <SettingsSection label="Events">
          {/* Not a FieldShell (or SettingsRow) candidate: a switch and a
              conditional grid of checkboxes are several independently-
              focusable controls, not one a `label for` can name. Grouped
              with `role="group"`/`aria-labelledby` instead. */}
          <SettingsRowGroup
            label="Subscription"
            description="Choose which events are delivered to this endpoint."
          >
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Controller
                  control={form.control}
                  name="allEvents"
                  render={({ field }) => (
                    <Switch
                      checked={field.value}
                      onCheckedChange={value => {
                        field.onChange(value);
                        // The wildcard must be used alone; clear specifics.
                        if (value)
                          form.setValue("eventTypes", [], {
                            shouldValidate: true,
                          });
                      }}
                      disabled={isPending}
                    />
                  )}
                />
                All events (current and future)
              </label>

              {!allEvents && eventTypesFailed && (
                <p className="text-sm text-danger-text">
                  Could not load the event types. Reload the page to try again.
                </p>
              )}
              {!allEvents && !eventTypesFailed && eventTypes === undefined && (
                <p className="text-sm text-muted-foreground">
                  Loading event types…
                </p>
              )}
              {!allEvents && eventTypes !== undefined && (
                <Grid cols={2} gap={2} responsive>
                  {webhookEventChoices(eventTypes, selectedTypes).map(
                    choice => (
                      <label
                        key={choice.type}
                        className="flex items-center gap-2 text-sm text-foreground"
                      >
                        <Checkbox
                          checked={selectedTypes.includes(choice.type)}
                          onCheckedChange={() => toggleEventType(choice.type)}
                          disabled={isPending}
                        />
                        <code className="font-mono text-xs">{choice.type}</code>
                        {choice.label !== choice.type && (
                          <span className="text-muted-foreground">
                            {choice.label}
                          </span>
                        )}
                        {/* Kept and named, so saving does not drop it unseen;
                          unticking it is how it is removed. */}
                        {choice.unavailable && (
                          <span className="text-muted-foreground">
                            (unavailable)
                          </span>
                        )}
                      </label>
                    )
                  )}
                </Grid>
              )}

              {eventError && (
                <p className="text-sm text-danger-text">{eventError}</p>
              )}
            </div>
          </SettingsRowGroup>
        </SettingsSection>

        <SettingsSection label="Custom headers">
          {/* Not a FieldShell (or SettingsRow) candidate: an alert, a
              clear-all toggle, a dynamic list of name/value pairs and an
              add/remove control are several independently-focusable
              controls, not one a `label for` can name. Grouped with
              `role="group"`/`aria-labelledby` instead. */}
          <SettingsRowGroup
            label="Headers"
            description="Optional static headers sent with every delivery."
          >
            <div className="space-y-3">
              {hasExistingHeaders && (
                <Alert variant="info" role="status">
                  <Info className="h-4 w-4" />
                  <AlertDescription>
                    Currently sending {existingHeaderNames?.length} header
                    {existingHeaderNames?.length === 1 ? "" : "s"} (values
                    hidden): {existingHeaderNames?.join(", ")}. Leave this
                    section empty to keep them, add headers to replace the whole
                    set, or remove them all below.
                  </AlertDescription>
                </Alert>
              )}

              {hasExistingHeaders && (
                <label className="flex items-center gap-2 text-sm text-foreground">
                  <Controller
                    control={form.control}
                    name="clearExistingHeaders"
                    render={({ field }) => (
                      <Switch
                        checked={field.value}
                        onCheckedChange={value => {
                          field.onChange(value);
                          // Drop any entered rows so "remove all" can't leave
                          // stale replacement headers behind.
                          if (value) form.setValue("headers", []);
                        }}
                        disabled={isPending}
                      />
                    )}
                  />
                  Remove all current headers
                </label>
              )}

              {!clearExistingHeaders &&
                headers.fields.map((row, index) => (
                  <div key={row.id} className="flex items-start gap-2">
                    <FormField
                      control={form.control}
                      name={`headers.${index}.name`}
                      render={({ field, fieldState }) => (
                        <FieldShell
                          error={fieldState.error?.message}
                          className="flex-1"
                          width="fill"
                        >
                          <Input
                            placeholder="Header name"
                            disabled={isPending}
                            {...field}
                          />
                        </FieldShell>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`headers.${index}.value`}
                      render={({ field, fieldState }) => (
                        <FieldShell
                          error={fieldState.error?.message}
                          className="flex-1"
                          width="fill"
                        >
                          <Input
                            placeholder="Value"
                            disabled={isPending}
                            {...field}
                          />
                        </FieldShell>
                      )}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      onClick={() => headers.remove(index)}
                      disabled={isPending}
                      aria-label="Remove header"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}

              {headersError && !clearExistingHeaders && (
                <p className="text-sm text-danger-text">{headersError}</p>
              )}

              {clearExistingHeaders ? (
                <p className="text-sm text-muted-foreground">
                  All current headers will be removed on save.
                </p>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => headers.append({ name: "", value: "" })}
                  disabled={isPending}
                >
                  <Plus className="h-4 w-4" />
                  Add header
                </Button>
              )}
            </div>
          </SettingsRowGroup>
        </SettingsSection>

        <FormActions dirty={form.formState.isDirty}>
          <Link href={ROUTES.SETTINGS_WEBHOOKS}>
            <Button type="button" variant="outline" disabled={isPending}>
              Cancel
            </Button>
          </Link>
          <Button type="submit" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {pendingLabel}
              </>
            ) : (
              submitLabel
            )}
          </Button>
        </FormActions>
      </form>
    </Form>
  );
};
