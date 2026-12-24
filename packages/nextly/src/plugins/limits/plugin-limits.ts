/**
 * Building `ctx.limits` for one plugin.
 *
 * The limiter reaches the selected limit store, the adapter and the
 * configuration through the container's own resolver, never the plugin-facing
 * one, so a plugin can reach the store only through its own namespaced
 * limiter. They are resolved on first use: a plugin's context is built while
 * the services are registered, before anything reserves.
 *
 * @module plugins/limits/plugin-limits
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { globalForReg } from "../../di/boot/registry-state";
import { container } from "../../di/container";
import type { LimitRule } from "../../domains/limits/limit-rules";
import type { LimitStore } from "../../domains/limits/limit-store";
import type {
  LimitStoreSelection,
  LimitStoreSweep,
} from "../../domains/limits/limit-store-setting";
import {
  createPluginLimiter,
  type PluginLimiter,
  type PluginLimiterDeps,
} from "../../domains/limits/plugin-limiter";
import { selectLimitStore } from "../../domains/limits/select-limit-store";
import { env } from "../../lib/env";
import { getTrustedClientIp } from "../../utils/get-trusted-client-ip";
import { readProxyTrustSettings } from "../../utils/proxy-trust";
import type { PluginDefinition } from "../plugin-context";
import { rateLimitClient } from "../routes/route-options";

/** The configuration this reads, as far as limits go. */
interface LimitsConfig {
  rateLimit?: {
    singleInstance?: boolean;
    storeTimeoutMs?: number;
    limitStore?: LimitStoreSelection;
    sweep?: LimitStoreSweep;
  };
}

/**
 * What a limiter on this site needs besides its name and rules, from the
 * container: the selected limit store, the install's secret, whether the site
 * runs one instance, its adapter, and the client address as the site's proxy
 * settings resolve it. Shared by every limiter the site builds, so they all
 * count in one store and tell clients apart alike.
 */
export function siteLimiterDeps(): Omit<PluginLimiterDeps, "plugin" | "rules"> {
  return {
    store: container.get<LimitStore>("limitStore"),
    secret: env.NEXTLY_SECRET,
    singleInstance:
      container.get<LimitsConfig>("config").rateLimit?.singleInstance === true,
    transactions: container.get<DrizzleAdapter>("adapter"),
    clientAddress: request =>
      getTrustedClientIp(
        request,
        readProxyTrustSettings(() => container.get("config"))
      ),
    clientOf: rateLimitClient,
  };
}

/** The database store each adapter's owner-email limits count in, built once. */
const databaseStores = new WeakMap<object, LimitStore>();

/**
 * What the limits on a plugin's emails to the owners are built from: the
 * site's, but always on the database limit store, whatever store the site
 * selects, so their counts survive a restart and every instance shares them
 * (a plugin that emails at start in a crash loop sends once, not once per
 * start). A store that cannot be reached answers `unavailable`, and nothing
 * is sent. One store per adapter, built on first use.
 */
export function ownerEmailLimiterDeps(): Omit<
  PluginLimiterDeps,
  "plugin" | "rules"
> {
  const adapter = container.get<DrizzleAdapter>("adapter");
  let store = databaseStores.get(adapter);
  if (store === undefined) {
    const rateLimit = container.get<LimitsConfig>("config").rateLimit;
    const selected = selectLimitStore("database", {
      adapter,
      secret: env.NEXTLY_SECRET,
      timeoutMs: rateLimit?.storeTimeoutMs,
      // Swept as the site's store is only where that store is the database
      // too: both keep their entries in one table, and a sweep removes every
      // expired entry in it, so the site's sweeps cover these. A site that
      // counts in memory keeps this store's own timer.
      sweep: rateLimit?.limitStore === "database" ? rateLimit.sweep : undefined,
    });
    store = selected.store;
    databaseStores.set(adapter, store);
    // Stopped with the site's services, as the selected store is, so its
    // sweep never outlives them; the next registration builds its own.
    globalForReg.__nextly_closeOwnerEmailLimitStore = async () => {
      databaseStores.delete(adapter);
      await selected.close();
    };
  }
  return { ...siteLimiterDeps(), store };
}

/**
 * The limiter for `plugin`, or undefined when it declares no limit rules.
 * Its first call resolves what it needs; the same limiter is kept after.
 */
export function createPluginLimits(
  plugin: PluginDefinition
): PluginLimiter | undefined {
  const declared = plugin.contributes?.limits;
  if (declared === undefined || Object.keys(declared).length === 0) {
    return undefined;
  }
  const rules = new Map<string, LimitRule>(Object.entries(declared));
  let built: PluginLimiter | undefined;
  const limiter = (): PluginLimiter => {
    built ??= createPluginLimiter({
      plugin: plugin.name,
      rules,
      ...siteLimiterDeps(),
    });
    return built;
  };
  return {
    reserve: entries => limiter().reserve(entries),
    release: (reservation, options) => limiter().release(reservation, options),
    reset: target => limiter().reset(target),
    check: targets => limiter().check(targets),
    clientKey: request => limiter().clientKey(request),
    get store() {
      return limiter().store;
    },
  };
}
