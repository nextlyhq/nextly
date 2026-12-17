/**
 * How often a person may enter a phone sign-in code.
 *
 * A phone sign-in's short code is about 34 bits and lives ten minutes. Every
 * entry is counted, a wrong one or a right one, against the person signed in
 * and against the address it came from where that is known, in the site's
 * selected limit store, so a burst over several instances counts once. Ten
 * entries in fifteen minutes is room for a person who mistypes a few times
 * and approves (an approval enters the code again); a guesser at that pace
 * would need tens of thousands of years for an even chance.
 *
 * @module domains/limits/cli-sign-in-code-entry
 */
import type { RateLimiter } from "../../auth/middleware/rate-limiter";

/** The limit on entering a phone sign-in code. */
export const CLI_SIGN_IN_CODE_ENTRY_LIMIT = {
  /** Entries one signed-in person may make in a window. */
  perPerson: 10,
  /** Entries from one address, across everyone signed in from it. */
  perAddress: 30,
  windowMs: 15 * 60_000,
} as const;

/** Whether this entry may be checked, and when to try again if not. */
export interface CodeEntryAdmission {
  allowed: boolean;
  /** Whole seconds until the window has room again; zero when allowed. */
  retryAfterSeconds: number;
}

/**
 * Count one code entry by this person, from this address, and say whether it
 * may be checked. The person's own budget is asked first, so one person
 * cannot spend the address's budget for everyone behind it.
 */
export async function admitCliSignInCodeEntry(
  limiter: RateLimiter,
  who: { userId: string; clientIp: string | null },
  now: number = Date.now()
): Promise<CodeEntryAdmission> {
  const { perPerson, perAddress, windowMs } = CLI_SIGN_IN_CODE_ENTRY_LIMIT;
  const checks: Array<[string, number]> = [
    [`cli-sign-in-code:person:${who.userId}`, perPerson],
  ];
  if (who.clientIp !== null) {
    checks.push([`cli-sign-in-code:address:${who.clientIp}`, perAddress]);
  }
  for (const [key, limit] of checks) {
    const result = await limiter.check(key, limit, windowMs);
    if (!result.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((result.resetAt.getTime() - now) / 1000)
        ),
      };
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
