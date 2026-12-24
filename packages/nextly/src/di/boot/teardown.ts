/**
 * Taking a registration down: destroying plugins, stopping the limit store,
 * resetting the process-global state it published and releasing or
 * clearing the services.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { resetPasswordPolicy } from "../../auth/password/policy";
import { publishCollectionDbOptions } from "../../domains/collections/services/collection-id";
import { publishDeclaredEntities } from "../../domains/dynamic-collections/services/removed-from-code-writes";
import { stopGrantsExpiryRetry } from "../../domains/flush-content-change";
import { stopDeleteWindowTimers } from "../../domains/media/delete-window-timers";
import { clearParticipants } from "../../domains/public-addresses/participants";
import { clearSiteRoot } from "../../domains/public-addresses/site-root";
import { publishRetentionPolicies } from "../../domains/retention/published-policies";
import { resetWebhookActivation } from "../../domains/webhooks/recording-activation";
import { resetWebhookRecordingPolicy } from "../../domains/webhooks/recording-policy";
import { publishWorkflows } from "../../domains/workflows/registry";
import {
  getActiveHookRegistry,
  setActiveHookRegistry,
} from "../../hooks/hook-registry";
import { stopCompanionReadinessWarmUp } from "../../init/warm-companion-readiness";
import { forgetAITaskRegistry } from "../../plugins/ai-tasks/registry";
import { forgetCapabilityProviders } from "../../plugins/capabilities";
import { setInitializedPlugins } from "../../plugins/initialized-plugins";
import type { PluginContext } from "../../plugins/plugin-context";
import { clearPluginDependencies } from "../../plugins/plugin-dependencies";
import { clearProxyHandlers } from "../../plugins/proxy/proxy-registry";
import { clearPluginSubscriptions } from "../../plugins/subscription-tracker";
import { withdrawTagExpiryLedger } from "../../runtime/cache/ledger-wiring";
import { publishFillWaitMs } from "../../runtime/cache/use-cache-handler";
import { consoleLogger } from "../../services/shared";
import { container } from "../container";
import { forgetRegisteredLocalization } from "../registered-localization";

import { globalForReg } from "./registry-state";

/**
 * Shutdown all services and cleanup resources. Should be called when
 * shutting down the application to ensure proper cleanup of database
 * connections and other resources.
 */
/**
 * Clear the registry `registerServices` wrote to, falling back to the global
 * one when nothing has registered yet.
 *
 * A caller can supply its own `hookRegistry`, and that is the instance the
 * built-in, configured and plugin handlers went into; resetting only the
 * process-global singleton would leave it holding a full set for the next
 * registration to append to.
 */
function clearActiveHookRegistry(): void {
  getActiveHookRegistry().clear();
  // Participants were added by the plugins torn down with these hooks.
  clearParticipants();
  clearSiteRoot();
  setActiveHookRegistry(undefined);
  // Nothing is initialized in a process whose services have been cleared, and a
  // stale list would let the next reload treat a plugin as started.
  setInitializedPlugins([]);
  // Nor is any provider known: one left recorded would be asked for pages by
  // the next instance, through services it no longer has, and an empty record
  // would tell a route there is none before the next boot says.
  forgetCapabilityProviders();
  // Nor any AI task: the AI contract would go on listing and running the torn
  // down instance's tasks until the next start records its own.
  forgetAITaskRegistry();
  clearPluginDependencies();
}

/**
 * The booted context of one initialized plugin, or undefined if it has none.
 *
 * `initializePlugins` already builds every plugin's context and keeps it for
 * reverse-order destroy; this hands the same object out by name, for
 * `nextly plugins install|uninstall`, which runs a plugin's `onInstall` /
 * `onUninstall` against a real context.
 *
 * Not a second boot path: the caller must have registered services already,
 * and this reads what that registration produced.
 */
export function getInitializedPluginContext(
  name: string
): PluginContext | undefined {
  return globalForReg.__nextly_pluginTeardown?.find(
    entry => entry.plugin.name === name
  )?.context;
}

/**
 * Run the registered plugins' `destroy()`, in REVERSE init order (mirror of
 * setup→init), without touching the connection.
 *
 * The one implementation of plugin teardown: `shutdownServices` runs it before
 * it disconnects, and `nextly plugins install|uninstall` runs it on its own —
 * that command is still using the adapter and, on MySQL, holding a
 * connection-bound migrate lock, so the disconnect is exactly what it cannot
 * have. Without it, whatever `init()` started —
 * a timer, a watcher, a subscription — kept running in a one-shot process that
 * had finished its work, and could keep that process alive.
 *
 * Each destroy is isolated, so one failing teardown can't block the others or
 * whatever the caller does next.
 *
 * Reads the recorded list rather than the registered flag, so it also covers a
 * registration that initialized plugins and then failed before completing —
 * the flag is never set for that one, and its plugins are still running. The
 * list is cleared first, so a second call, or a `destroy()` that re-enters,
 * runs nothing twice.
 */
export async function destroyRegisteredPlugins(): Promise<void> {
  const teardown = globalForReg.__nextly_pluginTeardown ?? [];
  globalForReg.__nextly_pluginTeardown = undefined;
  // Released after the loop, so no later `clearServices()` re-points the
  // contexts of plugins already torn down: whatever they left running keeps
  // the services it was started with.
  const services = globalForReg.__nextly_pluginServiceContainer;
  for (let i = teardown.length - 1; i >= 0; i--) {
    const { plugin, context } = teardown[i];
    if (!plugin.destroy) continue;
    try {
      await plugin.destroy(context);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      consoleLogger.error(`Plugin "${plugin.name}" destroy failed: ${message}`);
    }
  }
  if (globalForReg.__nextly_pluginServiceContainer === services) {
    globalForReg.__nextly_pluginServiceContainer = undefined;
  }
}

/**
 * Stop what the selected limit store runs on its own, such as the database
 * store's sweep, so no timer outlives the services. The store keeps
 * answering calls a teardown still makes.
 */
function stopLimitStore(): Promise<void> {
  const close = globalForReg.__nextly_closeLimitStore;
  globalForReg.__nextly_closeLimitStore = undefined;
  // And the database store the owner-email limits keep apart from it.
  const closeOwnerEmails = globalForReg.__nextly_closeOwnerEmailLimitStore;
  globalForReg.__nextly_closeOwnerEmailLimitStore = undefined;
  return Promise.all([close?.(), closeOwnerEmails?.()]).then(() => undefined);
}

export async function shutdownServices(): Promise<void> {
  if (!globalForReg.__nextly_isRegistered) {
    return;
  }
  await releaseServices({ disconnectAdapter: true });
}

/**
 * Reset the process-global state a registration published, which outlives
 * the container: the recording policy and activation, retention policies,
 * workflows, collection db options, the tag-expiry ledger, the declared
 * entities, the password policy and the hook registry. One list, called by
 * both `releaseServices` and `clearServices`, so the two cannot drift apart
 * and leave a later registration inheriting state one of them forgot.
 */
function resetRegistrationGlobals(): void {
  // The recording policy is a process-global registry, so it must be cleared
  // with the container — otherwise a later instance where a slug is only
  // DB/Builder-backed inherits a prior instance's stale opt-out and silently
  // stops recording.
  resetWebhookRecordingPolicy();
  // The recording activation (audit flag + endpoint-presence provider) is
  // process-global too, and its provider closes over this container's
  // registry; clear it so a later instance never resolves a dead one.
  resetWebhookActivation();
  publishRetentionPolicies(undefined);
  publishWorkflows(new Map());
  // Collection db options are process-global too; a later registration must
  // start from its own config's, not inherit this one's `allowIdOnCreate`.
  publishCollectionDbOptions([]);
  // The ledger belongs to the adapter just released: a later registration
  // publishes its own, and none is used meanwhile.
  withdrawTagExpiryLedger();
  // The declared entities are process-global too: unpublished, nothing is
  // judged removed from code until the next registration publishes its own.
  publishDeclaredEntities(undefined);
  // The password policy's configured minimum is process-global too; the next
  // registration sets its own, and until then the default stands rather than
  // this instance's.
  resetPasswordPolicy();
  // So is the bound on a `use cache` read's wait for a fill: the default
  // stands until the next registration publishes its own.
  publishFillWaitMs(undefined);
  // Hooks live in a registry that outlives the container. Registration runs
  // from config on every init, so leaving it populated means a second
  // instance in the same process appends a fresh copy of every handler and
  // runs the dead instance's alongside the new one.
  clearActiveHookRegistry();
  // A held `onReady` pass belongs to the services released with it: run later,
  // it would start plugins on a registration that is gone. Its readers are
  // let go: they find the services unregistered.
  globalForReg.__nextly_pendingPluginReady?.releaseReaders();
  globalForReg.__nextly_pendingPluginReady = undefined;
}

/**
 * Release everything a registration acquired: plugin teardown, the adapter's
 * connection when `disconnectAdapter`, the container and the process-global
 * state registration published. Shared by `shutdownServices` and by a
 * registration that fails part way, so the two cannot release different sets.
 */
export async function releaseServices(opts: {
  disconnectAdapter: boolean;
}): Promise<void> {
  // This registration's retries of grants expiries flush through the services
  // released below, so they stop first; what they owe stays queued for the
  // next registration's jobs runs.
  stopGrantsExpiryRetry();
  // A media delete's timer finishes through them too: it stops with them, and
  // the job queued with the delete's marks finishes what it would have.
  stopDeleteWindowTimers();
  // Before the adapter disconnects, so a readiness read under way finishes
  // with it rather than failing on the closed pool, and one not yet begun
  // never begins.
  await stopCompanionReadinessWarmUp();
  // Before the adapter disconnects, so destroy can still use db.
  await destroyRegisteredPlugins();
  // Before the adapter disconnects, so a sweep under way finishes with it.
  await stopLimitStore();

  try {
    if (opts.disconnectAdapter && container.has("adapter")) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      await adapter.disconnect();
    }
  } catch (error) {
    consoleLogger.error("Error during service shutdown", { error: error });
  } finally {
    container.clear();
    // The proxy handlers close over the released plugins' contexts, so they
    // go with them; the Proxy stands aside until a start registers new ones.
    clearProxyHandlers();
    // So do the plugins' subscriptions, at shutdown and in a failed start's
    // rollback alike: the bus outlives the registration, and a handler left
    // on it would run with the context of a plugin that is destroyed.
    clearPluginSubscriptions();
    resetRegistrationGlobals();
    // The block these services were built from describes them alone.
    forgetRegisteredLocalization();
    globalForReg.__nextly_isRegistered = false;
  }
}

/**
 * Clear all registered services. Primarily for testing or re-initialization
 * with different configuration. For production shutdown, prefer
 * `shutdownServices()` so resources are properly released.
 *
 * Synchronous, so it cannot await a plugin's `destroy`: the plugins this
 * registration started keep running until the next `registerServices`, which
 * tears them down in reverse before it initialises any plugin.
 */
export function clearServices(): void {
  // Stopped first, for the reason `releaseServices` gives.
  stopGrantsExpiryRetry();
  stopDeleteWindowTimers();
  // Synchronous here, so not waited for: a readiness warm-up not yet begun
  // never begins, and one reading finishes on its own and logs nothing. A
  // caller about to close the connection awaits `stopCompanionReadinessWarmUp`
  // first, as the commands' teardowns do.
  void stopCompanionReadinessWarmUp();
  // Plugins still running are torn down at the next registration, and their
  // `destroy` may still need the services they were started with: those move
  // aside for them rather than vanish, their contexts re-pointed at them for
  // good and `runRegistrationAttempt` putting them back in the container for
  // the teardown. Moved once: a second clear before that registration finds
  // the live container already empty, and moving that aside would lose the
  // first. Either way the container is empty now, but for a teardown already
  // running: what it restored goes back in, since a `destroy` still awaiting
  // reads the container after this returns.
  if (
    (globalForReg.__nextly_pluginTeardown ?? []).length > 0 &&
    globalForReg.__nextly_clearedServices === undefined
  ) {
    const cleared = container.detach();
    globalForReg.__nextly_clearedServices = cleared;
    const services = globalForReg.__nextly_pluginServiceContainer;
    if (services) services.container = cleared;
  } else {
    container.clear();
    const inTeardown = globalForReg.__nextly_servicesInTeardown;
    if (inTeardown !== undefined) {
      inTeardown.restored = container.restore(inTeardown.cleared);
    }
  }
  // Synchronous here: the sweep stops, and one under way finishes on its own.
  void stopLimitStore();
  resetRegistrationGlobals();
  globalForReg.__nextly_isRegistered = false;
}
