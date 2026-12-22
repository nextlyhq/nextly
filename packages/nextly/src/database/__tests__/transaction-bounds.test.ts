/**
 * The site's transaction bounds, read from its setting, and the Direct API
 * instance wrapped so its calls run under them without changing what the
 * instance is: methods keep their `this`, the same method is the same function
 * every time it is read, enumeration and spreading still see every member,
 * class instances (the adapter, the services) and plain values pass through,
 * and namespaces are wrapped like the instance.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../di/container";
import {
  DEFAULT_TRANSACTION_BOUNDS,
  boundedSurface,
  transactionBoundsFrom,
} from "../transaction-bounds";

describe("the site's transaction bounds", () => {
  it("are the defaults when the site sets none, and 0 turns one off", () => {
    expect(transactionBoundsFrom(undefined)).toEqual(
      DEFAULT_TRANSACTION_BOUNDS
    );
    expect(transactionBoundsFrom({ idleMs: 0 })).toEqual({
      lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs,
    });
    expect(transactionBoundsFrom({ idleMs: 0, lockWaitMs: 0 })).toEqual({});
    expect(transactionBoundsFrom({ lockWaitMs: 5_000 })).toEqual({
      idleMs: DEFAULT_TRANSACTION_BOUNDS.idleMs,
      lockWaitMs: 5_000,
    });
  });

  it.each([-1, 1.5, Number.NaN])("refuse %s as a bound", value => {
    expect(() => transactionBoundsFrom({ idleMs: value })).toThrow(
      expect.objectContaining({ code: "CONFIGURATION_ERROR" })
    );
  });
});

describe("the wrapped Direct API instance", () => {
  afterEach(() => {
    container.clear();
    vi.restoreAllMocks();
  });

  class Service {
    constructor(readonly name: string) {}
    hello(): string {
      return `hello ${this.name}`;
    }
  }

  function instance() {
    const users = {
      prefix: "user",
      label(id: string): string {
        return `${this.prefix}:${id}`;
      },
    };
    return {
      greeting: "hi",
      users,
      service: new Service("svc"),
      say(this: { greeting: string }, who: string): string {
        return `${this.greeting} ${who}`;
      },
      async later(): Promise<string> {
        return "done";
      },
    };
  }

  it("keeps each method's `this`, its results and a stable identity", async () => {
    const wrapped = boundedSurface(instance());
    expect(wrapped.say("you")).toBe("hi you");
    await expect(wrapped.later()).resolves.toBe("done");
    expect(wrapped.say).toBe(wrapped.say);
    expect(wrapped.users.label("7")).toBe("user:7");
    expect(wrapped.users).toBe(wrapped.users);
  });

  it("leaves class instances and plain values as they are", () => {
    const target = instance();
    const wrapped = boundedSurface(target);
    expect(wrapped.service).toBe(target.service);
    expect(wrapped.service).toBeInstanceOf(Service);
    expect(wrapped.service.hello()).toBe("hello svc");
    expect(wrapped.greeting).toBe("hi");
  });

  it("enumerates and spreads every member", () => {
    const target = instance();
    const wrapped = boundedSurface(target);
    expect(Object.keys(wrapped)).toEqual(Object.keys(target));
    const spread = { ...wrapped };
    expect(Object.keys(spread)).toEqual(Object.keys(target));
    expect(spread.say("me")).toBe("hi me");
  });

  it("runs every call inside the adapter's bounds scope once services are up", async () => {
    const scoped = vi.fn((_bounds: unknown, work: () => unknown): unknown =>
      work()
    );
    container.registerSingleton("adapter", () => ({
      withTransactionBounds: scoped,
    }));
    container.registerSingleton("config", () => ({
      db: { transactionBounds: { idleMs: 1_000 } },
    }));
    const registration = globalThis as unknown as {
      __nextly_isRegistered?: boolean;
    };
    const before = registration.__nextly_isRegistered;
    registration.__nextly_isRegistered = true;
    try {
      const wrapped = boundedSurface(instance());
      await wrapped.later();
      wrapped.users.label("1");
      expect(scoped).toHaveBeenCalledTimes(2);
      expect(scoped.mock.calls[0]?.[0]).toEqual({
        idleMs: 1_000,
        lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs,
      });
    } finally {
      registration.__nextly_isRegistered = before;
    }
  });
});
