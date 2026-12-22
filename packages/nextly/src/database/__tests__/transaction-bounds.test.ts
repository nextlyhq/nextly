/**
 * The site's transaction bounds, read from its setting, and the Direct API
 * instance wrapped so its calls run under them without changing what the
 * instance is: methods keep their `this`, the same method is the same function
 * every time it is read, enumeration and spreading still see every member,
 * class instances (the adapter, the services) and plain values pass through,
 * and namespaces are wrapped like the instance.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import {
  DEFAULT_TRANSACTION_BOUNDS,
  boundedSurface,
  transactionBoundsFrom,
  withTransactionBounds,
  withTransactionBoundsDefault,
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

  it("runs every call with the site's bounds for the transactions it opens once services are up", async () => {
    servicesUp({ idleMs: 1_000 });
    try {
      const seen: unknown[] = [];
      const wrapped = boundedSurface({
        async later() {
          seen.push(boundsHere());
        },
        users: {
          label() {
            seen.push(boundsHere());
          },
        },
      });
      await wrapped.later();
      wrapped.users.label();
      expect(seen).toEqual([
        { idleMs: 1_000, lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs },
        { idleMs: 1_000, lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs },
      ]);
      // Outside any call, a transaction opened straight on the adapter (as the
      // CLI's paths open theirs) takes none.
      expect(boundsHere()).toBeUndefined();
    } finally {
      servicesDown();
    }
  });
});

describe("a caller's own bounds (withTransactionBounds)", () => {
  afterEach(() => {
    servicesDown();
    vi.restoreAllMocks();
  });

  it("win over the site's, keep 0 as off, and leave the rest to the site", async () => {
    servicesUp({ lockWaitMs: 7_000 });
    const seen = await withTransactionBounds({ idleMs: 0 }, async () =>
      boundsHere()
    );
    expect(seen).toEqual({ idleMs: 0, lockWaitMs: 7_000 });
  });

  it("hold for the Direct API calls and routes opened inside them", async () => {
    servicesUp();
    const direct = boundedSurface({
      async save() {
        return boundsHere();
      },
    });
    const seen = await withTransactionBounds({ idleMs: 0 }, () =>
      direct.save()
    );
    expect(seen).toEqual({
      idleMs: 0,
      lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs,
    });
  });

  it("nest: an inner scope replaces only what it names", async () => {
    servicesUp();
    const seen = await withTransactionBounds({ idleMs: 0 }, () =>
      withTransactionBounds({ lockWaitMs: 2_000 }, async () => boundsHere())
    );
    expect(seen).toEqual({ idleMs: 0, lockWaitMs: 2_000 });
  });

  it("apply before services are up, alone, and with the site's once they are", async () => {
    const seen: unknown[] = [];
    await withTransactionBounds({ idleMs: 5_000, lockWaitMs: 0 }, async () => {
      // A start-up pass: only what the caller named.
      seen.push(boundsHere());
    });
    await withTransactionBoundsDefault(async () => {
      // A cold request: nothing yet, then the site's once its start is done.
      seen.push(boundsHere());
      servicesUp();
      seen.push(boundsHere());
    });
    expect(seen).toEqual([
      { idleMs: 5_000, lockWaitMs: 0 },
      undefined,
      DEFAULT_TRANSACTION_BOUNDS,
    ]);
  });

  // One process serves many requests at once (Fluid compute, a long-lived
  // server): the scope is per async context, so one request's bounds, or
  // its opt-out, never reach another request's transactions.
  it("stay with their own flow when flows overlap", async () => {
    servicesUp();
    const turn = () => new Promise<void>(resolve => setTimeout(resolve, 5));
    const flow = async (
      enter: (work: () => Promise<unknown[]>) => Promise<unknown[]>
    ) =>
      enter(async () => {
        const seen: unknown[] = [];
        for (let step = 0; step < 4; step += 1) {
          await turn();
          seen.push(boundsHere());
        }
        return seen;
      });
    const site = {
      idleMs: DEFAULT_TRANSACTION_BOUNDS.idleMs,
      lockWaitMs: DEFAULT_TRANSACTION_BOUNDS.lockWaitMs,
    };
    const [optedOut, tightened, plain, untouched] = await Promise.all([
      flow(work => withTransactionBounds({ idleMs: 0 }, work)),
      flow(work => withTransactionBounds({ lockWaitMs: 1_000 }, work)),
      flow(work => withTransactionBoundsDefault(work)),
      flow(work => work()),
    ]);
    expect(optedOut).toEqual(Array(4).fill({ ...site, idleMs: 0 }));
    expect(tightened).toEqual(Array(4).fill({ ...site, lockWaitMs: 1_000 }));
    expect(plain).toEqual(Array(4).fill(site));
    // A flow outside every scope, as the CLI's, takes none throughout.
    expect(untouched).toEqual(Array(4).fill(undefined));
  });

  it.each([-1, 1.5, Number.NaN])("refuse %s as a bound", async value => {
    await expect(
      withTransactionBounds({ idleMs: value }, async () => "never")
    ).rejects.toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
});

/**
 * The bounds a transaction opening here would be opened with, read through
 * the adapter's own reader (the one each dialect's transaction start calls),
 * on an adapter with no scope of its own entered.
 */
function boundsHere(): unknown {
  const reader = (
    DrizzleAdapter.prototype as unknown as {
      transactionBounds(this: unknown): unknown;
    }
  ).transactionBounds;
  return reader.call({ boundsScope: { getStore: () => undefined } });
}

const registration = globalThis as unknown as {
  __nextly_isRegistered?: boolean;
};
let registeredBefore: boolean | undefined;

/** Services registered, with `siteBounds` as the site's setting. */
function servicesUp(siteBounds?: { idleMs?: number; lockWaitMs?: number }) {
  container.registerSingleton("config", () => ({
    db: { transactionBounds: siteBounds },
  }));
  registeredBefore = registration.__nextly_isRegistered;
  registration.__nextly_isRegistered = true;
}

/** Back to no services, as before the case. */
function servicesDown() {
  registration.__nextly_isRegistered = registeredBefore;
  container.clear();
}
