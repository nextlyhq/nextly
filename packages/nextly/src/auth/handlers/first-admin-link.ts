/**
 * POST /auth/first-admin-link
 *
 * Redeems the one-time link `nextly users create --role admin` prints for a first administrator it
 * made without a password: the person sets their password, and the link is spent. It issues no
 * session. Signing in goes through login, so every sign-in hook and challenge the site runs (a
 * `beforeLogin` rule, a second factor) applies to the first administrator as to anyone.
 *
 * The password is judged before the link is spent, so a password the rules refuse leaves the link
 * usable for another try. Then the link is spent, by one write only one request can win, and the
 * password is set only for an administrator still without one, through the same write the forced
 * first-sign-in change uses, which takes effect only while the account must still choose one. A
 * link that is unknown, of another purpose, used, voided or expired, and one for any other
 * account, all get the one invalid-credentials answer, so a guessed token learns nothing.
 *
 * @experimental
 */
import { readOrGenerateRequestId } from "../../api/request-id";
import { respondAction } from "../../api/response-shapes";
import type { AuditLogWriter } from "../../domains/audit/audit-log-writer";
import { auditReason } from "../../domains/audit/audit-reasons";
import { NextlyError } from "../../errors/nextly-error";
import { getTrustedClientIp } from "../../utils/get-trusted-client-ip";

import {
  csrfRefusal,
  loginFailureResponse,
  readJsonObjectBody,
  recordLoginFailure,
  stallResponse,
} from "./handler-utils";

/** @experimental What redeeming a first administrator's link needs. */
export interface FirstAdminLinkDeps {
  allowedOrigins: string[];
  loginStallTimeMs: number;
  trustProxy: boolean;
  trustedProxyIps: string[];
  auditLog: AuditLogWriter;
  /**
   * Spends a first administrator's link: the account it was made for, or `null` when the link
   * cannot be used. Only one caller can spend a link.
   */
  spendFirstAdminLink: (token: string) => Promise<string | null>;
  /**
   * Whether `userId` is an administrator made without a password and still to choose one: the
   * only account a link sets a password for.
   */
  firstAdminAwaitingPassword: (userId: string) => Promise<boolean>;
  /** What the install's password rules say about `password`: each rule it breaks, none when it meets them. */
  passwordRuleBreaks: (password: string) => readonly string[];
  /**
   * Sets the account's first chosen password, only while it must still choose one. Throws
   * NextlyError(INVALID_INPUT) when it no longer must.
   */
  setInitialPassword: (userId: string, newPassword: string) => Promise<unknown>;
}

/** The sign-in method a failed redemption is recorded under: the password being set. */
const STRATEGY = "password";

/** Every refusal of the link itself, alike: a guessed or stale token learns nothing. */
function linkRefused(
  reason: "pending-token-invalid" | "not-in-must-change-state"
) {
  // Recorded under the trail's reason for a failed one-purpose token exchange; which credential
  // it was is for the operator's log alone.
  return NextlyError.invalidCredentials({
    logContext: { reason: auditReason(reason), credential: "first-admin-link" },
  });
}

/** The link and the chosen password from the body, or the validation error naming what is missing. */
function readRedemption(body: Record<string, unknown>): {
  token: string;
  newPassword: string;
} {
  const token = typeof body.token === "string" ? body.token : "";
  const newPassword =
    typeof body.newPassword === "string" ? body.newPassword : "";
  const missing = [
    ...(token ? [] : ["token"]),
    ...(newPassword ? [] : ["newPassword"]),
  ];
  if (missing.length > 0) {
    throw NextlyError.validation({
      errors: missing.map(path => ({
        path,
        code: "REQUIRED",
        message: "Required.",
      })),
    });
  }
  return { token, newPassword };
}

/**
 * Throws the validation error naming each password rule `newPassword` breaks. Asked before the link
 * is spent: a password the rules refuse is the person's to fix, and spending the link first would
 * leave them with no link to try again with.
 */
function refuseWeakPassword(
  deps: Pick<FirstAdminLinkDeps, "passwordRuleBreaks">,
  newPassword: string
): void {
  const breaks = deps.passwordRuleBreaks(newPassword);
  if (breaks.length === 0) return;
  throw NextlyError.validation({
    errors: breaks.map(message => ({
      path: "newPassword",
      code: "WEAK_PASSWORD",
      message,
    })),
  });
}

/**
 * The account the link was made for, once it is spent and found to be an administrator still
 * without a password; refused as a bad link otherwise. A link minted for anyone else, by whatever
 * holds core's secrets, sets nothing.
 */
async function spentForFirstAdmin(
  deps: Pick<
    FirstAdminLinkDeps,
    "spendFirstAdminLink" | "firstAdminAwaitingPassword"
  >,
  token: string
): Promise<string> {
  const userId = await deps.spendFirstAdminLink(token);
  if (userId === null) throw linkRefused("pending-token-invalid");
  if (!(await deps.firstAdminAwaitingPassword(userId))) {
    throw linkRefused("not-in-must-change-state");
  }
  return userId;
}

/**
 * Sets the first password. An account that has left the must-choose state since the check (another
 * request with this link, or a deactivation) is refused as a stale link is.
 */
async function setFirstPassword(
  deps: Pick<FirstAdminLinkDeps, "setInitialPassword">,
  userId: string,
  newPassword: string
): Promise<void> {
  try {
    await deps.setInitialPassword(userId, newPassword);
  } catch (err) {
    if (NextlyError.is(err) && err.code === "INVALID_INPUT") {
      throw linkRefused("not-in-must-change-state");
    }
    throw err;
  }
}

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
    const { token, newPassword } = readRedemption(body);
    refuseWeakPassword(deps, newPassword);
    const userId = await spentForFirstAdmin(deps, token);
    await setFirstPassword(deps, userId, newPassword);

    await deps.auditLog.write({
      kind: "password-changed",
      actorUserId: userId,
      targetUserId: userId,
      ipAddress: getTrustedClientIp(request, {
        trustProxy: deps.trustProxy,
        trustedProxyIps: deps.trustedProxyIps,
      }),
      userAgent: request.headers.get("user-agent"),
    });

    await stallResponse(startTime, deps.loginStallTimeMs);
    return respondAction(
      "Password set. Sign in with it.",
      {},
      { status: 200, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    await stallResponse(startTime, deps.loginStallTimeMs);
    await recordLoginFailure(deps, request, err, requestId, STRATEGY);
    return loginFailureResponse(err, requestId);
  }
}
