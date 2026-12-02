"use client";

/**
 * The account page's Password section: changing one's own password, with the
 * current password, the new one and the new one again. An account with no
 * password set (one that signs in through single sign-on, or one created
 * without a password) is told it has none, and shown no form for a change it
 * could not make.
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
import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";

import { PasswordVisibilityToggle } from "@admin/components/shared/auth/PasswordVisibilityToggle";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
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
  inputRef,
}: {
  form: AccountPassword;
  field: PasswordField;
  label: string;
  description?: string;
  autoComplete: "current-password" | "new-password";
  inputRef: RefObject<HTMLInputElement | null>;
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
            ref={inputRef}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            type={visible ? "text" : "password"}
            autoComplete={autoComplete}
            value={form.values[field]}
            onChange={event => form.setValue(field, event.target.value)}
            onBlur={() => form.leave(field)}
            // Read-only rather than disabled while the change is sent, so
            // the focus a person is on stays there.
            readOnly={form.changing}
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
  const currentRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const refs = {
    currentPassword: currentRef,
    newPassword: newRef,
    confirmPassword: confirmRef,
  };
  // A refused send moves focus to the first field that is wrong, so its
  // message, which the field names as its description, is what is heard.
  // The refs never change; a new request is what moves focus.
  const { focusRequest } = form;
  useEffect(() => {
    if (focusRequest === null) return;
    const byField = {
      currentPassword: currentRef,
      newPassword: newRef,
      confirmPassword: confirmRef,
    };
    byField[focusRequest.field].current?.focus();
  }, [focusRequest, currentRef, newRef, confirmRef]);

  if (form.changed) {
    // Shown while the sign-out runs, and in its place if it cannot reach the
    // server: the sessions have ended either way.
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>{t("nextly.account.passwordChanged")}</p>
        <Link
          href={ROUTES.LOGIN}
          className="text-foreground underline underline-offset-2"
        >
          {t("nextly.account.goToSignIn")}
        </Link>
      </div>
    );
  }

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
        inputRef={refs.currentPassword}
      />
      <PasswordInput
        form={form}
        field="newPassword"
        label={t("nextly.account.newPassword")}
        description={t("nextly.account.newPasswordHint", {
          min: currentPasswordRule().minLength,
        })}
        autoComplete="new-password"
        inputRef={refs.newPassword}
      />
      <PasswordInput
        form={form}
        field="confirmPassword"
        label={t("nextly.account.confirmPassword")}
        autoComplete="new-password"
        inputRef={refs.confirmPassword}
      />
      <div className="flex justify-end">
        {/* Not disabled while sending, which would drop the focus on it to
            the page; a second press is ignored by the form instead. */}
        <Button type="submit" aria-disabled={form.changing}>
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
