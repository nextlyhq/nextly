/**
 * How long one tool call may take, and what ends its wait: the limit, or the
 * app cancelling the call.
 *
 * The adapter can stop waiting for an operation, not stop one that runs: the
 * operation engine takes no signal. So a call that ends early leaves a started
 * operation to finish unheard, and one that has not started yet is told, by
 * the signal its work is handed, never to start.
 *
 * @module time-limit
 * @experimental
 */

/**
 * The longest one tool call may take, on every door, in milliseconds: under
 * the 60 seconds the protocol library's own client waits for an answer unless
 * told otherwise, so such a client is still there to read that time ran out,
 * and what to do about it, rather than giving up in the same second.
 */
export const TOOL_TIME_LIMIT_MS = 55_000;

/** How a call's wait ended: with its answer, at the limit, or cancelled by the app. */
export type EndOfWait<T> =
  | { readonly kind: "answered"; readonly answer: T }
  | { readonly kind: "timed-out" }
  | { readonly kind: "cancelled" };

/**
 * Waits for `work`, at most `limitMs` and only until `cancelled` aborts. The
 * signal `work` is handed aborts when the wait ends without its answer, so it
 * can keep from starting what it has not started. A failure that comes after
 * that is taken here, never left unhandled. Work already cancelled never runs.
 */
export async function withinLimit<T>(
  work: (ended: AbortSignal) => Promise<T>,
  limitMs: number,
  cancelled: AbortSignal
): Promise<EndOfWait<T>> {
  if (cancelled.aborted) return { kind: "cancelled" };
  const ended = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCancel: () => void = () => {};
  const cutShort = new Promise<EndOfWait<T>>(resolve => {
    timer = setTimeout(() => resolve({ kind: "timed-out" }), limitMs);
    onCancel = () => resolve({ kind: "cancelled" });
    cancelled.addEventListener("abort", onCancel, { once: true });
  });
  try {
    const end = await Promise.race([
      work(ended.signal).then(
        (answer): EndOfWait<T> => ({ kind: "answered", answer })
      ),
      cutShort,
    ]);
    if (end.kind !== "answered") ended.abort();
    return end;
  } finally {
    clearTimeout(timer);
    cancelled.removeEventListener("abort", onCancel);
  }
}
