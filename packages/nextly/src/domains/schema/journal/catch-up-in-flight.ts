/**
 * The schema-change catch-ups a request started and did not wait for (the
 * stored schema version found moved), so the work a start leaves running can
 * be waited for as a whole (`startSettled`). Dependency-free: the request
 * path imports it on every version read, and the catch-up's own module only
 * when it is first needed.
 *
 * @module domains/schema/journal/catch-up-in-flight
 */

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
