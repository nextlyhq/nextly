/**
 * Change the signed-in person's own password, through the server's
 * `PATCH /auth/change-password`.
 *
 * The server checks the current password, holds the new one to the site's
 * password rules, and on success ends every session the account holds and
 * clears this browser's cookies. The request carries the CSRF token the
 * server compares with its cookie, as every write the session cookie
 * authenticates does.
 *
 * @module hooks/queries/useChangePassword
 */
import { useMutation, type UseMutationResult } from "@tanstack/react-query";

import { csrfTokenForWrite } from "@admin/lib/api/csrf";
import { isApiError } from "@admin/lib/api/parseApiError";
import { protectedApi } from "@admin/lib/api/protectedApi";
import { endingOwnSessions } from "@admin/lib/auth/ending-own-sessions";

/** What the form sends: the current password and the new one. */
export interface PasswordChange {
  currentPassword: string;
  newPassword: string;
}

/** The code the server answers every refused change with. */
const REFUSED = "PASSWORD_CHANGE_FAILED";

/**
 * The server's two refusals, told apart by their public messages, since both
 * carry {@link REFUSED}. The server checks the current password before the
 * new one, so a refusal of the new password also says the current one was
 * right. Its route test pins both messages on the wire. The first is also
 * what an account deactivated while signed in is answered, with nothing that
 * tells it apart; such a person is signed out at their next request.
 */
const WRONG_CURRENT_PASSWORD = "Invalid email or password.";
const NEW_PASSWORD_REFUSED = "Validation failed.";

/**
 * Why a change was refused: the current password was wrong, the new one broke
 * a rule the browser could not check (a site's own hasher rule, or the common
 * list before it loaded), or anything else (signed out, too many requests,
 * the server failing), which the form shows as a message of its own.
 */
export type PasswordChangeRefusal =
  | "current-password"
  | "password-rules"
  | "other";

/** Which field a failed change belongs to; see {@link PasswordChangeRefusal}. */
export function passwordChangeRefusal(error: unknown): PasswordChangeRefusal {
  if (!isApiError(error) || error.code !== REFUSED) return "other";
  if (error.message === WRONG_CURRENT_PASSWORD) return "current-password";
  if (error.message === NEW_PASSWORD_REFUSED) return "password-rules";
  return "other";
}

/**
 * Send a change; the caller signs the person out once it succeeds. `notice` is
 * what the sign-in page says then, whichever way it is reached.
 */
async function changeOwnPassword(change: PasswordChange): Promise<void> {
  const token = await csrfTokenForWrite();
  // Left off when no token could be had: an empty header reads as a token
  // that was sent, and the server's refusal names a missing one.
  await protectedApi.patch(
    "/auth/change-password",
    change,
    token === "" ? {} : { headers: { "x-csrf-token": token } }
  );
}

export function useChangePassword(
  notice: string
): UseMutationResult<void, Error, PasswordChange> {
  return useMutation({
    mutationFn: change =>
      endingOwnSessions(notice, () => changeOwnPassword(change)),
  });
}
