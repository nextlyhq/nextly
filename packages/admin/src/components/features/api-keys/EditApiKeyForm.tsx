"use client";

/**
 * EditApiKeyForm
 *
 * Full-page form for editing an API key's name, description and agent mark.
 * Token type, role, and expiry are set at creation and immutable — they are shown in a
 * read-only section so the key's context is visible without being editable.
 * Uses the shared FieldShell layout so it matches the create
 * page and the rest of /admin/settings.
 */

import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FieldShell, FormActions, Input, Textarea } from "@nextlyhq/ui";
import { useEffect, type ReactNode, type JSX } from "react";
import { useForm } from "react-hook-form";

import { SettingsSection } from "@admin/components/features/settings";
import { Loader2 } from "@admin/components/icons";
import { Form, FormField } from "@admin/components/ui/form";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { z } from "@admin/lib/forms/form-zod";
import type { ApiKeyMeta } from "@admin/services/apiKeyApi";

import { AGENT_KEY_MUST_END, AgentKeyField } from "./AgentKeyField";

// ============================================================
// Schema
// ============================================================

const editApiKeySchema: z.ZodMiniObject<{
  name: z.ZodMiniString<string>;
  description: z.ZodMiniOptional<z.ZodMiniString<string>>;
  forAgent: z.ZodMiniBoolean<boolean>;
}> = z.object({
  name: z
    .string()
    .check(
      z.minLength(1, "Name is required"),
      z.maxLength(100, "Name is too long")
    ),
  description: z.optional(
    z.string().check(z.maxLength(500, "Description is too long"))
  ),
  forAgent: z.boolean(),
});

export type EditApiKeyFormValues = z.infer<typeof editApiKeySchema>;

/**
 * What a save asks to change: the name and description as entered, and the
 * agent mark only when this admin moved its switch from the value the form
 * loaded with. A mark another admin changed while this form was open is then
 * left as they set it, rather than undone by a rename.
 */
export type EditApiKeySubmission = Omit<EditApiKeyFormValues, "forAgent"> & {
  forAgent?: boolean;
};

// ============================================================
// Helpers
// ============================================================

const TOKEN_TYPE_LABELS: Record<ApiKeyMeta["tokenType"], string> = {
  "read-only": "Read-only",
  "full-access": "Full access",
  "role-based": "Role-based",
};

function formatDate(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * A read-only row that visually matches SettingsRow (label left, value right).
 *
 * Left as its own hand-rolled row rather than `FieldShell`: it renders no
 * input, so there is nothing for a computed id or `aria-describedby` to
 * attach to — the label just names a static value.
 *
 * It carries no vertical padding of its own, and that absence is deliberate.
 * The enclosing `FormSection` applies the rhythm to every direct child through
 * `--nx-field-gap`, so the section's edge inset and the gap between two rows
 * are one measurement. The two paddings would be additive, so a row that
 * restored its own would render at double the gap while looking correct in
 * isolation.
 */
function ReadOnlyRow({
  label,
  description,
  value,
}: {
  label: string;
  description?: string;
  value: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[2fr_3fr] gap-4 md:gap-8 items-start">
      <div className="flex flex-col">
        <span className="text-sm font-semibold text-foreground">{label}</span>
        {description && (
          <span className="mt-0.5 text-xs text-muted-foreground leading-relaxed">
            {description}
          </span>
        )}
      </div>
      <div className="w-full text-sm text-foreground">{value}</div>
    </div>
  );
}

// ============================================================
// Component
// ============================================================

export interface EditApiKeyFormProps {
  apiKey: ApiKeyMeta;
  isPending: boolean;
  onSubmit: (values: EditApiKeySubmission) => void;
}

export function EditApiKeyForm({
  apiKey,
  isPending,
  onSubmit,
}: EditApiKeyFormProps): JSX.Element {
  const form = useForm<EditApiKeyFormValues>({
    resolver: zodResolver(editApiKeySchema),
    defaultValues: {
      name: apiKey.name,
      description: apiKey.description ?? "",
      forAgent: apiKey.forAgent,
    },
  });

  // Keep the form in sync when the loaded key's values change, but never clobber
  // unsaved edits: a cache refetch shouldn't discard what the user is typing.
  useEffect(() => {
    if (form.formState.isDirty) return;
    form.reset({
      name: apiKey.name,
      description: apiKey.description ?? "",
      forAgent: apiKey.forAgent,
    });
  }, [apiKey.name, apiKey.description, apiKey.forAgent, form]);

  // The mark goes with a save only when this admin moved its switch from
  // the value the form loaded with (see EditApiKeySubmission).
  const submitChanged = ({ forAgent, ...rest }: EditApiKeyFormValues) => {
    const moved = form.getFieldState("forAgent").isDirty;
    // The server's own rule, said before saving: an agent's key always ends,
    // so a key that never ends can't be marked as one. An agent's key that
    // already never ends still saves a rename, its mark unsent.
    if (moved && forAgent && apiKey.expiresAt === null) {
      form.setError("forAgent", { message: AGENT_KEY_MUST_END });
      return;
    }
    onSubmit(moved ? { ...rest, forAgent } : rest);
  };

  const tokenTypeLabel =
    apiKey.tokenType === "role-based" && apiKey.role
      ? `${TOKEN_TYPE_LABELS[apiKey.tokenType]} (${apiKey.role.name})`
      : TOKEN_TYPE_LABELS[apiKey.tokenType];

  return (
    <Form {...form}>
      <form
        onSubmit={e => {
          void form.handleSubmit(submitChanged)(e);
        }}
        className="space-y-6"
      >
        {/* Details (editable) */}
        <SettingsSection label="Details">
          <FormField
            control={form.control}
            name="name"
            render={({ field, fieldState }) => (
              <FieldShell
                label="Name"
                description="A label to identify this key."
                error={fieldState.error?.message}
              >
                <Input
                  placeholder="e.g. Frontend App Key"
                  autoFocus
                  disabled={isPending}
                  {...field}
                />
              </FieldShell>
            )}
          />

          <FormField
            control={form.control}
            name="description"
            render={({ field, fieldState }) => (
              <FieldShell
                label="Description"
                description="Optional. What this key is used for."
                error={fieldState.error?.message}
                width="fill"
              >
                <Textarea
                  placeholder="What is this key used for?"
                  rows={3}
                  disabled={isPending}
                  {...field}
                />
              </FieldShell>
            )}
          />

          <FormField
            control={form.control}
            name="forAgent"
            render={({ field, fieldState }) => (
              <AgentKeyField
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={isPending}
                error={fieldState.error?.message}
              />
            )}
          />
        </SettingsSection>

        {/* Key Properties (read-only) */}
        <SettingsSection label="Key Properties">
          <ReadOnlyRow
            label="Key"
            description="The visible prefix of this key."
            value={
              <code className="font-mono text-xs text-muted-foreground">
                {apiKey.keyPrefix}…
              </code>
            }
          />
          <ReadOnlyRow
            label="Token Type"
            description="Set at creation and cannot be changed."
            value={tokenTypeLabel}
          />
          <ReadOnlyRow label="Expires" value={formatDate(apiKey.expiresAt)} />
          <ReadOnlyRow label="Created" value={formatDate(apiKey.createdAt)} />
        </SettingsSection>

        <p className="text-xs text-muted-foreground">
          Only the name, description and agent mark can be changed. To change
          the token type or role, revoke this key and create a new one.
        </p>

        <FormActions dirty={form.formState.isDirty}>
          <Link href={ROUTES.SETTINGS_API_KEYS}>
            <Button type="button" variant="outline" disabled={isPending}>
              Cancel
            </Button>
          </Link>
          <Button type="submit" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Saving…
              </>
            ) : (
              "Save changes"
            )}
          </Button>
        </FormActions>
      </form>
    </Form>
  );
}
