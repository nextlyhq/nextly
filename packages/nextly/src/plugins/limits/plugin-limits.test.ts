/**
 * The database store behind the limits that count in the database whatever
 * store the site selects, a plugin's emails to the owners and what agents may
 * change: built once per adapter, and stopped with the site's services, so its
 * sweep never outlives them, and a later registration builds its own.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../di/container";
import { releaseServices } from "../../di/boot/teardown";

import { ownerEmailLimiterDeps, siteAgentChangeLimit } from "./plugin-limits";

/** Each database store built, whether it was stopped, and the keys it was asked to count. */
const stores = vi.hoisted(
  () => [] as Array<{ closed: boolean; counted: string[] }>
);

vi.mock("../../domains/limits/select-limit-store", () => ({
  selectLimitStore: (selection: unknown) => {
    const counted: string[] = [];
    const made = {
      closed: false,
      selection,
      counted,
      // Counts nothing: what is asked here is only which store is.
      update: async (keys: readonly string[]) => {
        counted.push(...keys);
        return { status: "admitted" };
      },
    };
    stores.push(made);
    return {
      store: made,
      close: async () => {
        made.closed = true;
      },
    };
  },
}));

afterEach(() => {
  container.clear();
  stores.length = 0;
});

/** Register what the limiter's deps read, with the site on a memory store. */
function register(adapter: object): void {
  container.registerSingleton("adapter", () => adapter);
  container.registerSingleton("config", () => ({
    rateLimit: { limitStore: "memory" },
  }));
  container.registerSingleton("limitStore", () => ({
    selected: "memory",
    update: () => Promise.reject(new Error("counted in the selected store")),
  }));
}

describe("what agents may change", () => {
  it("is counted in the site's database, though the site selects memory, in the one store kept for it", async () => {
    register({ name: "the adapter", transactionOpenInFlow: () => false });
    const agent = { credentialId: "pass-1" };
    expect(await siteAgentChangeLimit().take(agent, 3)).toMatchObject({
      status: "admitted",
    });
    // Asked again, as the next request does: the same store, the same count.
    await siteAgentChangeLimit().take(agent, 1);
    ownerEmailLimiterDeps();
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ selection: "database" });
    expect(stores[0].counted).toHaveLength(2);
    expect(new Set(stores[0].counted).size).toBe(1);
  });

  it("asks the database nothing for what never fits, or changes nothing", async () => {
    register({ name: "the adapter", transactionOpenInFlow: () => false });
    const limit = siteAgentChangeLimit();
    const agent = { credentialId: "pass-1" };
    expect(await limit.take(agent, 101)).toEqual({ status: "never-fits" });
    expect(await limit.take(agent, 0)).toEqual({ status: "admitted" });
    expect(stores[0].counted).toEqual([]);
  });
});

describe("the owner-email limit store", () => {
  it("is the database store, built once per adapter", () => {
    register({ name: "the adapter" });
    const first = ownerEmailLimiterDeps().store;
    const second = ownerEmailLimiterDeps().store;
    expect(first).toBe(second);
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ selection: "database" });
  });

  it("is stopped with the site's services, and built anew after", async () => {
    const adapter = { name: "the adapter", disconnect: async () => {} };
    register(adapter);
    ownerEmailLimiterDeps();
    await releaseServices({ disconnectAdapter: false });
    expect(stores[0].closed).toBe(true);
    // The next registration, on the same adapter object, gets its own store.
    register(adapter);
    ownerEmailLimiterDeps();
    expect(stores).toHaveLength(2);
    expect(stores[1].closed).toBe(false);
  });
});
