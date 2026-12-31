/**
 * How often the token endpoint may be tried, beside core's own request limit
 * on each address, which every route is held to.
 *
 * Two questions, kept apart on purpose:
 *
 * - One credential, a code or a refresh token, may be presented a few times a
 *   minute. Only who holds it can present it, so this can refuse a request:
 *   it stops nobody else.
 * - Failures are counted per client at an address, and per address, and are
 *   allowed far fewer than exchanges that work, which count nothing here. An
 *   app's client ID is public, and a hosted app calls for many people from
 *   one address, so anybody can make failures in another's name. So these
 *   never refuse a request: a credential core accepts always works, one core
 *   has ended is always told so, and once there have been too many failures,
 *   a credential core doesn't know is told only to wait, not that it is
 *   wrong. An address the site can't tell is counted for nobody.
 *
 * Guessing gains nothing either way: a code or token holds 32 random bytes.
 *
 * Every attempt is counted as a failure when it arrives and given back when
 * it works, in one step each, so many at once can't slip past the count.
 *
 * A credential is only ever a key as its SHA-256, and core keys that again
 * under the site's secret before storing it.
 *
 * @module oauth/sign-in/token-limits
 */
import { createHash } from "node:crypto";

import type { LimitRule, PluginContext } from "@nextlyhq/plugin-sdk";

import { clientKeyOf } from "../registry";

const MINUTE = 60_000;

/** The rules' names. */
const RULES = {
  perCredential: "token-credential",
  failuresPerClient: "token-failures-per-client",
  failuresPerAddress: "token-failures-per-address",
} as const;

/** The rules only failures stay counted under. */
const FAILURE_RULES: readonly string[] = [
  RULES.failuresPerClient,
  RULES.failuresPerAddress,
];

/** The rules, as `contributes.limits` declares them. */
export const TOKEN_LIMIT_RULES: Record<string, LimitRule> = {
  [RULES.perCredential]: {
    type: "window",
    windows: [{ max: 5, perMs: MINUTE }],
  },
  [RULES.failuresPerClient]: {
    type: "window",
    windows: [{ max: 30, perMs: 10 * MINUTE }],
  },
  [RULES.failuresPerAddress]: {
    type: "window",
    windows: [{ max: 60, perMs: 10 * MINUTE }],
  },
};

/** An attempt the limits let through, to be told how it ended. */
export interface TokenAttempt {
  /** Whether there were too many failures before this one. */
  readonly afterTooManyFailures: boolean;
  /** Take the attempt out of the failures: it wasn't one. */
  giveBack(): Promise<void>;
}

/** What the limits say to an attempt. */
export type TokenAdmission =
  | { readonly admitted: true; readonly attempt: TokenAttempt }
  | {
      readonly admitted: false;
      /** `too-often` for this credential, or the limits can't be asked. */
      readonly reason: "too-often" | "unavailable";
      readonly retryAfterMs?: number;
    };

/** Count one attempt with `credential`, before anything is done with it. */
export async function admitTokenAttempt(
  limits: PluginContext["limits"],
  request: Request,
  presented: { readonly clientId: string; readonly credential: string }
): Promise<TokenAdmission> {
  if (limits === undefined) return { admitted: false, reason: "unavailable" };
  const address = limits.clientKey(request);
  const reserved = await limits.reserve([
    {
      rule: RULES.perCredential,
      key: createHash("sha256")
        .update(presented.credential, "utf8")
        .digest("hex"),
    },
    ...(address === null
      ? []
      : [
          {
            rule: RULES.failuresPerClient,
            key: `${clientKeyOf(presented.clientId)}:${address}`,
            enforce: false,
          },
          { rule: RULES.failuresPerAddress, key: address, enforce: false },
        ]),
  ]);
  if (reserved.status === "unavailable") {
    return { admitted: false, reason: "unavailable" };
  }
  if (reserved.status === "refused") {
    return {
      admitted: false,
      reason: "too-often",
      retryAfterMs: reserved.retryAfterMs,
    };
  }
  const { reservation } = reserved;
  return {
    admitted: true,
    attempt: {
      afterTooManyFailures: reservation.entries.some(
        entry => FAILURE_RULES.includes(entry.rule) && !entry.hadRoom
      ),
      async giveBack() {
        // One that can't be given back stays counted as a failure, which
        // refuses nothing.
        await limits.release(reservation, { rules: FAILURE_RULES });
      },
    },
  };
}
