/** What agents may change: what a run is worth, whom and where it is counted, and the taking. */
import { describe, expect, it } from "vitest";

import { APPROVALS_OPERATIONS } from "../../../../operations/core/approvals";
import { JOBS_OPERATIONS } from "../../../../operations/core/jobs";
import {
  limitStoreUnavailable,
  type LimitStore,
} from "../../../limits/limit-store";
import { createMemoryLimitStore } from "../../../limits/memory-limit-store";
import { createPluginLimiter } from "../../../limits/plugin-limiter";
import { POLICY_CALLERS } from "../../policy/policy";
import {
  AGENT_CHANGE_RULES,
  changesAreCounted,
  changesOf,
  createAgentChangeLimit,
} from "../agent-changes";
import { agentCountedAs } from "../counted-as";

const MINUTE = 60_000;

function limit(store?: LimitStore) {
  let now = 1_700_000_000_000;
  const changes = createAgentChangeLimit({
    store: store ?? createMemoryLimitStore({ clock: () => now }),
    secret: "install secret",
    singleInstance: true,
    transactions: { transactionOpenInFlow: () => false },
    clientAddress: () => null,
    clientOf: address => address,
  });
  return { changes, pass: (ms: number) => (now += ms) };
}

const agent = { credentialId: "pass-1" };

/** One of core's operations, and one a plugin brings. */
const core = { id: "posts.update", source: { kind: "core" } } as const;
const plugins = {
  id: "acme.sync",
  source: { kind: "plugin", name: "@acme/sync" },
} as const;

describe("what a run is worth", () => {
  it.each([
    [
      "each item its plan names",
      [
        { operation: core, level: "change", items: 25 },
        { operation: plugins, level: "change", items: 7 },
      ],
      32,
    ],
    [
      "one where a plan of core's names none",
      [{ operation: core, level: "draft", items: null }],
      1,
    ],
    [
      "nothing for a plan of core's that finds nothing to change",
      [{ operation: core, level: "change", items: 0 }],
      0,
    ],
    [
      "nothing for a read, whatever it names",
      [
        { operation: core, level: "read", items: 40 },
        { operation: plugins, level: "read", items: null },
      ],
      0,
    ],
    [
      "the sum of a plan's operations",
      [
        { operation: core, level: "change", items: 10 },
        { operation: core, level: "critical", items: 3 },
        { operation: core, level: "draft", items: null },
      ],
      14,
    ],
    [
      "one for a count of core's that is no count",
      [
        { operation: core, level: "change", items: -5 },
        { operation: core, level: "change", items: Number.NaN },
      ],
      2,
    ],
  ] as const)("%s", (_name, runs, worth) => {
    expect(changesOf(runs)).toBe(worth);
  });

  it("is the whole budget for a plugin's change that doesn't say how many it changes, or says none", () => {
    for (const items of [null, 0, -1, Number.NaN, 2.5]) {
      expect(
        changesOf([{ operation: plugins, level: "draft", items }]),
        String(items)
      ).toBe(100);
    }
  });

  it("is nothing for core's operations that take back what the agent asked for, and only for core's", () => {
    const found = [...JOBS_OPERATIONS, ...APPROVALS_OPERATIONS].filter(
      op => op.level !== "read"
    );
    // The list as it stands, so an operation renamed or added is placed.
    expect(
      found.map(op => [
        op.id,
        changesOf([{ operation: op, level: op.level, items: 1 }]),
      ])
    ).toEqual([
      ["jobs.cancel", 0],
      ["jobs.resume", 1],
      ["approvals.reject", 0],
    ]);
    const borrowed = { ...plugins, id: "jobs.cancel" };
    expect(
      changesOf([{ operation: borrowed, level: "change", items: 1 }])
    ).toBe(1);
  });
});

describe("whose changes are counted, and where", () => {
  it("is every agent's, and no person's or ordinary key's, on a live site", () => {
    expect(
      POLICY_CALLERS.filter(caller => changesAreCounted(caller, "production"))
    ).toEqual(["agent-pass", "ai-app", "agent-key"]);
  });

  it("is a site whose environment can't be read as well, and no other", () => {
    expect(changesAreCounted("agent-pass", "unknown")).toBe(true);
    expect(changesAreCounted("agent-pass", "staging")).toBe(false);
    expect(changesAreCounted("agent-pass", "local")).toBe(false);
  });
});

describe("taking changes", () => {
  it("refuses the 101st in ten minutes, says how many are left, and admits it once they fit", async () => {
    const { changes, pass } = limit();
    expect(await changes.take(agent, 60)).toEqual({ status: "admitted" });
    pass(4 * MINUTE);
    expect(await changes.take(agent, 36)).toEqual({ status: "admitted" });

    const refused = await changes.take(agent, 12);
    expect(refused).toMatchObject({ status: "refused", left: 4 });
    // What was left is still there: the refusal took nothing.
    expect(await changes.take(agent, 4)).toEqual({ status: "admitted" });
    expect(await changes.take(agent, 1)).toMatchObject({ left: 0 });

    if (refused.status !== "refused") throw new Error("not refused");
    // The first sixty leave after ten minutes, six of which are still to come.
    expect(refused.retryAfterMs).toBeGreaterThan(5 * MINUTE);
    expect(refused.retryAfterMs).toBeLessThan(7 * MINUTE);
    pass(refused.retryAfterMs);
    expect(await changes.take(agent, 12)).toEqual({ status: "admitted" });
  });

  it("never takes more than a hundred that run at once, and takes nothing for them", async () => {
    const { changes, pass } = limit();
    for (const free of [0, 11 * MINUTE]) {
      pass(free);
      expect(await changes.take(agent, 101)).toEqual({ status: "never-fits" });
    }
    expect(await changes.take(agent, 100)).toEqual({ status: "admitted" });
  });

  it("takes more than a hundred that a person approves as the whole budget: only when all of it is free", async () => {
    const { changes, pass } = limit();
    await changes.take(agent, 1);
    expect(await changes.take(agent, 140, "once-approved")).toMatchObject({
      status: "refused",
      left: 99,
    });
    pass(11 * MINUTE);
    expect(await changes.take(agent, 140, "once-approved")).toMatchObject({
      status: "admitted",
    });
    expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
  });

  it("gives back what a person was to approve, whole and once, and never what runs at once", async () => {
    const { changes } = limit();
    // Exactly this: a run that began has nothing to give back with.
    expect(await changes.take(agent, 30, "now")).toEqual({
      status: "admitted",
    });
    const kept = await changes.take(agent, 20, "once-approved");
    const returned = await changes.take(agent, 40, "once-approved");
    if (returned.status !== "admitted" || returned.giveBack === undefined) {
      throw new Error("nothing to give back with");
    }
    await returned.giveBack();
    await returned.giveBack();
    expect(kept.status).toBe("admitted");
    expect(await changes.take(agent, 100, "once-approved")).toMatchObject({
      status: "refused",
      left: 50,
    });
  });

  it("can't be spent, emptied or read by a plugin of its own name, rules and keys", async () => {
    const store = createMemoryLimitStore();
    const surroundings = {
      store,
      secret: "install secret",
      singleInstance: true,
      transactions: { transactionOpenInFlow: () => false },
      clientAddress: () => null,
      clientOf: (address: string) => address,
    };
    const changes = createAgentChangeLimit(surroundings);
    const plugin = createPluginLimiter({
      ...surroundings,
      plugin: "agent-changes",
      rules: AGENT_CHANGE_RULES,
    });
    const target = { rule: "changes", key: agentCountedAs(agent) };

    // What the plugin spends is its own.
    const spent = await plugin.reserve([{ ...target, amount: 100 }]);
    expect(spent.status).toBe("admitted");
    expect(await changes.take(agent, 100)).toEqual({ status: "admitted" });
    // Nor does its reset give the agent anything back.
    expect(await plugin.reset(target)).toEqual({ status: "done" });
    expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
    expect((await plugin.reserve([target])).status).toBe("admitted");
  });

  it("counts two agents apart, and nothing for a run worth nothing", async () => {
    const { changes } = limit();
    await changes.take(agent, 100);
    expect(await changes.take(agent, 0)).toEqual({ status: "admitted" });
    expect(await changes.take({ credentialId: "pass-2" }, 100)).toEqual({
      status: "admitted",
    });
  });

  it("answers unavailable while the store is away, and calls a refusal the first then", async () => {
    const away = () => Promise.reject(limitStoreUnavailable("unreachable"));
    const { changes } = limit({
      shared: true,
      update: away,
      read: away,
      sweep: away,
    });
    expect(await changes.take(agent, 1)).toEqual({ status: "unavailable" });
    expect(await changes.firstRefusal(agent)).toBe(true);
  });

  it("calls one refusal in ten minutes the first", async () => {
    const { changes, pass } = limit();
    expect(await changes.firstRefusal(agent)).toBe(true);
    expect(await changes.firstRefusal(agent)).toBe(false);
    pass(11 * MINUTE);
    expect(await changes.firstRefusal(agent)).toBe(true);
  });
});

describe("the number", () => {
  it("is 100 in ten minutes, taken from no argument a site could set", () => {
    expect(AGENT_CHANGE_RULES.get("changes")).toEqual({
      type: "window",
      windows: [{ max: 100, perMs: 10 * MINUTE }],
    });
    // The limiter's surroundings are all it is given.
    expect(createAgentChangeLimit).toHaveLength(1);
  });

  it("stays 100 whatever rules come with the limiter's surroundings", async () => {
    const generous = new Map([
      [
        "changes",
        { type: "window", windows: [{ max: 10_000, perMs: MINUTE }] } as const,
      ],
    ]);
    // Typed apart, so what the limit does not name is not refused as extra.
    const surroundings = {
      store: createMemoryLimitStore(),
      secret: "install secret",
      singleInstance: true,
      transactions: { transactionOpenInFlow: () => false },
      clientAddress: () => null,
      clientOf: (address: string) => address,
      rules: generous,
    };
    const changes = createAgentChangeLimit(surroundings);
    expect(await changes.take(agent, 100)).toEqual({ status: "admitted" });
    expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
  });
});
