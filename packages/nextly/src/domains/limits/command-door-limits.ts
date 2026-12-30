/**
 * The command door's limits, built in: no setting changes them.
 *
 * - **Per client, before authentication:** 300 calls a minute from one
 *   address (an IPv6 address counts by its /64). Clients whose address the
 *   site cannot resolve (with `security.trustProxy` unset, every client)
 *   share one ceiling, ten times that, as the REST limit's unresolved
 *   sources do.
 * - **Failed authentication, per address:** 10 refused credentials in a row
 *   are admitted with no wait, then each waits longer, from 1 second to
 *   15 minutes, until an hour passes with no refusal counted. Clients the
 *   site cannot tell apart keep no shared backoff: one caller's bad tokens
 *   would make every other caller wait.
 * - **Per credential and per person, once authenticated:** 120 calls a
 *   minute on one credential, and 600 a minute across all of one person's.
 *
 * They count in the limit store the site selected, so on the database store
 * every instance counts the same budget, decided atomically in the store.
 * Keys are stored only as keyed hashes, under a use of the install's secret
 * of the door's own, so no plugin's limiter can name or reset them.
 *
 * The door fails closed: when the store cannot answer, the caller is refused
 * as unavailable, never let through uncounted.
 *
 * @module domains/limits/command-door-limits
 * @experimental
 */
import { UNRESOLVED_CEILING_MULTIPLE } from "../../middleware/rest-limits";
import {
  createAgentChangeLimit,
  type AgentChangeLimit,
} from "../agent-access/limits/agent-changes";

import type { LimitRule } from "./limit-rules";
import {
  createPluginLimiter,
  type LimitEntry,
  type LimitReservation,
  type PluginLimiterDeps,
} from "./plugin-limiter";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Calls a minute from one address, before authentication. */
const PER_ADDRESS = 300;

/** The door's rules, by name. */
export const COMMAND_DOOR_LIMIT_RULES: ReadonlyMap<string, LimitRule> = new Map<
  string,
  LimitRule
>([
  [
    "address",
    { type: "window", windows: [{ max: PER_ADDRESS, perMs: MINUTE }] },
  ],
  [
    "unresolved",
    {
      type: "window",
      windows: [
        { max: PER_ADDRESS * UNRESOLVED_CEILING_MULTIPLE, perMs: MINUTE },
      ],
    },
  ],
  [
    "failed-auth",
    {
      type: "backoff",
      free: 10,
      // Doubling from 1 second, held at 15 minutes.
      waitsMs: [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 900].map(
        seconds => seconds * SECOND
      ),
      forgetAfterMs: HOUR,
    },
  ],
  ["credential", { type: "window", windows: [{ max: 120, perMs: MINUTE }] }],
  ["person", { type: "window", windows: [{ max: 600, perMs: MINUTE }] }],
]);

/** The one key every client the site cannot resolve shares. */
const UNRESOLVED_KEY = "unresolved";

/**
 * What a limit came to: admitted, refused until `retryAfterMs` has passed,
 * or unavailable because the store did not answer.
 *
 * @experimental
 */
export type CommandDoorLimitVerdict =
  | { status: "admitted" }
  | { status: "refused"; retryAfterMs: number }
  | { status: "unavailable" };

/**
 * A request's client as the door counts it: its address, or null when the
 * site cannot resolve one.
 *
 * @experimental
 */
export type CommandDoorClient = string | null;

/** @experimental */
export interface CommandDoorLimits {
  /**
   * Before authentication: count the call against its client, and refuse it
   * while that client's failed-authentication wait is in force.
   */
  beforeAuthentication(
    request: Request
  ): Promise<CommandDoorLimitVerdict & { client: CommandDoorClient }>;
  /**
   * Count one refused credential against the client. Never refuses: the call
   * it counts has been refused already.
   */
  authenticationFailed(client: CommandDoorClient): Promise<void>;
  /** Once authenticated: count the call against its credential and person. */
  forCaller(caller: {
    credentialId: string;
    userId: string;
  }): Promise<CommandDoorLimitVerdict>;
  /** What agents may change on a live site, whichever door they come through. */
  readonly changes: AgentChangeLimit;
}

/** A reservation's outcome as a verdict. */
function verdictOf(reservation: LimitReservation): CommandDoorLimitVerdict {
  if (reservation.status === "admitted") return { status: "admitted" };
  if (reservation.status === "refused") {
    return { status: "refused", retryAfterMs: reservation.retryAfterMs };
  }
  return { status: "unavailable" };
}

/**
 * The door's limits over the site's limit store, as `siteLimiterDeps`
 * gives it.
 *
 * @experimental
 */
export function createCommandDoorLimits(
  deps: Omit<PluginLimiterDeps, "plugin" | "rules" | "keyUse">
): CommandDoorLimits {
  const limiter = createPluginLimiter({
    ...deps,
    plugin: "command-door",
    rules: COMMAND_DOOR_LIMIT_RULES,
    keyUse: "nextly command door limit keys",
  });

  const reserve = async (entries: readonly LimitEntry[]) =>
    verdictOf(await limiter.reserve(entries));

  return {
    changes: createAgentChangeLimit(deps),

    async beforeAuthentication(request) {
      const client = limiter.clientKey(request);
      const calls = await reserve([
        client === null
          ? { rule: "unresolved", key: UNRESOLVED_KEY }
          : { rule: "address", key: client },
      ]);
      if (calls.status !== "admitted" || client === null) {
        return { ...calls, client };
      }
      const waiting = await limiter.check([
        { rule: "failed-auth", key: client },
      ]);
      if (waiting.status === "unavailable") return { ...waiting, client };
      const [backoff] = waiting.entries;
      return backoff === undefined || backoff.wouldAdmit
        ? { status: "admitted", client }
        : { status: "refused", retryAfterMs: backoff.retryAfterMs, client };
    },

    async authenticationFailed(client) {
      if (client === null) return;
      // Counted whatever its room, so a client that keeps failing through a
      // wait makes the next wait longer.
      await limiter.reserve([
        { rule: "failed-auth", key: client, enforce: false, count: "always" },
      ]);
    },

    forCaller({ credentialId, userId }) {
      return reserve([
        { rule: "credential", key: credentialId },
        { rule: "person", key: userId },
      ]);
    },
  };
}
