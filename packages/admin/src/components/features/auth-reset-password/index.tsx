"use client";

import { Button } from "@nextlyhq/ui";
import type { JSX } from "react";
import { useState } from "react";
import { FormProvider } from "react-hook-form";

import { ArrowLeft, ArrowRight, Loader2 } from "@admin/components/icons";
import { AuthFormCard } from "@admin/components/shared/auth/AuthFormCard";
import {
  AuthNewPasswordFields,
  type NewPasswordFormValues,
  useNewPasswordForm,
} from "@admin/components/shared/auth/AuthNewPasswordFields";
import { AuthRefusalNotice } from "@admin/components/shared/auth/AuthRefusalNotice";
import { AuthStatusCard } from "@admin/components/shared/auth/AuthStatusCard";
import { toast } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useAuthRefusal } from "@admin/hooks/useAuthRefusal";
import { getCsrfToken } from "@admin/lib/api/csrf";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { resetPassword } from "@admin/services/authApi";

import {
  useFirstAdminLink,
  type SetPasswordCopy,
} from "./use-first-admin-link";

interface ResetPasswordProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

/** The screen's words for an ordinary reset. */
const RESET_COPY: SetPasswordCopy = {
  title: "Reset Password",
  description: "Enter your new password below",
  submit: "Reset Password",
};

export function ResetPassword({
  searchParams,
}: ResetPasswordProps): JSX.Element {
  const token =
    typeof searchParams?.token === "string" ? searchParams.token : null;
  // A first administrator's one-time link lands here too, in a mode of its own.
  const firstAdmin = useFirstAdminLink(searchParams);
  const copy = firstAdmin.copy ?? RESET_COPY;

  const [isLoading, setIsLoading] = useState(false);
  // A refused submission is shown in the form, where it stays while the
  // person acts on it; a toast is kept for every other failure.
  const authRefusal = useAuthRefusal();
  const [isSuccess, setIsSuccess] = useState(false);

  const form = useNewPasswordForm();

  async function onSubmit(values: NewPasswordFormValues) {
    if (!token) return;

    setIsLoading(true);
    authRefusal.clear();

    try {
      const csrfToken = await getCsrfToken();
      if (firstAdmin.active) {
        await firstAdmin.setPassword(token, values.newPassword, csrfToken);
        return;
      }
      await resetPassword(token, values.newPassword, csrfToken);
      setIsSuccess(true);
    } catch (error: unknown) {
      if (firstAdmin.takeRefusal(error) || authRefusal.take(error)) return;
      toast.error("Password reset failed", {
        description: apiErrorMessage(
          error,
          "Something went wrong. Please try again."
        ),
      });
    } finally {
      setIsLoading(false);
    }
  }

  // A first administrator's link with no token, or one the site refused: only a new link helps.
  if (firstAdmin.active && (!token || firstAdmin.refused)) {
    return (
      <AuthStatusCard
        title="This link can't be used"
        description="It was used already, has expired, or is incomplete. For a new one, run the command that printed it again:"
      >
        {/* The command itself, to copy: a link is printed once, by the terminal. */}
        <code className="block break-all rounded-sm bg-muted px-2 py-1.5 font-mono text-xs text-foreground">
          nextly users create --role admin --email &lt;email&gt;
        </code>
      </AuthStatusCard>
    );
  }

  // No token in URL show error state
  if (!token) {
    return (
      <AuthStatusCard
        title="Invalid Link"
        description="This password reset link is missing a token. Please request a new password reset link."
      >
        <Link
          href={ROUTES.FORGOT_PASSWORD}
          // In the text colour, underlined: a brand's primary is a fill and
          // can fall under AA as small text.
          className="inline-flex items-center text-foreground underline underline-offset-2 cursor-pointer font-medium transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Request New Link
        </Link>
      </AuthStatusCard>
    );
  }

  // Success state
  if (isSuccess) {
    return (
      <AuthStatusCard
        title="Password Reset"
        description="Your password has been reset successfully. You can now sign in with your new password."
      >
        <Link
          href={ROUTES.LOGIN}
          // In the text colour, underlined: a brand's primary is a fill and
          // can fall under AA as small text.
          className="inline-flex items-center text-foreground underline underline-offset-2 cursor-pointer font-medium transition-colors"
        >
          Go to Sign In
          <ArrowRight className="h-4 w-4 ml-2" />
        </Link>
      </AuthStatusCard>
    );
  }

  // Form state
  return (
    <AuthFormCard title={copy.title} description={copy.description}>
      <AuthRefusalNotice refusal={authRefusal.refusal} />
      <FormProvider {...form}>
        <form
          onSubmit={e => {
            void form.handleSubmit(onSubmit)(e);
          }}
          className="space-y-6"
        >
          <AuthNewPasswordFields passwordLabel={copy.passwordLabel} />

          <Button
            size="md"
            type="submit"
            disabled={isLoading}
            className="w-full h-11 rounded-md shadow-none bg-primary text-primary-foreground hover:bg-primary/90 active:scale-[0.98] transition-all duration-100 mt-2"
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin ml-2" />
            ) : (
              <>
                {copy.submit}
                <ArrowRight className="h-4 w-4 ml-2" />
              </>
            )}
          </Button>
        </form>
      </FormProvider>

      {/* Signing in is what the first administrator's form does itself. */}
      {!firstAdmin.active && (
        <div className="mt-8 text-left">
          <p className="text-muted-foreground">
            Remember your password?{" "}
            <Link
              href={ROUTES.LOGIN}
              // In the text colour, underlined: a brand's primary is a fill and
              // can fall under AA as small text.
              className="text-foreground underline underline-offset-2 cursor-pointer font-medium transition-colors"
            >
              Sign in
            </Link>
          </p>
        </div>
      )}
    </AuthFormCard>
  );
}
