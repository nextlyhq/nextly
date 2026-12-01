"use client";

/**
 * The account page's Password section: changing one's own password, with the
 * current password, the new one and the new one again. An account with no
 * password signs in only through single sign-on, so it is told that, and
 * shown no form for a change it could not make.
 *
 * Drawn under the page's "Password" heading, which the page owns.
 *
 * @module pages/dashboard/account/AccountPasswordSection
 */
import {
  Alert,
  AlertDescription,
  Button,
  FieldShell,
  Input,
} from "@nextlyhq/ui";
import { useState, type ReactElement } from "react";

import { PasswordVisibilityToggle } from "@admin/components/shared/auth/PasswordVisibilityToggle";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { useT } from "@admin/lib/i18n/I18nProvider";
import { currentPasswordRule } from "@admin/lib/password-rule";

import {
  type AccountPassword,
  type PasswordField,
  useAccountPassword,
} from "./useAccountPassword";

/** One password box under its label, with its reveal button inside it. */
function PasswordInput({
  form,
  field,
  label,
  description,
  autoComplete,
}: {
  form: AccountPassword;
  field: PasswordField;
  label: string;
  description?: string;
  autoComplete: "current-password" | "new-password";
}): ReactElement {
  const [visible, setVisible] = useState(false);
  return (
    <FieldShell
      label={label}
      description={description}
      error={form.errors[field]}
    >
      {({ id, describedBy, invalid }) => (
        <div className="relative">
          <Input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            type={visible ? "text" : "password"}
            autoComplete={autoComplete}
            value={form.values[field]}
            onChange={event => form.setValue(field, event.target.value)}
            onBlur={() => form.leave(field)}
            disabled={form.changing}
            className="pr-10"
          />
          <PasswordVisibilityToggle
            visible={visible}
            onToggle={() => setVisible(!visible)}
          />
        </div>
      )}
    </FieldShell>
  );
}

/** The form, for an account that has a password. */
function ChangePasswordForm(): ReactElement {
  const t = useT();
  const form = useAccountPassword();
  return (
    <form
      id="account-password-form"
      className="space-y-6"
      noValidate
      onSubmit={event => {
        event.preventDefault();
        form.submit();
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t("nextly.account.passwordIntro")}
      </p>
      {form.formError !== null && (
        <Alert variant="destructive">
          <AlertDescription>{form.formError}</AlertDescription>
        </Alert>
      )}
      <PasswordInput
        form={form}
        field="currentPassword"
        label={t("nextly.account.currentPassword")}
        autoComplete="current-password"
      />
      <PasswordInput
        form={form}
        field="newPassword"
        label={t("nextly.account.newPassword")}
        description={t("nextly.account.newPasswordHint", {
          min: currentPasswordRule().minLength,
        })}
        autoComplete="new-password"
      />
      <PasswordInput
        form={form}
        field="confirmPassword"
        label={t("nextly.account.confirmPassword")}
        autoComplete="new-password"
      />
      <div className="flex justify-end">
        <Button type="submit" disabled={form.changing}>
          {form.changing
            ? t("nextly.account.changingPassword")
            : t("nextly.account.changePassword")}
        </Button>
      </div>
    </form>
  );
}

export function AccountPasswordSection(): ReactElement | null {
  const t = useT();
  const { user } = useDashboardUser();
  // The page draws its sections once the person is read; until then there is
  // nothing to decide by.
  if (!user) return null;
  if (!user.hasPassword) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("nextly.account.noPassword")}
      </p>
    );
  }
  return <ChangePasswordForm />;
}
