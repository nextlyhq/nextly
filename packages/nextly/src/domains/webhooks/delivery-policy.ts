/**
 * Webhook domain — delivery retry policy (pure).
 *
 * Decides what a delivery attempt's result means: whether it succeeded, should
 * be retried later, or has permanently failed, and when the next retry is due.
 * Kept pure and separate from the drain so the retry/backoff rules are trivially
 * testable and identical across every dialect.
 *
 * @module domains/webhooks/delivery-policy
 */

/**
 * The error a delivery is ended with because its endpoint is off: when a
 * person turns it off, when the site switches it off, and when a delivery
 * reaches an endpoint already off. Missed events are read by it.
 */
export const ENDPOINT_OFF_ERROR = "webhook disabled";

/** Attempts before a retrying delivery is marked permanently failed. */
export const DEFAULT_MAX_ATTEMPTS = 6;
/** First retry delay; each subsequent attempt doubles it up to the cap. */
export const DEFAULT_BASE_DELAY_MS = 30_000; // 30s
/** Upper bound on a single retry delay. */
export const DEFAULT_MAX_DELAY_MS = 3_600_000; // 1h

/** How an HTTP status maps to a delivery outcome. */
export type AttemptOutcome = "delivered" | "retry" | "failed";

/**
 * Classify an HTTP status. 2xx is delivered; 429 and 5xx are transient (retry);
 * everything else (a not-followed 3xx, or a 4xx) is a permanent failure the
 * receiver must fix, so we stop retrying.
 */
export function classifyResponse(status: number): AttemptOutcome {
  if (status >= 200 && status < 300) return "delivered";
  if (status === 429 || status >= 500) return "retry";
  return "failed";
}

export interface BackoffOptions {
  baseMs?: number;
  capMs?: number;
  /** Injectable in [0, 1); defaults to Math.random. */
  random?: () => number;
}

/**
 * Exponential backoff with full jitter, capped. `attemptCount` is the number of
 * attempts already made (1 after the first). Full jitter (a uniform draw in
 * `[0, window)`) spreads retries so many failing deliveries don't stampede the
 * receiver at the same instant.
 */
export function nextAttemptDelayMs(
  attemptCount: number,
  options: BackoffOptions = {}
): number {
  const base = options.baseMs ?? DEFAULT_BASE_DELAY_MS;
  const cap = options.capMs ?? DEFAULT_MAX_DELAY_MS;
  const random = options.random ?? Math.random;
  const exponent = Math.max(0, attemptCount - 1);
  const window = Math.min(cap, base * 2 ** exponent);
  return Math.floor(random() * window);
}

export type DeliveryDecision =
  | { status: "delivered" }
  | { status: "retrying"; delayMs: number }
  | { status: "failed"; reason: string };

export interface DecideDeliveryInput {
  outcome: AttemptOutcome;
  /** Attempts made so far, including the one just completed. */
  attemptCount: number;
  maxAttempts?: number;
  /** Human-readable reason to record when the outcome is `failed`. */
  reason?: string;
  backoff?: BackoffOptions;
}

/**
 * Turn an attempt's outcome into the next delivery state. A transient outcome
 * retries until `maxAttempts` is reached, after which it is marked failed.
 */
export function decideDelivery(input: DecideDeliveryInput): DeliveryDecision {
  const max = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (input.outcome === "delivered") return { status: "delivered" };
  if (input.outcome === "failed") {
    return { status: "failed", reason: input.reason ?? "permanent failure" };
  }
  if (input.attemptCount >= max) {
    return { status: "failed", reason: `exhausted after ${max} attempts` };
  }
  return {
    status: "retrying",
    delayMs: nextAttemptDelayMs(input.attemptCount, input.backoff),
  };
}

/**
 * Deliveries in a row that must have failed for good before an endpoint is
 * switched off. With the day below, it keeps an endpoint used once a day
 * from being switched off by one bad delivery.
 */
const SWITCH_OFF_MIN_FAILURES = 5;
/**
 * How long a failure run must have lasted, from its first failure, before
 * the endpoint is switched off. Each failure already used about an hour of
 * retries, so a short outage at the receiver never reaches it.
 */
export const SWITCH_OFF_AFTER_MS = 24 * 60 * 60 * 1000;
/** How long a failure run lasts before the endpoint is marked failing. */
export const FAILING_MARK_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * An endpoint's run of deliveries that failed for good with no success
 * between them: how many, and when the first of them failed. Time before
 * the first failure is not part of the run, however long the endpoint was
 * idle.
 */
export interface FailureRun {
  count: number;
  since: Date;
}

/** The run once one more delivery has failed for good at `at`. */
export function runAfterFailure(run: FailureRun | null, at: Date): FailureRun {
  return run === null
    ? { count: 1, since: at }
    : { count: run.count + 1, since: run.since };
}

/**
 * Whether the delivery that failed for good at `at`, making `run` what it
 * is now, switches its endpoint off: at least five in a row have failed for
 * good, and the run began a whole day before or more.
 */
export function switchesOff(run: FailureRun, at: Date): boolean {
  return (
    run.count >= SWITCH_OFF_MIN_FAILURES &&
    at.getTime() - run.since.getTime() >= SWITCH_OFF_AFTER_MS
  );
}

/**
 * An endpoint marked failing: since when, and `switchOffAt`, the earliest
 * time it can be switched off. It is switched off at the first delivery that
 * fails for good from then on, once at least five in a row have.
 */
export interface FailingMark {
  since: Date;
  switchOffAt: Date;
}

/**
 * The failing mark of an endpoint still delivering, read at `now`: once its
 * run has lasted twelve hours, with the earliest time it can be switched
 * off: the later of the run's first failure plus a day and `now`, since a run
 * already a day old is switched off by its next failure, never in the past.
 * Worked out from the run's start alone, so it shows at hour 12 whether or not a delivery has been
 * tried since; `null` before then, and for no run.
 */
export function failingMark(
  run: Pick<FailureRun, "since"> | null,
  now: Date
): FailingMark | null {
  if (run === null) return null;
  const since = run.since.getTime();
  if (now.getTime() - since < FAILING_MARK_AFTER_MS) return null;
  return {
    since: run.since,
    switchOffAt: new Date(Math.max(since + SWITCH_OFF_AFTER_MS, now.getTime())),
  };
}
