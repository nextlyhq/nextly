/**
 * The account page's password form: the current password, the new one and
 * the new one again, what is wrong with each, and the change.
 *
 * The new password is held to the site's password rule as every admin form
 * that sets one holds it (`passwordSchema`), so each failing rule is named
 * before anything is sent. The server judges the change again: a wrong
 * current password is shown on that field alone, and a rule only the server
 * could check on the new one. Once the change succeeds every session the
 * account held has ended, this one included, so the person is signed out
 * with that reason and taken to sign in.
 *
 * @module pages/dashboard/account/useAccountPassword
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { endSessionView } from "@admin/hooks/queries/useAuthSession";
import {
  passwordChangeRefusal,
  useChangePassword,
} from "@admin/hooks/queries/useChangePassword";
import { useLogout } from "@admin/hooks/useLogout";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { useT } from "@admin/lib/i18n/I18nProvider";
import { passwordSchema } from "@admin/lib/password-schema";

/** The form's three fields. */
export type PasswordField =
  | "currentPassword"
  | "newPassword"
  | "confirmPassword";

export type PasswordValues = Record<PasswordField, string>;

/** What is wrong with each field, as it would be shown; absent when nothing. */
export type PasswordErrors = Partial<Record<PasswordField, string>>;

type Translate = ReturnType<typeof useT>;

const EMPTY: PasswordValues = {
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
};

/**
 * What the browser can tell is wrong with the form before it is sent: an
 * empty current password, each rule the new password breaks (in the shared
 * rule's words and order), and a second new password that is empty or
 * differs from the first.
 */
function passwordChangeErrors(
  values: PasswordValues,
  t: Translate
): PasswordErrors {
  const errors: PasswordErrors = {};
  if (values.currentPassword === "") {
    errors.currentPassword = t("nextly.account.currentPasswordRequired");
  }
  const rules = passwordSchema.safeParse(values.newPassword);
  if (!rules.success) {
    errors.newPassword = rules.error.issues.map(i => i.message).join(" ");
  }
  if (values.confirmPassword === "") {
    errors.confirmPassword = t("nextly.account.confirmPasswordRequired");
  } else if (values.confirmPassword !== values.newPassword) {
    errors.confirmPassword = t("nextly.account.passwordsDiffer");
  }
  return errors;
}

/**
 * The field a refused change belongs on, with what to say there: a wrong
 * current password on that field, a new password the server's rules refused
 * on the new one. Null for any other failure, which belongs to the form.
 */
function refusedField(
  error: unknown,
  t: Translate
): { field: PasswordField; message: string } | null {
  switch (passwordChangeRefusal(error)) {
    case "current-password":
      return {
        field: "currentPassword",
        message: t("nextly.account.currentPasswordWrong"),
      };
    case "password-rules":
      return {
        field: "newPassword",
        message: t("nextly.account.passwordRefused"),
      };
    default:
      return null;
  }
}

export interface AccountPassword {
  values: PasswordValues;
  setValue: (field: PasswordField, value: string) => void;
  /** The field was left: its complaint, if any, shows from now on. */
  leave: (field: PasswordField) => void;
  /** What to show on each field now. */
  errors: PasswordErrors;
  /** A failure that belongs to no field (signed out, too many tries, …). */
  formError: string | null;
  changing: boolean;
  /**
   * The change went through: every session has ended. Shown in place of the
   * form, so the person is told even when signing this browser out fails.
   */
  changed: boolean;
  /**
   * The field to move focus to: the first one wrong after a send the browser
   * or the server refused, so a keyboard or screen-reader user lands on the
   * field and hears its message. A new object for each refusal.
   */
  focusRequest: { field: PasswordField } | null;
  submit: () => void;
}

/** The form's fields, top to bottom. */
const FIELDS = Object.keys(EMPTY) as PasswordField[];

/**
 * What each field shows: the server's answer about it while it stands, else
 * the browser's complaint once the field has been left or the form sent.
 */
function shownErrors(
  found: PasswordErrors,
  refused: PasswordErrors,
  shown: ReadonlySet<PasswordField>
): PasswordErrors {
  const errors: PasswordErrors = {};
  for (const field of FIELDS) {
    const message =
      refused[field] ?? (shown.has(field) ? found[field] : undefined);
    if (message !== undefined) errors[field] = message;
  }
  return errors;
}

/** `errors` without `field`'s message; the same object when it had none. */
function withoutField(
  errors: PasswordErrors,
  field: PasswordField
): PasswordErrors {
  if (errors[field] === undefined) return errors;
  const { [field]: _gone, ...rest } = errors;
  return rest;
}

export function useAccountPassword(): AccountPassword {
  const t = useT();
  const passwordChanged = t("nextly.account.passwordChanged");
  const change = useChangePassword(passwordChanged);
  const logout = useLogout();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<PasswordValues>(EMPTY);
  // A field's complaint shows once the person has left it or tried to send
  // the form, not while they are still typing their first characters.
  const [shown, setShown] = useState<ReadonlySet<PasswordField>>(new Set());
  // The server's answer about one field, kept until that field changes.
  const [refused, setRefused] = useState<PasswordErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{
    field: PasswordField;
  } | null>(null);

  const found = passwordChangeErrors(values, t);
  const errors = shownErrors(found, refused, shown);

  function setValue(field: PasswordField, value: string): void {
    setValues(previous => ({ ...previous, [field]: value }));
    setRefused(previous => withoutField(previous, field));
    setFormError(null);
  }

  function leave(field: PasswordField): void {
    // Leaving an untouched field says nothing yet: the person may be moving
    // through the form, or back up to the field above.
    if (values[field] === "") return;
    setShown(previous => new Set(previous).add(field));
  }

  function submit(): void {
    if (change.isPending || changed) return;
    setShown(new Set(FIELDS));
    const firstWrong = FIELDS.find(field => found[field] !== undefined);
    if (firstWrong !== undefined) {
      setFocusRequest({ field: firstWrong });
      return;
    }
    setFormError(null);
    change.mutate(
      {
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      },
      {
        // Every session the account held has ended, this one with them:
        // signed out at once, with the reason, rather than left on a page
        // whose next request would fail. The section says so first, and
        // keeps saying it if the sign-out itself cannot reach the server,
        // so the form is never offered again for a password already changed.
        onSuccess: () => {
          setChanged(true);
          // This browser's session ended with the rest: forgotten here
          // first, so a sign-out that cannot reach the server still leaves
          // nothing acting on it.
          endSessionView(queryClient);
          void logout({ message: passwordChanged });
        },
        onError: error => {
          const onField = refusedField(error, t);
          if (onField !== null) {
            setRefused({ [onField.field]: onField.message });
            setFocusRequest({ field: onField.field });
            return;
          }
          // What failed, then the server's own reason when it gave one
          // (too many requests, a session that already ended, …).
          setFormError(
            `${t("nextly.account.passwordChangeFailed")} ${apiErrorMessage(error, "")}`.trim()
          );
        },
      }
    );
  }

  return {
    values,
    setValue,
    leave,
    errors,
    formError,
    changing: change.isPending,
    changed,
    focusRequest,
    submit,
  };
}
