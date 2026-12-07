/**
 * POST /auth/first-admin-link
 *
 * Redeems the one-time sign-in link `nextly users create --role admin` prints for a first
 * administrator it made without a password: the person sets their password and is signed in, in
 * one step, and the link is spent.
 *
 * The password is judged before the link is spent, so a password the rules refuse leaves the link
 * usable for another try. Then the link is spent, by one write only one request can win, and the
 * password is set through the same step the forced first-sign-in change uses, which takes effect
 * only while the account still has to choose one. A link that is unknown, of another purpose,
 * already used, voided or expired, and an account that has left that state, all get the one
 * invalid-credentials answer, so a guessed token learns nothing.
 *
 * @experimental
 */
import { readOrGenerateRequestId } from "../../api/request-id";
import { auditReason } from "../../domains/audit/audit-reasons";
import { NextlyError } from "../../errors/nextly-error";

import {
  csrfRefusal,
  loginFailureResponse,
  readJsonObjectBody,
  recordLoginFailure,
  stallResponse,
} from "./handler-utils";
import {
  setPasswordAndSignIn,
  type SetInitialPasswordDeps,
} from "./set-initial-password";

/** @experimental What redeeming a first administrator's link needs. */
export interface FirstAdminLinkDeps extends SetInitialPasswordDeps {
  /**
   * Spends a first administrator's link: the account it was made for, or `null` when the link
   * cannot be used. Only one caller can spend a link.
   */
  spendFirstAdminLink: (token: string) => Promise<string | null>;
  /** What the install's password rules say about `password`: each rule it breaks, none when it meets them. */
  passwordRuleBreaks: (password: string) => readonly string[];
}

/** The sign-in method a link's session records: the person signs in with the password they set. */
const STRATEGY = "password";

/** @experimental Handle `POST /auth/first-admin-link`. */
export async function handleFirstAdminLink(
  request: Request,
  deps: FirstAdminLinkDeps
): Promise<Response> {
  const startTime = Date.now();
  const requestId = readOrGenerateRequestId(request);
  try {
    const body = await readJsonObjectBody(request);

    const refusal = csrfRefusal(request, body, deps, requestId);
    if (refusal) {
      await stallResponse(startTime, deps.loginStallTimeMs);
      return refusal;
    }

    const token = typeof body.token === "string" ? body.token : "";
    const newPassword =
      typeof body.newPassword === "string" ? body.newPassword : "";
    if (!token || !newPassword) {
      throw NextlyError.validation({
        errors: [
          ...(token
            ? []
            : [{ path: "token", code: "REQUIRED", message: "Required." }]),
          ...(newPassword
            ? []
            : [
                { path: "newPassword", code: "REQUIRED", message: "Required." },
              ]),
        ],
      });
    }

    // Before the link is spent: a password the rules refuse is the person's to fix, and spending
    // the link first would leave them with no link to try again with.
    const breaks = deps.passwordRuleBreaks(newPassword);
    if (breaks.length > 0) {
      throw NextlyError.validation({
        errors: breaks.map(message => ({
          path: "newPassword",
          code: "WEAK_PASSWORD",
          message,
        })),
      });
    }

    const userId = await deps.spendFirstAdminLink(token);
    if (userId === null) {
      // Recorded as the failed exchange of a one-purpose token it is, under the trail's reason
      // for one; which credential it was is for the operator's log alone.
      throw NextlyError.invalidCredentials({
        logContext: {
          reason: auditReason("pending-token-invalid"),
          credential: "first-admin-link",
        },
      });
    }

    return await setPasswordAndSignIn(
      request,
      deps,
      { userId, strategy: STRATEGY, newPassword },
      requestId,
      startTime
    );
  } catch (err) {
    await stallResponse(startTime, deps.loginStallTimeMs);
    await recordLoginFailure(deps, request, err, requestId, STRATEGY);
    return loginFailureResponse(err, requestId);
  }
}
