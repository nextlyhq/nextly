/**
 * How much agents may change on a live site: 100 items in any 10 minutes for
 * one agent. Built in: no configuration key and no setting reaches it.
 *
 * - **What counts** is each item a run would change, as its plan names them
 *   (`summary.count`), and one for a run of core's whose plan names none, since
 *   core's own changes of several items name them. A plugin's operation that
 *   names none, or none it would change, takes the whole 100: nothing else says
 *   how many it changes. A plan of several operations is the sum of its items.
 *   A read is worth nothing, and so is a dry run, which is never counted, and a
 *   run that only takes back what the agent asked for (`TAKES_BACK`), so an
 *   agent at its limit can still stop its own work.
 * - **How many at once** is never more than 100 for what runs at once, however
 *   long an agent waits. What a person approves may change more: it then takes
 *   the whole 100, so it is asked for only when none of them is spent.
 * - **When** is once the approval rules have let the run go ahead, right
 *   before it does; so a refused run costs nothing, and one that began and
 *   failed keeps its count, since it may have changed something. A run held
 *   for a person's approval counts when it is asked for, and not again when it
 *   runs: an agent can't queue more than it may change, and a person's yes is
 *   never answered with a limit. One request is counted once, however many
 *   identical ones are made at the same moment: those that end up answered with
 *   another's request give their count back.
 * - **Where** is production, and a site whose environment can't be read, which
 *   the approval policy takes for production.
 * - **When the count can't be made**, the change is refused, not made
 *   uncounted. People are not agents, so they keep working.
 *
 * Counted in the site's database, whatever limit store the site selects
 * (`siteAgentChangeLimit`), in one step for a whole run, so all of a site's
 * servers admit no more than one would, and a restart frees none of it. The
 * count is a transaction of its own, over before the change begins: a change
 * that rolls back stays counted, and none waits on the other.
 *
 * @module domains/agent-access/limits/agent-changes
 * @experimental
 */
import type {
  OperationDefinition,
  RiskLevel,
} from "../../../operations/definition";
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

/**
 * Core's operations that only take back what the caller asked for: a run of
 * theirs, or an approval request.
 */
const TAKES_BACK: ReadonlySet<string> = new Set([
  "jobs.cancel",
  "approvals.reject",
]);

/** A run, as far as what it is worth is read from it. */
export interface CountedRun {
  readonly operation: Pick<OperationDefinition, "id" | "source">;
  readonly level: RiskLevel;
  /** How many items its plan names, or null where it names none. */
  readonly items: number | null;
}

/** How many items `run` counts as. */
function itemsChanged({ operation, level, items }: CountedRun): number {
  if (level === "read") return 0;
  const named =
    items !== null && Number.isSafeInteger(items) && items >= 0 ? items : null;
  if (operation.source.kind === "plugin") {
    return named === null || named === 0 ? MOST_AGENT_CHANGES : named;
  }
  if (TAKES_BACK.has(operation.id)) return 0;
  return named ?? 1;
}

/** What `runs`, asked for together, are worth: the sum of what they change. */
export function changesOf(runs: readonly CountedRun[]): number {
  return runs.reduce((sum, run) => sum + itemsChanged(run), 0);
}

/** What taking changes came to. */
export type AgentChangesVerdict =
  | {
      readonly status: "admitted";
      /**
       * Gives back exactly what was counted, once however often it is called:
       * for a request that turned out not to be made. Only on changes counted
       * for a person to approve, since a run that began keeps its count. Where
       * the store is away the count stays, and nothing is thrown for it.
       */
      readonly giveBack?: () => Promise<void>;
    }
  | {
      readonly status: "refused";
      /** How many more would fit now. */
      readonly left: number;
      /** Until what was asked for fits. */
      readonly retryAfterMs: number;
    }
  /** More than one agent may ever change at once. */
  | { readonly status: "never-fits" }
  | { readonly status: "unavailable" };

/**
 * When what is counted runs: at once, or once a person approves it.
 *
 * @experimental
 */
export type RunsWhen = "now" | "once-approved";

/** Whether `changes` that run `when` are more than one agent may ever make so. */
export function neverFits(changes: number, when: RunsWhen): boolean {
  return when === "now" && changes > MOST_AGENT_CHANGES;
}

/** @experimental */
export interface AgentChangeLimit {
  /**
   * Takes `changes` for `agent`, all of them or none, before they are made.
   * More than 100 that run at once never fit; that many a person approves take
   * all 100.
   */
  take(
    agent: AgentCredential,
    changes: number,
    when?: RunsWhen
  ): Promise<AgentChangesVerdict>;
  /** Whether this refusal is the first of its 10 minutes for `agent`. */
  firstRefusal(agent: AgentCredential): Promise<boolean>;
}

/**
 * The limit over the store `deps` name; the site's own is
 * `siteAgentChangeLimit`. Its counts are kept apart from every plugin's and
 * every other limit's.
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
    async take(agent, changes, when = "now") {
      if (changes <= 0) return { status: "admitted" };
      if (neverFits(changes, when)) return { status: "never-fits" };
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
      if (taken.status === "unavailable") return { status: "unavailable" };
      if (when === "now") return { status: "admitted" };
      const { reservation } = taken;
      return {
        status: "admitted",
        giveBack: async () => {
          await limiter.release(reservation);
        },
      };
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
