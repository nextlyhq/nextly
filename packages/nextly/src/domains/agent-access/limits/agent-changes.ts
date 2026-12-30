/**
 * How much agents may change on a live site: 100 items in any 10 minutes for
 * one agent. Built in: no configuration key and no setting reaches it.
 *
 * - **What counts** is each item a run would change, as its plan names them
 *   (`summary.count`), and one for a run whose plan names none. A run that
 *   changes more than 100 takes a whole budget, so it is possible only when
 *   none of it is spent. A plan of several operations is the sum of its items.
 *   A read is worth nothing, and so is a dry run, which is never counted.
 * - **When** is once the approval rules have let the run go ahead, right
 *   before it does; so a refused run costs nothing, and one that began and
 *   failed keeps its count, since it may have changed something. A run held
 *   for a person's approval counts when it is asked for, and not again when it
 *   runs: an agent can't queue more than it may change, and a person's yes is
 *   never answered with a limit.
 * - **Where** is production, and a site whose environment can't be read, which
 *   the approval policy takes for production.
 * - **When the count can't be made**, the change is refused, not made
 *   uncounted. People are not agents, so they keep working.
 *
 * Counted in the limit store the site selected, in one step for a whole run,
 * so several servers sharing a store admit no more than one would.
 *
 * @module domains/agent-access/limits/agent-changes
 * @experimental
 */
import type { RiskLevel } from "../../../operations/definition";
import type { LimitRule } from "../../limits/limit-rules";
import {
  createPluginLimiter,
  type PluginLimiterDeps,
} from "../../limits/plugin-limiter";
import type { PolicyCaller, PolicyEnvironment } from "../policy/policy";

import { agentCountedAs, type AgentCredential } from "./counted-as";

const MINUTE = 60_000;

/** The most items one agent may change on a live site in {@link AGENT_CHANGES_MINUTES}. */
export const MOST_AGENT_CHANGES = 100;

/** The minutes {@link MOST_AGENT_CHANGES} is for. */
export const AGENT_CHANGES_MINUTES = 10;

const CHANGES = "changes";
const REFUSAL_RECORDED = "refusal-recorded";

/** The rules, by name. */
export const AGENT_CHANGE_RULES: ReadonlyMap<string, LimitRule> = new Map([
  [
    CHANGES,
    {
      type: "window",
      windows: [
        { max: MOST_AGENT_CHANGES, perMs: AGENT_CHANGES_MINUTES * MINUTE },
      ],
    },
  ],
  // One Activity row for a limit an agent keeps running into, not one a try.
  [
    REFUSAL_RECORDED,
    {
      type: "window",
      windows: [{ max: 1, perMs: AGENT_CHANGES_MINUTES * MINUTE }],
    },
  ],
]);

/** The callers that are agents. Typed by the policy's list, so a new one is placed. */
const IS_AGENT: Readonly<Record<PolicyCaller, boolean>> = {
  "local-cli": false,
  "cli-sign-in": false,
  "agent-pass": true,
  "ai-app": true,
  "agent-key": true,
  "api-key": false,
};

/** Whether changes by `caller` on a site in `environment` are counted. */
export function changesAreCounted(
  caller: PolicyCaller,
  environment: PolicyEnvironment
): boolean {
  return (
    IS_AGENT[caller] &&
    (environment === "production" || environment === "unknown")
  );
}

/** A run, as far as what it is worth is read from it. */
export interface CountedRun {
  readonly level: RiskLevel;
  /** How many items its plan names, or null where it names none. */
  readonly items: number | null;
}

/** How many items `run` changes. */
function itemsChanged({ level, items }: CountedRun): number {
  if (level === "read") return 0;
  // A plan's count comes from the operation's own code, a plugin's included:
  // one that is no count is read as the least a change can be.
  return items !== null && Number.isSafeInteger(items) && items >= 0
    ? items
    : 1;
}

/** What `runs`, asked for together, are worth: the sum of what they change. */
export function changesOf(runs: readonly CountedRun[]): number {
  return runs.reduce((sum, run) => sum + itemsChanged(run), 0);
}

/** What taking changes came to. */
export type AgentChangesVerdict =
  | { readonly status: "admitted" }
  | {
      readonly status: "refused";
      /** How many more would fit now. */
      readonly left: number;
      /** Until what was asked for fits. */
      readonly retryAfterMs: number;
    }
  | { readonly status: "unavailable" };

/** @experimental */
export interface AgentChangeLimit {
  /** Takes `changes` for `agent`, all of them or none, before they are made. */
  take(agent: AgentCredential, changes: number): Promise<AgentChangesVerdict>;
  /** Whether this refusal is the first of its 10 minutes for `agent`. */
  firstRefusal(agent: AgentCredential): Promise<boolean>;
}

/**
 * The limit over the site's limit store, as `siteLimiterDeps` gives it. Its
 * counts are kept apart from every plugin's and every other limit's.
 *
 * @experimental
 */
export function createAgentChangeLimit(
  deps: Omit<PluginLimiterDeps, "plugin" | "rules" | "keyUse">
): AgentChangeLimit {
  const limiter = createPluginLimiter({
    ...deps,
    plugin: "agent-changes",
    rules: AGENT_CHANGE_RULES,
    keyUse: "nextly agent change limit keys",
  });
  return {
    async take(agent, changes) {
      if (changes <= 0) return { status: "admitted" };
      const taken = await limiter.reserve([
        {
          rule: CHANGES,
          key: agentCountedAs(agent),
          amount: Math.min(changes, MOST_AGENT_CHANGES),
        },
      ]);
      if (taken.status === "refused") {
        const { retryAfterMs, entries } = taken;
        return { status: "refused", left: entries[0]?.left ?? 0, retryAfterMs };
      }
      return { status: taken.status };
    },

    async firstRefusal(agent) {
      const recorded = await limiter.reserve([
        { rule: REFUSAL_RECORDED, key: agentCountedAs(agent) },
      ]);
      // Recorded once too often rather than never, where the store is away.
      return recorded.status !== "refused";
    },
  };
}
