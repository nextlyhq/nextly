/**
 * The site frame's log lines, each said at most once a minute: the frame
 * itself and the lists in the header and footer it draws report through
 * here, so a page drawn on every visit while something is away logs a line
 * a minute, not a line a visit.
 *
 * @module next-frame-warnings
 */

/** How often each line may be said: once a minute, not once a process. */
const WARN_EVERY_MS = 60_000;

/** When each line was last said. */
const said = new Map<string, number>();

/**
 * Say `line`, at most once every {@link WARN_EVERY_MS} for `key`. Timed by
 * the monotonic clock: a prerender under Cache Components refuses a read of
 * the current time (`Date.now()`), and a log line must never fail the render
 * it reports on.
 */
export function warnAtMostEvery(key: string, line: string): void {
  const now = performance.now();
  const last = said.get(key);
  if (last !== undefined && now - last < WARN_EVERY_MS) return;
  said.set(key, now);
  console.warn(line);
}

/** Forget what was said, so each test starts afresh. @internal */
export function resetFrameWarnings(): void {
  said.clear();
}
