/**
 * The database store behind the limits on a plugin's emails to the owners:
 * built once per adapter, whatever store the site selects, and stopped with
 * the site's services, so its sweep never outlives them, and a later
 * registration builds its own.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../di/container";
import { releaseServices } from "../../di/boot/teardown";

import { ownerEmailLimiterDeps } from "./plugin-limits";

/** Each database store built, and whether it was stopped. */
const stores = vi.hoisted(() => [] as Array<{ closed: boolean }>);

vi.mock("../../domains/limits/select-limit-store", () => ({
  selectLimitStore: (selection: unknown) => {
    const made = { closed: false, selection };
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
  container.registerSingleton("limitStore", () => ({ selected: "memory" }));
}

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
