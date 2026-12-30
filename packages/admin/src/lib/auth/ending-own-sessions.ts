/**
 * A change that ends the person's own sessions, this one with them: a new
 * password for their own account, or that account deactivated.
 *
 * @module lib/auth/ending-own-sessions
 */
import { delayLoginRedirect } from "@admin/lib/api/refreshInterceptor";

import { keepSignInNotice } from "./sign-in-notice";

/**
 * Run `change`, and keep `notice` for the sign-in page as soon as it is done.
 *
 * The server ends the sessions before it answers, so another request on the
 * page can be refused first. That would open the sign-in page while nobody
 * yet knows whether the change went through, and end this page with the
 * answer still on its way: so it waits for the answer. Then it goes, and the
 * sign-in page says why, or, for a change that was refused, it goes as it
 * would have.
 */
export async function endingOwnSessions<T>(
  notice: string,
  change: () => Promise<T>
): Promise<T> {
  const release = delayLoginRedirect();
  try {
    const done = await change();
    keepSignInNotice(notice);
    return done;
  } finally {
    release();
  }
}
