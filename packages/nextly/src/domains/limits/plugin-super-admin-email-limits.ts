/**
 * How often a plugin may email the site's owners, built in: no setting
 * changes it.
 *
 * - **Per event:** the `perDay` a plugin declares for the event, 1 to 3, in
 *   a rolling 24 hours.
 * - **Per plugin:** 5 in a rolling 24 hours, across all of its events.
 * - **Per dedupe key:** once in 30 days for one plugin's event. The key is
 *   held for 10 minutes while its email is being sent, so two calls with it
 *   at once admit one and the other spends nothing, and for 30 days once
 *   `sent` says it was: a send that never finished frees its key. Whether it
 *   was sent is asked before the key is held and again once it is, so a call
 *   that stood still between the two finds what another sent meanwhile.
 *
 * All are reserved in one update of the site's limit store, so on the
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

/** How long a sent dedupe key is held: the longest window the store keeps. */
const DEDUPE_WINDOW_MS = 30 * DAY;

/**
 * How long a dedupe key is held while its email is being sent: far longer
 * than a send takes, and no longer than a key may stay held by a call whose
 * process ended before it sent anything.
 */
const SENDING_WINDOW_MS = 10 * 60 * 1000;

/** The most emails one plugin sends the owners in 24 hours, over all its events. */
export const SUPER_ADMIN_EMAILS_PER_PLUGIN_PER_DAY = 5;

/** The most a plugin may declare for one event, in 24 hours. */
export const SUPER_ADMIN_EMAILS_PER_EVENT_MAX = 3;

/** An event's allowance, as a declaration may give it. */
export type SuperAdminEmailsPerDay = 1 | 2 | 3;

/** Every allowance an event may declare. */
const PER_DAY_ALLOWANCES: readonly SuperAdminEmailsPerDay[] = [1, 2, 3];

/** The event rule for an allowance: the one that refuses at that allowance. */
function eventRule(perDay: SuperAdminEmailsPerDay): string {
  return `event-${perDay}`;
}

/**
 * The rule a sent dedupe key is held under. A reservation it refuses is a
 * duplicate, not a call over its allowance.
 *
 * @experimental
 */
export const DEDUPE_RULE = "dedupe";

/**
 * The rule a dedupe key is held under while a call sends its email. One it
 * refuses may still be owed: the call holding it can fail, or have ended.
 *
 * @experimental
 */
export const SENDING_RULE = "sending";

/** The rules, by name. */
const RULES: ReadonlyMap<string, LimitRule> = new Map<string, LimitRule>([
  ...PER_DAY_ALLOWANCES.map(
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
  [
    DEDUPE_RULE,
    { type: "window", windows: [{ max: 1, perMs: DEDUPE_WINDOW_MS }] },
  ],
  [
    SENDING_RULE,
    { type: "window", windows: [{ max: 1, perMs: SENDING_WINDOW_MS }] },
  ],
]);

/** What separates a plugin's name from its event in a key: neither holds it. */
const KEY_SEPARATOR = "\u241f";

/** @experimental The owners' email limits. */
export interface PluginSuperAdminEmailLimits {
  /**
   * Count one email of `event` by the plugin booted as `plugin`, against the
   * event's declared allowance and the plugin's, and hold `dedupeKey` where
   * given while it is sent, refused where it was sent already: decided in one
   * update, admitted only when every one has room and counted on every one
   * then. An admitted email is then counted in the
   * event's other allowances too, so a changed `perDay` judges by every send;
   * a store that cannot record that answers `unavailable`. Throws inside an
   * open transaction.
   */
  reserve(
    plugin: string,
    event: string,
    perDay: SuperAdminEmailsPerDay,
    dedupeKey?: string
  ): Promise<LimitReservation>;
  /** Hold `dedupeKey` as sent, once its email is queued. */
  sent(
    plugin: string,
    event: string,
    dedupeKey: string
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
  // The history step each admitted reservation took, given back with it.
  const histories = new WeakMap<AdmittedReservation, AdmittedReservation>();
  const keyOf = (...parts: string[]) => parts.join(KEY_SEPARATOR);
  /** The refusal of a dedupe key already sent, or null where it wasn't. Counts nothing. */
  const sentAlready = async (
    key: string
  ): Promise<Exclude<LimitReservation, { status: "admitted" }> | null> => {
    const read = await limiter.check([{ rule: DEDUPE_RULE, key }]);
    if (read.status !== "ok") return read;
    const [{ wouldAdmit, retryAfterMs }] = read.entries;
    const refusedBy = [DEDUPE_RULE];
    return wouldAdmit
      ? null
      : { status: "refused", retryAfterMs, refusedBy, entries: [] };
  };
  return {
    reserve: async (plugin, event, perDay, dedupeKey) => {
      const eventKey = keyOf(plugin, event);
      const sentKey =
        dedupeKey === undefined ? undefined : keyOf(eventKey, dedupeKey);
      // Read, not counted: a key counts as sent only once its email is
      // queued. A call sending it at this moment is met below.
      if (sentKey !== undefined) {
        const refusal = await sentAlready(sentKey);
        if (refusal !== null) return refusal;
      }
      // The decision, in one update: the declared allowance, the plugin's,
      // and the hold on the dedupe key. Nothing is counted unless all have room,
      // so a refusal spends nothing; of two calls with one dedupe key, the
      // store admits one, and the other is refused by that rule alone.
      const decided = await limiter.reserve([
        { rule: eventRule(perDay), key: eventKey },
        { rule: "plugin", key: plugin },
        ...(sentKey === undefined
          ? []
          : [{ rule: SENDING_RULE, key: sentKey }]),
      ]);
      if (decided.status !== "admitted") return decided;
      // Asked again now that this call holds the key: another may have sent it
      // since, and its hold have ended. While this call's own hold lasts, no
      // other can send it.
      if (sentKey !== undefined) {
        const refusal = await sentAlready(sentKey);
        if (refusal !== null) {
          await limiter.release(decided.reservation);
          return refusal;
        }
      }
      // The admitted send in every other allowance's 24 hours too, room or
      // none, so a plugin update that changes `perDay` judges by every send
      // already made. Refusing nothing, this answers only when the store
      // does not, and then the send is not made: no send goes uncounted.
      const history = await limiter.reserve(
        PER_DAY_ALLOWANCES.filter(allowance => allowance !== perDay).map(
          allowance => ({
            rule: eventRule(allowance),
            key: eventKey,
            enforce: false,
            count: "always" as const,
          })
        )
      );
      if (history.status !== "admitted") {
        await limiter.release(decided.reservation);
        return { status: "unavailable" };
      }
      histories.set(decided.reservation, history.reservation);
      return decided;
    },
    sent: (plugin, event, dedupeKey) =>
      limiter.reserve([
        {
          rule: DEDUPE_RULE,
          key: keyOf(plugin, event, dedupeKey),
          enforce: false,
          count: "always",
        },
      ]),
    release: async reservation => {
      // The history is kept until its release lands, so a release the store
      // could not answer can be made again; and the answer is `done` only
      // when every count went back.
      const history = histories.get(reservation);
      let historyOutcome: LimitOutcome = { status: "done" };
      if (history !== undefined) {
        historyOutcome = await limiter.release(history);
        if (historyOutcome.status === "done") histories.delete(reservation);
      }
      const outcome = await limiter.release(reservation);
      return outcome.status === "done" ? historyOutcome : outcome;
    },
    get shared() {
      return limiter.store.shared;
    },
  };
}
