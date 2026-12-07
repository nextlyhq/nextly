import { useState } from "react";

import { ROUTES } from "@admin/constants/routes";
import { isApiError } from "@admin/lib/api/parseApiError";
import { publicApi } from "@admin/lib/api/publicApi";

/**
 * The `for` value of a first administrator's one-time sign-in link, which `nextly users create
 * --role admin` prints when it makes the account without a password.
 */
const FIRST_ADMIN_MODE = "first-admin";

/** The set-password screen's words, by mode. */
export interface SetPasswordCopy {
  title: string;
  description: string;
  passwordLabel?: string;
  submit: string;
}

const FIRST_ADMIN_COPY: SetPasswordCopy = {
  title: "Set your password",
  description:
    "Choose the password for the site's first administrator. Setting it signs you in.",
  // The account has never had a password, so it is not a "new" one.
  passwordLabel: "Password",
  submit: "Set Password & Sign In",
};

/** What the set-password screen does differently for a first administrator's link. */
export interface FirstAdminLink {
  /** Whether the screen was opened from a first administrator's link. */
  active: boolean;
  /** Whether the site refused the link itself: used, expired or unknown. */
  refused: boolean;
  /** The screen's words in this mode; undefined outside it. */
  copy: SetPasswordCopy | undefined;
  /**
   * Sets the account's first password from the link, then enters the admin with the session
   * the answer set. Throws as the request does.
   */
  setPassword(
    token: string,
    newPassword: string,
    csrfToken: string
  ): Promise<void>;
  /**
   * Takes a failed submit that ended the link, and answers whether it did: every refusal of the
   * link itself is the one 401, and no password typed after it can succeed.
   */
  takeRefusal(error: unknown): boolean;
}

/**
 * The first-administrator mode of the set-password screen, read from its query.
 *
 * @experimental
 */
export function useFirstAdminLink(
  searchParams: Record<string, string | string[] | undefined> | undefined
): FirstAdminLink {
  const active = searchParams?.for === FIRST_ADMIN_MODE;
  const [refused, setRefused] = useState(false);
  return {
    active,
    refused,
    copy: active ? FIRST_ADMIN_COPY : undefined,
    async setPassword(token, newPassword, csrfToken) {
      await publicApi.post("/auth/first-admin-link", {
        token,
        newPassword,
        csrfToken,
      });
      // A full load, as after any sign-in, so the admin starts with the session the answer set.
      window.location.href = ROUTES.DASHBOARD;
    },
    takeRefusal(error) {
      const ended = active && isApiError(error) && error.status === 401;
      if (ended) setRefused(true);
      return ended;
    },
  };
}
