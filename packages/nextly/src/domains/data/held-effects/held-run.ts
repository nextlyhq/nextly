/**
 * The data run a write is made for, carried through the write's own call
 * chain.
 *
 * A write the restore write makes belongs to a run, and while it runs its
 * side effects are held for the run's end: nothing it records is sent per
 * entry. The recorders that send (the webhook outbox) sit deep in code every
 * write shares, so rather than a switch threaded through each of them, the
 * restore write runs inside {@link holdingFor} and each recorder asks
 * {@link heldRunInFlow}. The run is carried by an `AsyncLocalStorage`, as a
 * system run's activity counting is (`domains/audit/system-run`): only the
 * run's own call chain is inside it, so a person's save served at the same
 * moment, in another request, is never held.
 *
 * Work a write leaves for after its commit runs outside the chain, so it
 * cannot ask; the restore write hands what it would have done then to the
 * run instead (`held-writes`).
 *
 * @module domains/data/held-effects/held-run
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** The run a write is held for. */
export interface HeldRun {
  /** The data run's id. */
  readonly runId: string;
}

// One per process, across module copies, as the event bus and the grants
// expiry's stores are: a run entered through one copy of this module must be
// found by a recorder that reached another.
const globalForHeldRun = globalThis as unknown as {
  __nextly_held_run?: AsyncLocalStorage<HeldRun>;
};

function heldRunScope(): AsyncLocalStorage<HeldRun> {
  globalForHeldRun.__nextly_held_run ??= new AsyncLocalStorage();
  return globalForHeldRun.__nextly_held_run;
}

/** Run `work` as a write held for `run`: what it records is held, not sent. */
export function holdingFor<T>(
  run: HeldRun,
  work: () => Promise<T>
): Promise<T> {
  return heldRunScope().run(run, work);
}

/** The run the calling write is held for, or undefined outside any. */
export function heldRunInFlow(): HeldRun | undefined {
  return heldRunScope().getStore();
}
