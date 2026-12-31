/**
 * How long to wait before running a failed job again, and when to stop.
 *
 * Pure: it takes the attempt count and the clock and returns a decision. The
 * runner applies it. Keeping it separate is what makes "does a job give up?"
 * answerable without a database.
 *
 * ## Why the delay is jittered rather than a plain doubling
 *
 * When one downstream dependency fails, everything queued against it fails in
 * the SAME pass. A plain exponential schedules every one of those retries for
 * the same instant, so the recovering dependency is hit by the entire backlog
 * at once — and, because they all fail together again, at every subsequent
 * step too. Webhook delivery is this runner's first consumer, so a receiver
 * going down and taking hundreds of deliveries with it is the ordinary case.
 *
 * Equal jitter — half the computed delay, plus a random amount up to the other
 * half — spreads the herd while keeping a meaningful floor. Full jitter
 * (random across the entire window) spreads better but can retry almost
 * immediately, which for a receiver that is still down means spending the
 * retry budget during the outage.
 *
 * `random` is injected rather than calling `Math.random()` directly so the
 * schedule is observable in a test. A jitter that cannot be pinned is a jitter
 * nobody can prove is applied.
 *
 * @module domains/jobs/job-backoff
 */

/**
 * The delay before the first retry, and the base the doubling starts from.
 *
 * 30 seconds, so the four retries a default job gets wait 15–30 s, 30–60 s,
 * 1–2 min and 2–4 min: it gives up after 3.75 to 7.5 minutes of waiting,
 * long enough to ride out a restart or a short outage of what it calls. A
 * one-second base spent the whole budget in 7.5 to 15 seconds, so a job hit
 * by a deploy failed for good before the deploy had finished. A job type can
 * choose its own (`defineJob({ retry: { baseMs } })`).
 */
export const BACKOFF_BASE_MS = 30_000;

/**
 * The longest a retry is ever deferred.
 *
 * Without a cap the doubling passes any date the system can act on — 2^40
 * milliseconds is longer than the universe has been running — and a job
 * scheduled past that point is indistinguishable from one that was dropped.
 */
export const BACKOFF_CAP_MS = 60 * 60 * 1_000;

export type NextAttempt =
  | { outcome: "retry"; at: Date }
  | { outcome: "failed" };

export interface NextAttemptInput {
  /** Attempts already made, INCLUDING the one that just failed. */
  attemptCount: number;
  maxAttempts: number;
  now: Date;
  /** Returns [0, 1]. Injected for determinism in tests. */
  random?: () => number;
  /** The first retry's delay; {@link BACKOFF_BASE_MS} when absent. */
  baseMs?: number;
  /** The longest delay; {@link BACKOFF_CAP_MS} when absent. */
  capMs?: number;
}

/**
 * Whether to run this job again, and when.
 *
 * `attemptCount` counts the attempt that just failed, so a job whose budget is
 * three attempts gives up when the third one fails — not after a fourth.
 */
export function nextAttempt(input: NextAttemptInput): NextAttempt {
  if (input.attemptCount >= input.maxAttempts) return { outcome: "failed" };

  const random = input.random ?? Math.random;
  const base = input.baseMs ?? BACKOFF_BASE_MS;
  const cap = input.capMs ?? BACKOFF_CAP_MS;
  const exponential = base * 2 ** (input.attemptCount - 1);
  const capped = Math.min(exponential, cap);

  // Equal jitter: half the window is guaranteed, the rest is spread.
  const half = capped / 2;
  const delay = half + random() * half;

  // Round UP so the delay can never floor to zero and make the job instantly
  // due again, which would spin the runner instead of deferring it.
  return {
    outcome: "retry",
    at: new Date(input.now.getTime() + Math.ceil(delay)),
  };
}

/**
 * When work that keeps trying after its attempts ran out (a stuck recurring
 * job) tries next: `everyMs` from now, give or take a tenth, rounded up.
 *
 * Spread for the reason the back-off is: many stuck jobs that failed in one
 * pass would otherwise all try again in the same later pass, and hit a
 * recovering dependency together. Never less than nine tenths of `everyMs`,
 * so a slow schedule stays slow.
 */
export function keepTryingAt(
  now: Date,
  everyMs: number,
  random: () => number = Math.random
): Date {
  const delay = everyMs * 0.9 + random() * everyMs * 0.2;
  return new Date(now.getTime() + Math.ceil(delay));
}
