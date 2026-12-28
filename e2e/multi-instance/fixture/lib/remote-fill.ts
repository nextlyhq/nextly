/**
 * The fill behind the fixture's `"use cache: remote"` read: a new token each
 * time it runs, and one line in the log, so a check tells a read served from
 * the cache (the same token, no new line) from one rendered afresh. The
 * driver's check reads {@link REMOTE_FILL_KIND} from here, without loading
 * the app.
 */
import { randomUUID } from "node:crypto";

/** The kind of the line each fill logs. */
export const REMOTE_FILL_KIND = "fixture-remote-fill";

/**
 * A new token, with the line that says a fill ran. A promise, as a read of
 * another system is, so the reads that return it stay `async` functions, as
 * `"use cache"` requires.
 */
export function fillRemoteRead(): Promise<string> {
  console.log(JSON.stringify({ kind: REMOTE_FILL_KIND, at: Date.now() }));
  return Promise.resolve(randomUUID());
}
