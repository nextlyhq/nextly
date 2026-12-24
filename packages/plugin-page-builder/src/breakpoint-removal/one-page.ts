/**
 * A page whose own save breaks holds up itself, and no other page.
 *
 * A walk stops at an error it doesn't know, and starts again from the same
 * document: right for a site whose database is away, since the run then waits
 * for it. But an error one page's save raises each time (a hook of the site's
 * that fails on it, say) stopped every later call at that page too, so the
 * pages after it kept the removed styles for good, and no screen size could
 * be changed again. Such a page is left, and the walk goes on; the removal job
 * comes back to it once (`second-try`), and a save of the page sends it back
 * whenever it is made (`after-commit`).
 *
 * An error the database raises for a moment (a deadlock, a lock waited for too
 * long, a file another process holds, a connection lost) says nothing about
 * the page, so its save is tried again before it is left. Core tries a save
 * again itself only where the database ended its transaction as a deadlock or
 * a serialization failure, at once, and never on SQLite.
 *
 * A database that is away still stops the walk: what a page came to is
 * recorded right after its write, and that fails too.
 *
 * @module breakpoint-removal/one-page
 */
import { isNextlyUnavailable } from "@nextlyhq/plugin-sdk";
import { isRetryableConflict } from "@nextlyhq/plugin-sdk/schema";

import { documentKeyOf } from "../host-rewrite/contract";
import type { HostWriter } from "../host-rewrite/rewrite";

/** An error one page's write raised, told from any other part of the walk's. */
class PageWriteError extends Error {}

/** Told of each page left for an error, with the page and the error. */
export type PageErrorLog = (
  message: string,
  meta: Record<string, unknown>
) => void;

/** How many times one walk makes a page's save that fails for a moment. */
const SAVE_ATTEMPTS = 3;

/** The wait before attempt `attempt + 1`: growing, with jitter. */
function retryDelay(attempt: number): number {
  return attempt * 100 + Math.floor(Math.random() * 50);
}

/** A timer of `ms`. */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Whether a save ended on something the next one may not meet, read from the
 * codes of the error and each of its causes: the save wraps what the driver
 * raised, and the wrapper carries no code of the database's.
 */
export function failedForAMoment(
  dialect: Parameters<typeof isRetryableConflict>[0],
  error: unknown
): boolean {
  if (isNextlyUnavailable(error)) return true;
  const seen = new Set<unknown>();
  for (
    let level = error;
    level instanceof Error && !seen.has(level);
    level = level.cause
  ) {
    if (isRetryableConflict(dialect, level)) return true;
    seen.add(level);
  }
  return false;
}

export interface PageHold {
  readonly dialect: Parameters<typeof isRetryableConflict>[0];
  readonly log: PageErrorLog;
  /** When the walk is to stop: no save is tried again past it. */
  readonly deadline?: Date;
  /**
   * What else a write needs around it (keeping what it takes out, before it),
   * which still sees the error, and whose own errors still stop the walk.
   */
  readonly within?: (inner: HostWriter) => HostWriter;
}

/** `write` with its errors held to the page they are for. */
export function heldToItsPage(write: HostWriter, hold: PageHold): HostWriter {
  const { dialect, log, deadline, within = inner => inner } = hold;
  // Safe to make again whatever became of the one before: each is made only
  // where the page still holds what was read, so one that did land is
  // answered `changed`, and the page is read again. Whether one landed is not
  // known: a connection lost after the commit fails as one lost before it. So
  // the answer says an earlier try may have (`mayHaveLanded`).
  const tried: HostWriter = async each => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await write(each);
        return attempt === 1 || result.kind === "written"
          ? result
          : { ...result, mayHaveLanded: true };
      } catch (cause) {
        const again =
          attempt < SAVE_ATTEMPTS &&
          (deadline === undefined || Date.now() < deadline.getTime()) &&
          failedForAMoment(dialect, cause);
        if (!again) throw new PageWriteError("a page's save failed", { cause });
        await sleep(retryDelay(attempt));
      }
    }
  };
  const wrapped = within(tried);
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
      return { kind: "failed", detail: "Its save failed." };
    }
  };
}
