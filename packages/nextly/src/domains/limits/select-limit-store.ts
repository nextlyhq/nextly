/**
 * Building the limit store `rateLimit.store` selects.
 *
 * @module domains/limits/select-limit-store
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { withCallDeadline } from "./call-deadline";
import { createDatabaseLimitStore } from "./database-limit-store";
import type { LimitStore } from "./limit-store";
import type {
  LimitStoreSelection,
  LimitStoreSweep,
} from "./limit-store-setting";
import { createMemoryLimitStore } from "./memory-limit-store";
import { limitStoreGeneration } from "./store-generation";

/** What a selected store needs from the running install. */
export interface LimitStoreDeps {
  adapter: DrizzleAdapter;
  /** The install's current secret; its generation names the database store's entries. */
  secret: string | undefined;
  /** The most live entries, when the site set it. */
  maxEntries?: number;
  /** How long a call may take, when the site set it (`rateLimit.storeTimeoutMs`). */
  timeoutMs?: number;
  /**
   * Who sweeps the database store's expired entries (`rateLimit.sweep`): its
   * own timer unless the site said the job runner or the app does.
   */
  sweep?: LimitStoreSweep;
}

/** A selected store, and what stops what it runs on its own. */
export interface SelectedLimitStore {
  /** The store, every call answered within its time. */
  store: LimitStore;
  /** Stop the store's own sweeping, once a sweep under way has finished. Calls still work afterwards. */
  readonly close: () => Promise<void>;
}

/** Build the store `selection` names. */
export function selectLimitStore(
  selection: LimitStoreSelection,
  deps: LimitStoreDeps
): SelectedLimitStore {
  // Every selection is held to the same time, the site's or the default.
  const held = (store: LimitStore) => withCallDeadline(store, deps.timeoutMs);
  if (selection === "memory") {
    return {
      store: held(createMemoryLimitStore({ maxEntries: deps.maxEntries })),
      close: () => Promise.resolve(),
    };
  }
  if (selection === "database") {
    const store = createDatabaseLimitStore({
      adapter: deps.adapter,
      generation: limitStoreGeneration(deps.secret),
      maxEntries: deps.maxEntries,
      // No timer where something else sweeps: the job runner's pass, or the
      // app through `nextly.rateLimit.sweep()`.
      sweepIntervalMs:
        deps.sweep === undefined || deps.sweep === "timer" ? undefined : false,
    });
    return { store: held(store), close: () => store.close() };
  }
  // An app's own store: its bound and its sweeping are its own.
  return {
    store: held(selection),
    close: () => Promise.resolve(),
  };
}
