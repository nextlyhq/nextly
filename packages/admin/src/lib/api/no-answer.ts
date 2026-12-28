/**
 * What the admin says when a request got no answer, in place of the browser's
 * own words for it ("Failed to fetch").
 *
 * @module lib/api/no-answer
 */
import { apiErrorMessage } from "./parseApiError";

/**
 * What a request with no answer says beside "Not saved" or "Not published".
 * Not that nothing was stored: the request may have arrived and its answer
 * been lost, and nothing here can tell.
 */
export const SERVER_UNREACHED =
  "The server couldn't be reached. Check your connection, then try again.";

/**
 * What `fetch` rejects with in each browser when a request gets no answer
 * (refused, dropped, or the browser offline): read from each by making such
 * requests, with Chromium 156, Firefox 157 and WebKit 27.2.
 */
const NO_ANSWER: ReadonlySet<string> = new Set([
  // Chromium: Chrome, Edge.
  "Failed to fetch",
  // Firefox.
  "NetworkError when attempting to fetch resource.",
  // WebKit: Safari, and every browser on an iPhone.
  "Load failed",
]);

/**
 * What to say where a request got no answer at all, and `undefined` for any
 * other failure. Told by the browser's whole message: a mistake in code
 * throws a `TypeError` too, and may well say "fetch" in it.
 */
export function noAnswerWords(error: unknown): string | undefined {
  return error instanceof TypeError && NO_ANSWER.has(error.message)
    ? SERVER_UNREACHED
    : undefined;
}

/**
 * Why a save, publish or delete failed, in words for its notice: that the server was
 * never reached, the server's own reason, or `fallback` where there is none.
 * For every request on the way to a store, not the store's own alone: the
 * checks made before a publish meet a lost connection first.
 */
export function failureWords(error: unknown, fallback: string): string {
  return noAnswerWords(error) ?? apiErrorMessage(error, fallback);
}
