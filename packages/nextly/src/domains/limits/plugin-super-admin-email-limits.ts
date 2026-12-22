/**
 * How often a plugin may email the site's owners, built in: no setting
 * changes it.
 *
 * - **Per event:** the `perDay` a plugin declares for the event, 1 to 3, in
 *   a rolling 24 hours.
 * - **Per plugin:** 5 in a rolling 24 hours, across all of its events.
 *
 * Both are reserved in one update of the site's limit store, so on the
 * database store every instance counts the same budget, decided atomically.
 * The plugin's boot name is inside each key, never the limiter's own name,
 * so a plugin that renames itself in `init` still counts against the name it
 * booted under. Keys are stored only as keyed hashes, under a use of the
 * install's secret of this limiter's own, so no plugin's `ctx.limits` can
 * name, reset or release them.
 *
 * @module domains/limits/plugin-super-admin-email-limits
 * @experimental
 */
import type { LimitRule } from "./limit-rules";
import {
  createPluginLimiter,
  type AdmittedReservation,
  type LimitOutcome,
  type LimitReservation,
  type PluginLimiterDeps,
} from "./plugin-limiter";

const DAY = 24 * 60 * 60 * 1000;

/** The most emails one plugin sends the owners in 24 hours, over all its events. */
export const SUPER_ADMIN_EMAILS_PER_PLUGIN_PER_DAY = 5;

/** The most a plugin may declare for one event, in 24 hours. */
export const SUPER_ADMIN_EMAILS_PER_EVENT_MAX = 3;

/** An event's allowance, as a declaration may give it. */
export type SuperAdminEmailsPerDay = 1 | 2 | 3;

/** The event rule for an allowance: one rule per allowance, so each counts alone. */
function eventRule(perDay: SuperAdminEmailsPerDay): string {
  return `event-${perDay}`;
}

/** The rules, by name. */
const RULES: ReadonlyMap<string, LimitRule> = new Map<string, LimitRule>([
  ...([1, 2, 3] as const).map(
    perDay =>
      [
        eventRule(perDay),
        { type: "window", windows: [{ max: perDay, perMs: DAY }] },
      ] as const
  ),
  [
    "plugin",
    {
      type: "window",
      windows: [{ max: SUPER_ADMIN_EMAILS_PER_PLUGIN_PER_DAY, perMs: DAY }],
    },
  ],
]);

/** What separates a plugin's name from its event in a key: neither holds it. */
const KEY_SEPARATOR = "\u241f";

/** @experimental The owners' email limits. */
export interface PluginSuperAdminEmailLimits {
  /**
   * Count one email of `event` by the plugin booted as `plugin`, against the
   * event's allowance and the plugin's: admitted only when both have room,
   * and counted on both then. Throws inside an open transaction.
   */
  reserve(
    plugin: string,
    event: string,
    perDay: SuperAdminEmailsPerDay
  ): Promise<LimitReservation>;
  /** Give back an admitted reservation, for an email that was never queued. */
  release(reservation: AdmittedReservation): Promise<LimitOutcome>;
  /** Whether every instance counts in one store. */
  readonly shared: boolean;
}

/**
 * The limits over the site's limit store, as `siteLimiterDeps` gives it.
 *
 * @experimental
 */
export function createPluginSuperAdminEmailLimits(
  deps: Omit<PluginLimiterDeps, "plugin" | "rules" | "keyUse">
): PluginSuperAdminEmailLimits {
  const limiter = createPluginLimiter({
    ...deps,
    plugin: "super-admin-email",
    rules: RULES,
    keyUse: "nextly plugin super-admin email keys",
  });
  return {
    reserve: (plugin, event, perDay) =>
      limiter.reserve([
        {
          rule: eventRule(perDay),
          key: `${plugin}${KEY_SEPARATOR}${event}`,
          // Counted only when the plugin's allowance has room too, so a
          // refusal by either spends nothing of the other.
          count: "unanimous",
        },
        { rule: "plugin", key: plugin, count: "unanimous" },
      ]),
    release: reservation => limiter.release(reservation),
    get shared() {
      return limiter.store.shared;
    },
  };
}
