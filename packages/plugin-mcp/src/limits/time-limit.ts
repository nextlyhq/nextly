/**
 * How long one tool call may take, and what ends its wait: the limit, or the
 * app cancelling the call.
 *
 * The adapter can stop waiting for an operation, not stop one that runs: the
 * operation engine takes no signal, and neither does a service. So a call that
 * ends early leaves a started operation to finish unheard, and one that has not started yet is told, by
 * the signal its work is handed, never to start.
 *
 * Apart from the engine, since the tools the endpoint registers itself are held
 * to it too, for an AI app.
 *
 * @module limits/time-limit
 * @experimental
 */

/**
 * The longest one tool call may take, on every door, in milliseconds: under
 * the 60 seconds the protocol library's own client waits for an answer unless
 * told otherwise, so such a client is still there to read that time ran out,
 * and what to do about it, rather than giving up in the same second.
 */
export const TOOL_TIME_LIMIT_MS = 55_000;

/** What a call that ran longer than `limitMs` is told. */
export function tookTooLongText(limitMs: number): string {
  const seconds = limitMs / 1000;
  return `The call took longer than ${seconds} second${seconds === 1 ? "" : "s"}, the most one may take, so it was ended without its answer.`;
}

/** What it is told besides, where it may have changed something. */
export const MAY_STILL_FINISH =
  "The action may still finish, so don't call it again to be sure: check what changed with a read tool first.";

/** What one is told that waited as long for the calls before it, and was not begun. */
export const NEVER_BEGUN =
  "It was still waiting for the calls before it in the same request, so nothing was done.";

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
