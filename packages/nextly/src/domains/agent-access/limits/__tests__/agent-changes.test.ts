/** What agents may change: what a run is worth, whom and where it is counted, and the taking. */
import { describe, expect, it } from "vitest";

import {
  limitStoreUnavailable,
  type LimitStore,
} from "../../../limits/limit-store";
import { createMemoryLimitStore } from "../../../limits/memory-limit-store";
import { POLICY_CALLERS } from "../../policy/policy";
import {
  AGENT_CHANGE_RULES,
  changesAreCounted,
  changesOf,
  createAgentChangeLimit,
} from "../agent-changes";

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

describe("what a run is worth", () => {
  it.each([
    ["each item its plan names", [{ level: "change", items: 25 }], 25],
    ["one where the plan names none", [{ level: "draft", items: null }], 1],
    [
      "nothing for a plan that finds nothing to change",
      [{ level: "change", items: 0 }],
      0,
    ],
    [
      "nothing for a read, whatever it names",
      [{ level: "read", items: 40 }],
      0,
    ],
    [
      "the sum of a plan's operations",
      [
        { level: "change", items: 10 },
        { level: "critical", items: 3 },
        { level: "draft", items: null },
      ],
      14,
    ],
    [
      "one for a count that is no count",
      [
        { level: "change", items: -5 },
        { level: "change", items: Number.NaN },
      ],
      2,
    ],
  ] as const)("%s", (_name, runs, worth) => {
    expect(changesOf(runs)).toBe(worth);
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

  it("takes a run of more than a hundred as the whole budget: only when all of it is free", async () => {
    const { changes, pass } = limit();
    await changes.take(agent, 1);
    expect(await changes.take(agent, 140)).toMatchObject({
      status: "refused",
      left: 99,
    });
    pass(11 * MINUTE);
    expect(await changes.take(agent, 140)).toEqual({ status: "admitted" });
    expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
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
