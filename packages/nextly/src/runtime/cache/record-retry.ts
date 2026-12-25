/**
 * Retries the tag expiries the ledger refused, until it takes them.
 *
 * A write's tags reach other instances only through the ledger. When recording
 * them fails (the database refused the write, or did not answer), they are
 * kept for this process's next flush; but a quiet site may make no next write,
 * and every other instance would then keep serving the previous version. A
 * ledger write needs no request, unlike Next.js's own expiry, so one timer per
 * process tries again, backing off to at most {@link MAX_RETRY_DELAY_MS}, and
 * the start of the process's next cached read tries too: on serverless, a
 * frozen function's timer may never fire. A missing table is not retried: no
 * instance reads expiries until `nextly migrate` adds it.
 *
 * A refused stale mark (a revalidate profile's) is retried the same way, as a
 * stale mark, by the same timer and reads. One still refused
 * {@link STALE_MARK_RETRY_MS} after its first refusal is given up as a mark
 * and expired at once instead, through the expiry retries above: other
 * instances then render those entries afresh rather than never learning that
 * they are stale.
 *
 * @module runtime/cache/record-retry
 */
import { getNextlyLogger } from "../../observability/logger";
import {
  holdForNextFlush,
  takePendingExpiries,
} from "../../revalidation/expiry-handoff";

import {
  forgetLandedRefusals,
  recordExpiredTagsAgain,
  recordStaleMarksAgain,
  refusalLanded,
} from "./tag-expiry-view";
import {
  mergeStaleMark,
  staleWindowMs,
  type StaleMark,
} from "./tag-stale-marks";

/** The first wait before a retry, doubled after each failure. */
export const FIRST_RETRY_DELAY_MS = 1_000;

/** The longest wait between two retries. */
export const MAX_RETRY_DELAY_MS = 30_000;

/**
 * The longest a cached read waits for a retry it started. The retry goes on
 * past it, within the ledger's own bound; the read is served meanwhile.
 */
export const READ_RETRY_WAIT_MS = 1_000;

/**
 * How long a refused stale mark is retried as a mark, from its first refusal,
 * before it is expired at once instead: about six tries on the backoff.
 */
export const STALE_MARK_RETRY_MS = 60_000;

/**
 * A refused stale mark kept for a retry: the mark as made, on this process's
 * clock, joined to any refused before it as marks join (`mergeStaleMark`),
 * and when it was first refused. The mark keeps its window's end, so a retry
 * records only what is left of it.
 */
interface HeldStaleMark {
  mark: StaleMark;
  since: number;
}

interface RetryState {
  timer?: ReturnType<typeof setTimeout>;
  /** The wait before the next retry. */
  delayMs: number;
  /** Whether a record has failed and not yet been retried successfully. */
  pending: boolean;
  /** A retry under way, shared by every caller that asks meanwhile. */
  running?: Promise<void>;
  /** When the last retry began, on this process's clock. */
  lastAttemptAt: number;
  /** How many failed records have been kept, so a retry can tell whether more came in while it ran. */
  held: number;
  /** The tags the attempt under way took from the hold, until it ends. */
  inFlight: string[];
  /** Moved on by each withdrawal, so an attempt begun before one changes nothing after it. */
  generation: number;
  /**
   * Refused stale marks, per tag, kept until a retry records them or they
   * are expired at once. Optional: a copy of this module from before marks
   * were kept may have made this state.
   */
  staleMarks?: Map<string, HeldStaleMark>;
}

// One per process, across module copies, like the hand-off it retries into.
const globalForRetry = globalThis as unknown as {
  __nextly_record_retry?: RetryState;
};

function state(): RetryState {
  globalForRetry.__nextly_record_retry ??= {
    delayMs: FIRST_RETRY_DELAY_MS,
    pending: false,
    lastAttemptAt: 0,
    held: 0,
    inFlight: [],
    generation: 0,
  };
  return globalForRetry.__nextly_record_retry;
}

/**
 * Keeps `tags`, whose record the ledger refused, for the next flush, and
 * starts retrying them. Said once when retries begin, not on every failure.
 */
export function holdFailedRecord(tags: string[]): void {
  holdForNextFlush(tags);
  const retry = state();
  // The failure was an attempt: a read waits the backoff from it too.
  retry.lastAttemptAt = Date.now();
  retry.held += 1;
  if (!retry.pending) {
    retry.pending = true;
    getNextlyLogger().warn({
      kind: "cache-tag-record-retrying",
      message: `the cache tag expiry ledger refused ${tags.length} expiries; other instances may serve the previous version until a retry records them`,
    });
  }
  schedule(retry);
}

/**
 * Keeps `tags`, whose stale mark the stale marks refused, and starts retrying
 * them as a mark whose window, as `expireSeconds` asks for it, began at
 * `markedAt`. A tag already kept keeps its first refusal, and the two marks
 * join by the one rule marks join by: the later one sets the window's end.
 */
export function holdFailedStaleMark(
  tags: readonly string[],
  expireSeconds: number,
  markedAt = Date.now()
): void {
  const retry = state();
  retry.staleMarks ??= new Map();
  const now = Date.now();
  const windowMs = staleWindowMs(expireSeconds);
  for (const tag of tags) {
    const held = retry.staleMarks.get(tag);
    // A new object every time: a retry tells by identity whether the mark it
    // recorded is still the one kept, or a newer refusal has replaced it.
    retry.staleMarks.set(tag, {
      mark: mergeStaleMark(held?.mark, markedAt, windowMs),
      since: held?.since ?? now,
    });
  }
  retry.lastAttemptAt = now;
  retry.held += 1;
  if (!retry.pending) {
    retry.pending = true;
    getNextlyLogger().warn({
      kind: "cache-tag-record-retrying",
      message: `the cache tag stale marks refused a stale mark of ${tags.length} tags; other instances may serve their entries as fresh until a retry records it`,
    });
  }
  schedule(retry);
}

/**
 * Retries the kept stale marks, the tags whose windows end together in one
 * record, with what is left of that window. A mark refused for longer than
 * {@link STALE_MARK_RETRY_MS}, whose window has ended, or whose table or stale
 * marks are gone, is expired at once instead: answered for the expiry retry
 * that follows to record, which this logs. A tag refused again while its
 * record was under way stays kept for the next retry: that refusal is a newer
 * mark the record did not carry. Answers how many marks were recorded and the
 * tags to expire at once, or false when the ledger was withdrawn meanwhile,
 * which settles nothing.
 */
async function retryStaleMarks(
  retry: RetryState,
  generation: number
): Promise<{ recorded: number; expireAtOnce: string[] } | false> {
  const held = retry.staleMarks;
  if (held === undefined || held.size === 0) {
    return { recorded: 0, expireAtOnce: [] };
  }
  const { byWindowEnd, expireAtOnce } = sortHeldStaleMarks(held, Date.now());
  let recorded = 0;
  for (const [until, tags] of byWindowEnd) {
    const outcome = await retryHeldStaleMarks(held, until, tags);
    // Withdrawn meanwhile: nothing is settled, nothing forgotten.
    if (retry.generation !== generation) return false;
    if (outcome === "kept") continue;
    if ("expire" in outcome) expireAtOnce.push(...outcome.expire);
    else {
      forgetRecorded(held, outcome.recorded);
      recorded += outcome.recorded.size;
    }
  }
  giveUpStaleMarks(held, expireAtOnce);
  return { recorded, expireAtOnce };
}

/**
 * What one retry of kept marks came to: recorded, with the marks the record
 * carried as they were kept when it began; tags to expire at once instead; or
 * kept, refused again or not tried, for a later retry.
 */
type HeldRetry =
  | { recorded: ReadonlyMap<string, HeldStaleMark | undefined> }
  | { expire: string[] }
  | "kept";

/**
 * Records `tags`, whose windows end at `until`, again, with what is left of
 * that window. Only the tags still kept with that end: one refused again while
 * earlier records ran holds a newer mark, retried with its own end next time.
 * Only what this record carried, unchanged, is expired at once.
 */
async function retryHeldStaleMarks(
  held: ReadonlyMap<string, HeldStaleMark>,
  until: number,
  tags: string[]
): Promise<HeldRetry> {
  const current = tags.filter(
    tag => held.get(tag)?.mark.staleExpiresAt === until
  );
  if (current.length === 0) return "kept";
  // Ended while earlier records ran: an expiry now, as for one sorted so.
  if (until <= Date.now()) return { expire: current };
  const carried = new Map(current.map(tag => [tag, held.get(tag)] as const));
  const outcome = await recordStaleMarksAgain(current, until);
  if (outcome === "recorded") return { recorded: carried };
  if (outcome === "failed") return "kept";
  return { expire: current.filter(tag => held.get(tag) === carried.get(tag)) };
}

/**
 * Forgets the marks a record carried. A tag refused again while the record
 * was under way holds a newer mark the record did not carry (a new object,
 * see {@link holdFailedStaleMark}), so it stays kept for the next retry.
 */
function forgetRecorded(
  held: Map<string, HeldStaleMark>,
  carried: ReadonlyMap<string, HeldStaleMark | undefined>
): void {
  for (const [tag, mark] of carried) {
    if (held.get(tag) === mark) held.delete(tag);
  }
}

/**
 * The kept stale marks still to retry, by when each one's window ends, and
 * those to expire at once: refused for longer than
 * {@link STALE_MARK_RETRY_MS}; whose window has already ended, which as a
 * mark would make the entries it covers gone anyway; or holding an earlier
 * refused window that ended before the later mark, whose gone entries a
 * retried window cannot carry.
 */
function sortHeldStaleMarks(
  held: ReadonlyMap<string, HeldStaleMark>,
  now: number
): { byWindowEnd: Map<number, string[]>; expireAtOnce: string[] } {
  const byWindowEnd = new Map<number, string[]>();
  const expireAtOnce: string[] = [];
  for (const [tag, { mark, since }] of held) {
    const until = mark.staleExpiresAt;
    if (
      now - since >= STALE_MARK_RETRY_MS ||
      until <= now ||
      mark.goneBefore > 0
    ) {
      expireAtOnce.push(tag);
      continue;
    }
    const tags = byWindowEnd.get(until) ?? [];
    tags.push(tag);
    byWindowEnd.set(until, tags);
  }
  return { byWindowEnd, expireAtOnce };
}

/**
 * Gives up `tags` as stale marks, for the expiry retry to record at once
 * instead for every instance. Said once per call, with the tags.
 */
function giveUpStaleMarks(
  held: Map<string, HeldStaleMark>,
  tags: string[]
): void {
  if (tags.length === 0) return;
  for (const tag of tags) held.delete(tag);
  getNextlyLogger().warn({
    kind: "cache-tag-stale-mark-expired-at-once",
    message: `the stale mark of ${tags.join(", ")} could not be recorded, so these tags expire at once instead: other instances render their entries afresh`,
    tags,
  });
}

/**
 * Arms the one timer, unless it is armed already; with `replace`, in place of
 * one armed before the wait changed, so the next try waits the wait as it is.
 */
function schedule(retry: RetryState, replace = false): void {
  if (retry.timer !== undefined) {
    if (!replace) return;
    clearTimeout(retry.timer);
    retry.timer = undefined;
  }
  retry.timer = setTimeout(() => {
    retry.timer = undefined;
    void retryFailedRecords();
  }, retry.delayMs);
  // The retry must not keep a process alive that has nothing else to do.
  retry.timer.unref?.();
}

/**
 * Records the kept tags again, once per call however many callers ask at once.
 * On success the retries stop, and that is said once; on another failure the
 * tags are kept and the next try waits longer.
 */
function retryFailedRecords(): Promise<void> {
  const retry = state();
  if (!retry.pending) return Promise.resolve();
  if (retry.running) return retry.running;
  const run = attempt(retry);
  // Cleared once settled, and only if still this run: an attempt that
  // finishes without awaiting has settled before it could be assigned.
  retry.running = run;
  void run.finally(() => {
    if (retry.running === run) retry.running = undefined;
  });
  return run;
}

/** One retry of the kept tags. */
async function attempt(retry: RetryState): Promise<void> {
  retry.lastAttemptAt = Date.now();
  // This attempt is the try a waiting timer would have made: a read that
  // comes first takes its place, so the backoff counts from here, once.
  if (retry.timer !== undefined) clearTimeout(retry.timer);
  retry.timer = undefined;
  // A record refused while this one runs is not among the tags it takes.
  const heldBefore = retry.held;
  const generation = retry.generation;
  // The stale marks first: one given up as a mark joins the expiries below.
  const marks = await retryStaleMarks(retry, generation);
  if (marks === false) return;
  // Withdrawn while it ran, even with no marks to retry (the await still
  // yields): the kept tags wait for the next ledger, untouched, and the marks
  // it gave up as expiries join them there rather than being lost.
  if (retry.generation !== generation) {
    holdForNextFlush(marks.expireAtOnce);
    return;
  }
  const marked = marks.recorded;
  // A tag whose record landed after it was refused, such as a hand-off that
  // answered after it was given up on, is recorded already: recording it
  // again would only move its expiry on, and refuse what other instances
  // regenerated since. A stale mark given up as an expiry is a newer
  // invalidation than any such landed record, so it is recorded whatever an
  // earlier refusal of its tag says.
  const kept = takePendingExpiries();
  const tags = [
    ...new Set([
      ...kept.filter(tag => !refusalLanded(tag)),
      ...marks.expireAtOnce,
    ]),
  ];
  // What landed is acted on; so are the refusals of tags another flush took
  // and recorded meanwhile, which no retry would otherwise come back to.
  forgetLandedRefusals();
  if (tags.length === 0) {
    // Every kept expiry landed late: the retries end as if this one had
    // recorded them, and are said to.
    if (finish(retry, heldBefore) && kept.length + marked > 0) {
      recovered(kept.length + marked);
    }
    return;
  }
  retry.inFlight = tags;
  // The ledger alone: these tags expired here when they were written, and a
  // retry that expired them again would refuse every entry regenerated since.
  const outcome = await recordExpiredTagsAgain(tags);
  // The ledger was withdrawn meanwhile, which kept these tags again for the
  // next one: whatever came of this attempt, it settles nothing now.
  if (retry.generation !== generation) return;
  retry.inFlight = [];
  if (outcome === "recorded") {
    forgetLandedRefusals();
    if (finish(retry, heldBefore)) recovered(kept.length + marked);
    return;
  }
  holdForNextFlush(tags);
  // No ledger or no table: a retry cannot help until one is installed. Stale
  // marks still kept wait for their own retry.
  if (outcome !== "failed" && (retry.staleMarks?.size ?? 0) === 0) {
    settle(retry);
    return;
  }
  retry.delayMs = Math.min(retry.delayMs * 2, MAX_RETRY_DELAY_MS);
  schedule(retry, true);
}

/** Says once that the expiries the ledger refused are recorded now. */
function recovered(count: number): void {
  getNextlyLogger().info({
    kind: "cache-tag-record-recovered",
    message: `the cache tag expiry ledger recorded the ${count} expiries it had refused`,
  });
}

/**
 * Ends the retries after a successful attempt, unless a record was refused
 * while it ran: those tags are kept but were not taken, so the next try is
 * armed for them from the first wait; or unless stale marks are still kept,
 * whose next try backs off. Whether the retries ended.
 */
function finish(retry: RetryState, heldBefore: number): boolean {
  if (retry.held === heldBefore && (retry.staleMarks?.size ?? 0) === 0) {
    settle(retry);
    return true;
  }
  // A record refused meanwhile starts from the first wait; stale marks this
  // attempt could not record wait longer, as a failed record does.
  retry.delayMs =
    retry.held === heldBefore
      ? Math.min(retry.delayMs * 2, MAX_RETRY_DELAY_MS)
      : FIRST_RETRY_DELAY_MS;
  schedule(retry, true);
  return false;
}

/**
 * Takes up the tags a withdrawn ledger left kept, when the next one is
 * installed: the timer stopped with the withdrawal, and a quiet process may
 * make no write to drain them.
 */
export function resumeRecordRetry(): void {
  const tags = takePendingExpiries();
  if (tags.length > 0) holdFailedRecord(tags);
  // Stale marks a withdrawn ledger left kept are retried into this one.
  const retry = state();
  if ((retry.staleMarks?.size ?? 0) > 0) {
    retry.pending = true;
    schedule(retry);
  }
}

/**
 * The retry a cached read makes before it reads, where a timer may never fire
 * (a frozen serverless function): only while tags wait, and no sooner after the
 * last try than the timer would wait, so a ledger that is down is not asked on
 * every read. Awaited, so the function is not frozen in the middle of it, but
 * for {@link READ_RETRY_WAIT_MS} at most: a ledger that does not answer must
 * not hold the read. Nothing to await when nothing waits: a read then takes no
 * extra turn, and its order with other reads and writes is as it was.
 */
export function retryFailedRecordsAtRead(): Promise<void> | undefined {
  const retry = state();
  if (!retry.pending) return undefined;
  if (Date.now() - retry.lastAttemptAt < retry.delayMs) return undefined;
  const running = retryFailedRecords();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>(resolve => {
    timer = setTimeout(resolve, READ_RETRY_WAIT_MS);
    timer.unref?.();
  });
  return Promise.race([running, waited]).finally(() => clearTimeout(timer));
}

/** Stops retrying, with the next failure starting over from the first wait. */
function settle(retry: RetryState): void {
  retry.pending = false;
  retry.delayMs = FIRST_RETRY_DELAY_MS;
  if (retry.timer !== undefined) clearTimeout(retry.timer);
  retry.timer = undefined;
}

/** Stops the timer, when the ledger is withdrawn: the tags stay kept for the next one. */
export function stopRecordRetry(): void {
  const retry = state();
  // An attempt under way took its tags from the hold: they are kept again, for
  // the next ledger, and that attempt's end is left to change nothing.
  if (retry.inFlight.length > 0) holdForNextFlush(retry.inFlight);
  retry.inFlight = [];
  retry.generation += 1;
  // A later retry starts afresh rather than waiting on the withdrawn one.
  retry.running = undefined;
  settle(retry);
}
