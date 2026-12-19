/**
 * A page whose own save breaks holds up itself, and no other page.
 *
 * A walk stops at an error it doesn't know, and starts again from the same
 * document: right for a site whose database is away, since the run then waits
 * for it. But an error one page's save raises each time (a hook of the site's
 * that fails on it, say) stopped every later call at that page too, so the
 * pages after it kept the removed styles for good, and no screen size could
 * be changed again. Such a page is left, as one whose save is refused is, and
 * the walk goes on; saved later, it is sent back to the run (`after-commit`).
 *
 * A database that is away still stops the walk: what a page came to is
 * recorded right after its write, and that fails too.
 *
 * @module breakpoint-removal/one-page
 */
import { documentKeyOf } from "../host-rewrite/contract";
import type { HostWriter } from "../host-rewrite/rewrite";

/** An error one page's write raised, told from any other part of the walk's. */
class PageWriteError extends Error {}

/** Told of each page left for an error, with the page and the error. */
export type PageErrorLog = (
  message: string,
  meta: Record<string, unknown>
) => void;

/**
 * `write` with its errors held to the page they are for. `within` wraps it in
 * whatever else a write needs (keeping what it takes out, before it), which
 * still sees the error, and whose own errors still stop the walk.
 */
export function heldToItsPage(
  write: HostWriter,
  log: PageErrorLog,
  within: (inner: HostWriter) => HostWriter = inner => inner
): HostWriter {
  const wrapped = within(async each => {
    try {
      return await write(each);
    } catch (cause) {
      throw new PageWriteError("a page's save failed", { cause });
    }
  });
  return async each => {
    try {
      return await wrapped(each);
    } catch (error) {
      if (!(error instanceof PageWriteError)) throw error;
      log(
        "[page-builder] a page's save failed while a screen size's styles " +
          "were being removed or put back; the page is left as it is.",
        { document: documentKeyOf(each.host), error: error.cause }
      );
      return { kind: "refused", detail: "Its save failed." };
    }
  };
}
