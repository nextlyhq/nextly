/**
 * The schema-change catch-ups a request starts and does not wait for (the
 * stored schema version found moved, or a request-path boot), started here
 * in the background: kept alive past the response on a serverless host
 * (`keepAliveAfterResponse`), and tracked, so the work a start leaves running
 * can be waited for as a whole (`startSettled`). Light: the request path
 * imports it on every version read, and the catch-up's own module only when
 * it is first needed.
 *
 * @module domains/schema/journal/catch-up-in-flight
 */
import { keepAliveAfterResponse } from "../../../runtime/keep-alive-after-response";

// On `globalThis`: a Next.js server holds several copies of a module, and
// the copy that starts a catch-up need not be the one asked to wait for it.
const globalForCatchUps = globalThis as unknown as {
  __nextly_schemaChangeCatchUps_v1?: Set<Promise<void>>;
};

function inFlight(): Set<Promise<void>> {
  globalForCatchUps.__nextly_schemaChangeCatchUps_v1 ??= new Set();
  return globalForCatchUps.__nextly_schemaChangeCatchUps_v1;
}

/**
 * Keep `work` among the catch-ups in flight until it settles. It must never
 * reject: the caller catches its errors, as the request that started it does
 * not wait for it.
 */
export function trackSchemaChangeCatchUp(work: Promise<void>): void {
  const running = inFlight();
  running.add(work);
  void work.finally(() => running.delete(work));
}

/** Settles once every catch-up in flight now has. Never rejects. */
export async function schemaChangeCatchUpsSettled(): Promise<void> {
  await Promise.allSettled([...inFlight()]);
}

/**
 * Start the super admins' schema-change catch-up in the background, for a
 * request that must not wait for it: imported when first needed, handed to
 * `after()` inside a request so a serverless host keeps the invocation until
 * it settles, and tracked for `startSettled`. Never throws, and never fails
 * the request.
 */
export function startSchemaChangeCatchUp(
  reason: "start" | "version-moved"
): void {
  const work = import("./schema-change-notice")
    .then(notices => notices.catchUpSchemaChangeNotices(reason))
    .catch(() => {
      // It never throws; a module that failed to load leaves the site's next
      // start or version change to catch up.
    });
  trackSchemaChangeCatchUp(work);
  keepAliveAfterResponse(work);
}
