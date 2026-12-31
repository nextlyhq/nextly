/**
 * The registration state kept on `globalThis`, so every copy of the module
 * (server, route handlers, dev reloads) shares one registration.
 */

import type {
  PluginContext,
  PluginDefinition,
} from "../../plugins/plugin-context";
import type { Container, RestoredRegistrations } from "../container";

// ============================================================
// Registration State
// ============================================================

// Stored on globalThis to survive ESM module duplication in Next.js/Turbopack.
export const globalForReg = globalThis as unknown as {
  __nextly_isRegistered?: boolean;
  /**
   * Stops the selected limit store's own sweeping, once it has been built.
   * Called when the services are released, so no timer outlives them.
   */
  __nextly_closeLimitStore?: () => Promise<void>;
  /**
   * Stops the database store of the limits that count in the database whatever
   * store the site selects: emails to the owners, and what agents may change.
   */
  __nextly_closeDatabaseLimitStore?: () => Promise<void>;
  /** The registration currently running, so a concurrent caller waits on it. */
  __nextly_registrationInFlight?: Promise<void>;
  /**
   * The plugins' `onReady` pass of a development start that runs its schema
   * apply after registering (`readyAfterBootApply`), held until that apply
   * has run (`readyPluginsAfterBootApply`). With whether a failure releases
   * the adapter, which a caller who handed it in keeps, and the hold that
   * keeps waiting readers off the services until the pass has run.
   */
  __nextly_pendingPluginReady?: {
    ready: () => Promise<void>;
    disconnectAdapter: boolean;
    releaseReaders: () => void;
  };
  /** Resolved plugins + their contexts, for reverse-order destroy on shutdown (D4). */
  __nextly_pluginTeardown?: Array<{
    plugin: PluginDefinition;
    context: PluginContext;
  }>;
  /**
   * Where the started plugins' contexts look their services up. The live
   * container while they run; after `clearServices()`, the registrations it
   * moved aside, for good: a callback a failed `destroy` left running keeps
   * reaching the services its plugin was started with, never a later
   * registration's.
   */
  __nextly_pluginServiceContainer?: { container: Container };
  /**
   * The registrations `clearServices()` moved aside while plugins it left
   * running still had to be torn down, held until that teardown runs at the
   * next registration.
   */
  __nextly_clearedServices?: Container;
  /**
   * The same registrations while that teardown runs, with the entries they
   * were restored into the container as, so a `clearServices()` arriving
   * while a `destroy` awaits puts them back for the rest of it, and the
   * teardown takes out exactly what is there when it ends.
   */
  __nextly_servicesInTeardown?: {
    cleared: Container;
    restored: RestoredRegistrations;
  };
  /**
   * The registry `registerServices` actually registered into. A caller may
   * supply its own, and clearing the process-global one would leave that
   * instance's handlers in place for the next registration to append to.
   */
};
