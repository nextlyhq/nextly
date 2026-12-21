import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { LinkPage } from "../http/link-arrival";
import type { AccountsServer } from "../server/contract";
import {
  callWithFields,
  type AccountAction,
  type FieldOutcome,
} from "../server/fields";
import { accountsServer } from "../server/installed";

import { redirectTo, requestCookies, requestHeaders } from "./request";

/**
 * What an account action answers its form, for React's `useActionState`:
 * nothing yet; done, with a sentence to show; or refused, with the plugin's
 * stable code, its public message and what a page may branch on (`reason`,
 * `retryAfterSeconds`, `triesLeft`).
 *
 * @experimental
 */
export type AccountFormState =
  | { readonly status: "idle" }
  | {
      readonly status: "done";
      readonly message: string;
      /** Whether the action signed the visitor in: a verification can. */
      readonly signedIn: boolean;
    }
  | {
      readonly status: "refused";
      readonly code: string;
      readonly message: string;
      readonly data: Readonly<Record<string, unknown>>;
    };

/**
 * A form's state before its first submission.
 *
 * @experimental
 */
export const initialAccountFormState: AccountFormState = { status: "idle" };

/**
 * An account action, shaped for `useActionState(action, initialState)` and
 * so for a form that posts before JavaScript loads. A server component's
 * plain `<form action>` binds the state first:
 * `action={signOutAction.bind(null, initialAccountFormState)}`.
 *
 * @experimental
 */
export type AccountFormAction = (
  previous: AccountFormState,
  form: FormData
) => Promise<AccountFormState>;

/**
 * Where an action sends the visitor once it has succeeded: always (to the
 * form's `next`, or home), or only when the form names a `next`. Either way
 * only to a path on the site's own origin.
 */
type After = "always" | "when-asked";

/**
 * An action: the request's origin checked, the visitor read from its
 * cookies, the action's server function called with the form's fields,
 * the cookies it answers written, and then the visitor sent on. An action a
 * link page's form runs names that `page`, whose token cookie it clears
 * once the action went through.
 */
function accountAction(
  action: AccountAction,
  after: After = "when-asked",
  page?: LinkPage
): AccountFormAction {
  return async (_previous, form) => {
    const server = await accountsServer();
    const state = await settle(server, action, form, page);
    if (state.status !== "done") return state;

    const next = text(form, "next") || undefined;
    const target =
      after === "always"
        ? server.returnPath(next)
        : server.returnPath(next, "");
    // Outside any try: a redirect is thrown, and Next.js answers it with a
    // 303, which a browser without JavaScript follows.
    if (target !== "") await redirectTo(target);

    return state;
  };
}

/** The action run to its state; a refusal a visitor should see becomes one, anything else is thrown. */
async function settle(
  server: AccountsServer,
  action: AccountAction,
  form: FormData,
  page: LinkPage | undefined
): Promise<AccountFormState> {
  try {
    const sent = await requestHeaders();
    // Next.js checks a server action's origin against the host it was sent
    // to; this checks it against the site's configured origin, as the REST
    // endpoints do, before any flow runs.
    server.checkOrigin(sent);
    // On a link page the Proxy took the token out of the address into the
    // page's HTTP-only cookie, so the form sends an empty token and the
    // page and its scripts never hold it; the token is read from the
    // cookie here. A token the form does send (a site without the Proxy,
    // whose page took it from its address) is used as it is.
    const held = page === undefined ? undefined : server.linkCookie(page, sent);
    const jar = held === undefined ? undefined : await requestCookies();
    const read = (name: string): string => {
      const value = text(form, name);
      if (name !== "token" || value !== "" || held === undefined) return value;
      return jar?.get(held.name)?.value ?? "";
    };
    const outcome = await callWithFields(
      action,
      server,
      server.visitorFrom(sent),
      read
    );
    await writeCookies(server, outcome);
    // The token is spent: the cookie the Proxy kept it in goes too, so it
    // is held no longer than needed. A refusal keeps it for another try.
    if (held !== undefined && jar !== undefined) {
      const { name, value, options } = held.clear;
      jar.set(name, value, { ...options });
    }

    return {
      status: "done",
      message: outcome.message,
      signedIn: outcome.signedIn === true,
    };
  } catch (error) {
    if (!shownToVisitor(error)) throw error;

    return {
      status: "refused",
      code: error.code,
      message: error.publicMessage,
      data: error.publicData ?? {},
    };
  }
}

/** Writes the cookie changes an action answered, each with the plugin's own attributes. */
async function writeCookies(
  server: AccountsServer,
  outcome: FieldOutcome
): Promise<void> {
  const jar = await requestCookies();
  for (const change of outcome.cookies) {
    const { name, value, options } = server.cookieWrite(change);
    jar.set(name, value, { ...options });
  }
}

/**
 * A refusal the visitor caused or can wait out: the plugin's own codes
 * below 500, and "try again". A fault of the site's (a plugin that has not
 * started, say) is thrown, so it reaches the site's logs and error page
 * rather than a form.
 */
function shownToVisitor(error: unknown): error is NextlyError {
  return (
    NextlyError.is(error) &&
    (error.statusCode < 500 || error.code === "ACCOUNTS_TRY_AGAIN")
  );
}

/** A form field as text; absent, or a file, reads as the empty string. */
function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Signs up (`name`, `address`, `password`).
 *
 * @experimental
 */
export const signUpAction: AccountFormAction = accountAction("signUp");

/**
 * Verifies an address by a link's `token`, or by `address` and `code`; with
 * `password` in a browser other than the one that signed up.
 *
 * @experimental
 */
export const verifyAddressAction: AccountFormAction = accountAction(
  "verifyAddress",
  "when-asked",
  "verify"
);

/**
 * Sends the verification email again (`address`).
 *
 * @experimental
 */
export const resendVerificationAction: AccountFormAction =
  accountAction("resendVerification");

/**
 * "This wasn't me": removes an unverified account (a link's `token`).
 *
 * @experimental
 */
export const removeUnverifiedAccountAction: AccountFormAction = accountAction(
  "removeUnverifiedAccount",
  "when-asked",
  "notMe"
);

/**
 * Signs in (`address`, `password`), then sends the visitor to `next` when
 * it is a path on the site, else home.
 *
 * @experimental
 */
export const signInAction: AccountFormAction = accountAction(
  "signIn",
  "always"
);

/**
 * Signs this browser out.
 *
 * @experimental
 */
export const signOutAction: AccountFormAction = accountAction("signOut");

/**
 * Signs the account out everywhere.
 *
 * @experimental
 */
export const signOutEverywhereAction: AccountFormAction =
  accountAction("signOutEverywhere");

/**
 * Sends a reset link (`address`).
 *
 * @experimental
 */
export const requestPasswordResetAction: AccountFormAction = accountAction(
  "requestPasswordReset"
);

/**
 * Sets a new password from a reset link (`token`, `password`).
 *
 * @experimental
 */
export const resetPasswordAction: AccountFormAction = accountAction(
  "resetPassword",
  "when-asked",
  "reset"
);

/**
 * Changes the password (`currentPassword`, `newPassword`).
 *
 * @experimental
 */
export const changePasswordAction: AccountFormAction =
  accountAction("changePassword");

/**
 * Asks to change the address (`currentPassword`, `newAddress`).
 *
 * @experimental
 */
export const changeAddressAction: AccountFormAction =
  accountAction("changeAddress");

/**
 * Confirms an address change by a link's `token`, or by `code`, inside the
 * session that asked.
 *
 * @experimental
 */
export const confirmAddressChangeAction: AccountFormAction = accountAction(
  "confirmAddressChange",
  "when-asked",
  "confirmAddress"
);

/**
 * Cancels an address change (the old address's link's `token`).
 *
 * @experimental
 */
export const cancelAddressChangeAction: AccountFormAction = accountAction(
  "cancelAddressChange",
  "when-asked",
  "cancelAddressChange"
);

/**
 * Accepts an invitation (a link's `token`, `password`), signing the visitor
 * in, then sends them to `next` when it is a path on the site, else home.
 *
 * @experimental
 */
export const acceptInvitationAction: AccountFormAction = accountAction(
  "acceptInvitation",
  "always",
  "acceptInvitation"
);

/**
 * Deletes the account (`currentPassword`).
 *
 * @experimental
 */
export const deleteAccountAction: AccountFormAction =
  accountAction("deleteAccount");
