/**
 * Keep a serverless invocation alive for work a request started and does not
 * wait for.
 *
 * Next.js may freeze or end a serverless invocation once its response is sent,
 * so work still running then can stop half done: a write never made, or a
 * transaction left open holding its locks until the database ends the session.
 * `after()` asks the host to keep the invocation until the work settles
 * (`waitUntil`). Shared by the background work a request leaves behind, so
 * each hands it over the same way.
 *
 * @module runtime/keep-alive-after-response
 */
import { loadNextModule, requireNextApi } from "./next-api";

/**
 * Hand `work` to Next.js's `after()`, so a serverless host keeps the
 * invocation for it once the response is sent. Without Next, or outside a
 * request (where `after()` throws), it runs on as it is: nothing here may fail
 * the caller. `work` must never reject; its caller catches its errors.
 */
export function keepAliveAfterResponse(work: Promise<void>): void {
  try {
    const next = loadNextModule("next/server");
    if (next === null) return;
    requireNextApi<(callback: () => Promise<void>) => void>(
      next,
      "next/server",
      "after"
    )(() => work);
  } catch {
    // No request to extend: the work runs on in this process.
  }
}
