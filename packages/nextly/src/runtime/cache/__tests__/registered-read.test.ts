/**
 * Reads through the app's `"use cache"` function under Cache Components.
 *
 * `cachedRead` here stands in for the app's function: like the real one it
 * receives only the key, the tags and the lifetime, and reaches the reader
 * through `runRegisteredRead(key)`, holding one result per key as a cache would.
 *
 * Timers are faked so the deferred-fill window can be walked through, and each
 * test ends by running out the removals it left pending, so no reader carries
 * over into the next test.
 */
import { createDatabaseError } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isNextlyUnavailable } from "../../../errors/unavailable";
import * as logger from "../../../observability/logger";
import { applyCache, type UnstableCache } from "../cached-find";
import {
  type CachedRead,
  cachedReadRegistered,
  DEFERRED_FILL_WINDOW_MS,
  readThroughRegistered,
  recordCacheComponents,
  registerCachedRead,
  runRegisteredRead,
  setCachedRead,
} from "../registered-read";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  setCachedRead(undefined);
  recordCacheComponents(false);
  vi.restoreAllMocks();
});

/** A deferred value, to hold a cached body open until a test releases it. */
function deferred(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
}

describe("readThroughRegistered", () => {
  it("runs the registered reader inside the cached function, by key alone", async () => {
    const seen: unknown[][] = [];
    const cachedRead: CachedRead = async (key, tags, revalidate) => {
      seen.push([key, tags, revalidate]);
      return runRegisteredRead(key);
    };
    const result = await readThroughRegistered(
      cachedRead,
      '["posts","a"]',
      async () => ({ title: "A" }),
      ["nextly:posts"],
      false
    );
    expect(result).toEqual({ title: "A" });
    expect(seen).toEqual([['["posts","a"]', ["nextly:posts"], false]]);
  });

  it("keeps a key's reader while any request still holds it", async () => {
    // The first request's cached function waits; the second finishes first.
    // The first must still find a reader when its body runs, without falling
    // back to an uncached read.
    const warn = vi.fn();
    vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
      error: vi.fn(),
      warn,
      info: vi.fn(),
      debug: vi.fn(),
    } as never);
    const gate = deferred();
    let calls = 0;
    const cachedRead: CachedRead = async key => {
      calls++;
      if (calls === 1) await gate.promise;
      return runRegisteredRead(key);
    };
    const first = readThroughRegistered(
      cachedRead,
      "k",
      async () => "first",
      [],
      false
    );
    const second = readThroughRegistered(
      cachedRead,
      "k",
      async () => "second",
      [],
      false
    );
    // Either reader answers the key; the point is that the first one finds one.
    expect(await second).toBeTypeOf("string");
    gate.release();
    expect(await first).toBeTypeOf("string");
    expect(warn).not.toHaveBeenCalled();
    // Once both are done and the deferred-fill window has passed, the key is released.
    await vi.advanceTimersByTimeAsync(DEFERRED_FILL_WINDOW_MS);
    await expect(runRegisteredRead("k")).rejects.toThrow();
  });

  it("lets a stale entry's background fill, run after the call returned, find the reader", async () => {
    // As Next.js does past `revalidate`: the stale value is served, and the
    // entry is regenerated in the background once the call has returned.
    const store = new Map<string, unknown>();
    const fills: Promise<void>[] = [];
    const cachedRead: CachedRead = async key => {
      if (store.has(key)) {
        const stale = store.get(key);
        fills.push(
          new Promise<void>(resolve => setTimeout(resolve, 1000)).then(
            async () => {
              store.set(key, await runRegisteredRead(key));
            }
          )
        );
        return stale;
      }
      const value = await runRegisteredRead(key);
      store.set(key, value);
      return value;
    };
    let version = 1;
    const read = () =>
      readThroughRegistered(
        cachedRead,
        "stale",
        async () => `v${version}`,
        [],
        60
      );
    expect(await read()).toBe("v1");
    version = 2;
    // Served stale, with the fill still to come.
    expect(await read()).toBe("v1");
    await vi.advanceTimersByTimeAsync(1000);
    await expect(fills[0]).resolves.toBeUndefined();
    // The next read gets what the background fill wrote.
    expect(await read()).toBe("v2");
    // That read was past `revalidate` too: its own fill finishes inside the test.
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(fills);
  });

  it("removes a reader once the window passes with nothing holding it, and a new read restarts it", async () => {
    const cachedRead: CachedRead = async key => runRegisteredRead(key);
    const read = () =>
      readThroughRegistered(cachedRead, "w", async () => "w", [], false);
    await read();
    await vi.advanceTimersByTimeAsync(DEFERRED_FILL_WINDOW_MS - 1);
    await expect(runRegisteredRead("w")).resolves.toBe("w");
    // A read just before the end starts the window afresh, so the first
    // window's end does not remove the reader the new read left.
    await read();
    await vi.advanceTimersByTimeAsync(1);
    await expect(runRegisteredRead("w")).resolves.toBe("w");
    await vi.advanceTimersByTimeAsync(DEFERRED_FILL_WINDOW_MS);
    await expect(runRegisteredRead("w")).rejects.toThrow();
  });

  it("reads directly, and says so, when the cached function finds no reader", async () => {
    const warn = vi.fn();
    vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
      error: vi.fn(),
      warn,
      info: vi.fn(),
      debug: vi.fn(),
    } as never);
    // A cached function that asks for a key nobody registered.
    const cachedRead: CachedRead = async () => runRegisteredRead("other");
    const result = await readThroughRegistered(
      cachedRead,
      "k",
      async () => "direct",
      [],
      false
    );
    expect(result).toBe("direct");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "cached-read-unregistered" })
    );
  });

  // Outside a cached function the error itself arrives; in development a copy that keeps its text.
  it.each<[string, (error: Error & { digest?: string }) => unknown]>([
    ["the error itself", error => error],
    [
      "development's copy of it",
      error =>
        Object.assign(new Error(error.message), { digest: error.digest }),
    ],
  ])("reads directly where %s arrives", async (_what, arriving) => {
    vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    } as never);
    const cachedRead: CachedRead = async () => {
      try {
        return await runRegisteredRead("other");
      } catch (error) {
        throw arriving(error as Error);
      }
    };
    await expect(
      readThroughRegistered(cachedRead, "k", async () => "direct", [], false)
    ).resolves.toBe("direct");
  });

  it("lets any other failure of the cached function through", async () => {
    const boom = new Error("cache handler down");
    const cachedRead: CachedRead = async () => {
      throw boom;
    };
    await expect(
      readThroughRegistered(cachedRead, "k", async () => "x", [], false)
    ).rejects.toBe(boom);
  });
});

describe("an outage inside a cached read", () => {
  /** The app's function as production runs it: an error comes out as a copy with its digest. */
  let hashes = 0;
  const masking: CachedRead = async key => {
    try {
      return await runRegisteredRead(key);
    } catch (error) {
      const thrown = error as { digest?: string };
      // Next.js's handler writes its own digest on an error that has none.
      thrown.digest ??= String(++hashes);
      throw Object.assign(
        new Error("An error occurred in the Server Components render."),
        { digest: thrown.digest }
      );
    }
  };
  const lost = () =>
    createDatabaseError({ kind: "connection", message: "lost" });
  const failing = (key: string, error: () => unknown) => (): Promise<unknown> =>
    readThroughRegistered(
      masking,
      key,
      async () => {
        throw error();
      },
      [],
      false
    );

  it("is still one to the caller", async () => {
    const error = await failing("k", lost)().catch((e: unknown) => e);
    expect(isNextlyUnavailable(error)).toBe(true);
  });

  it("is still one through a read inside a read", async () => {
    const error = await readThroughRegistered(
      masking,
      "outer",
      failing("inner", lost),
      [],
      false
    ).catch((e: unknown) => e);
    expect(isNextlyUnavailable(error)).toBe(true);
  });

  it("is still one where another cached function gave the error its digest first", async () => {
    const seen = Object.assign(lost(), { digest: "2320114632" });
    const error = await failing("k", () => seen)().catch((e: unknown) => e);
    expect(isNextlyUnavailable(error)).toBe(true);
    expect(seen.digest).toBe("2320114632");
  });

  it("is still one where the reader throws before it returns a promise", async () => {
    const error = await readThroughRegistered(
      masking,
      "k",
      () => {
        throw lost();
      },
      [],
      false
    ).catch((e: unknown) => e);
    expect(isNextlyUnavailable(error)).toBe(true);
  });

  it("is told apart from a bug, which comes out as it would without us", async () => {
    const error = await failing("k", () => new TypeError("bug"))().catch(
      (e: unknown) => e
    );
    expect(isNextlyUnavailable(error)).toBe(false);
    expect((error as { digest: string }).digest).toMatch(/^\d+$/);
  });

  it("reads directly when the cached function found no reader, though its error is a copy", async () => {
    vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    } as never);
    await expect(
      readThroughRegistered(
        () => masking("nobody's", [], false),
        "k",
        async () => "direct",
        [],
        false
      )
    ).resolves.toBe("direct");
  });
});

describe("applyCache under Cache Components", () => {
  const unused: UnstableCache = () => () => {
    throw new Error("unstable_cache must not be used");
  };

  it("reads through the registered cached function, with the read's key and tags", async () => {
    const seen: unknown[][] = [];
    setCachedRead(async (key, tags, revalidate) => {
      seen.push([key, tags, revalidate]);
      return runRegisteredRead(key);
    });
    const result = await applyCache(unused, async () => ({ id: "x" }), {
      tags: ["nextly:posts"],
      keyParts: ["posts", "x"],
      revalidate: 60,
    });
    expect(result).toEqual({ id: "x" });
    // The read's own key parts, then the part naming the shape it holds.
    expect(seen).toEqual([
      ['["posts","x","nextly:kept-v2"]', ["nextly:posts"], 60],
    ]);
  });

  it("stays on unstable_cache when no cached function is registered", async () => {
    const used: string[][] = [];
    const recording: UnstableCache = (cb, keyParts) => {
      used.push(keyParts);
      return cb;
    };
    await applyCache(recording, async () => ({ id: "y" }), {
      tags: ["nextly:posts"],
      keyParts: ["posts", "y"],
    });
    expect(used).toEqual([["posts", "y", "nextly:kept-v2"]]);
  });

  // Next.js's two refusals of a `"use cache"` call with no App Router scope:
  // a plain Error for no WorkStore, an InvariantError for no WorkUnitStore.
  it.each([
    '"use cache" cannot be used outside of App Router. Expected a WorkStore.',
    'Invariant: "use cache" cannot be used outside of App Router. Expected a WorkUnitStore. This is a bug in Next.js.',
  ])(
    "reads directly, and quietly, outside an App Router scope: %s",
    async message => {
      const warn = vi.fn();
      vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
        error: vi.fn(),
        warn,
        info: vi.fn(),
        debug: vi.fn(),
      } as never);
      setCachedRead(async () => {
        throw new Error(message);
      });
      const result = await applyCache(unused, async () => ({ id: "job" }), {
        tags: ["nextly:posts"],
        keyParts: ["posts", "job"],
      });
      expect(result).toEqual({ id: "job" });
      expect(warn).not.toHaveBeenCalled();
    }
  );
});

describe("Cache Components with no cached-read function registered", () => {
  const passthrough: UnstableCache = cb => cb;
  const read = () =>
    applyCache(passthrough, async () => ({ id: "x" }), {
      tags: ["nextly:posts"],
      keyParts: ["posts", "x"],
    });
  function spyWarn() {
    const warn = vi.fn();
    vi.spyOn(logger, "getNextlyLogger").mockReturnValue({
      error: vi.fn(),
      warn,
      info: vi.fn(),
      debug: vi.fn(),
    } as never);
    return warn;
  }

  it("says so once, naming the file and the docs, and still reads", async () => {
    const warn = spyWarn();
    recordCacheComponents(true);
    await expect(read()).resolves.toEqual({ id: "x" });
    await read();
    expect(warn).toHaveBeenCalledTimes(1);
    const [entry] = warn.mock.calls[0] as [{ kind: string; message: string }];
    expect(entry.kind).toBe("cached-read-missing");
    expect(entry.message).toContain("src/nextly/cached-read.ts");
    expect(entry.message).toContain("isr-caching#cache-components");
  });

  it("says nothing once a cached-read function is registered", async () => {
    const warn = spyWarn();
    recordCacheComponents(true);
    registerCachedRead(async key => runRegisteredRead(key), "true");
    await read();
    expect(warn).not.toHaveBeenCalled();
  });

  it("says nothing with Cache Components off", async () => {
    const warn = spyWarn();
    recordCacheComponents(false);
    await read();
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses a registered function only when the value says Cache Components is on", async () => {
    registerCachedRead(async () => {
      throw new Error("must not be used with Cache Components off");
    }, undefined);
    await expect(read()).resolves.toEqual({ id: "x" });
  });
});

describe("cachedReadRegistered", () => {
  // What a component asks before it reads under Cache Components: it must say
  // yes exactly when `cachedFind` would read through the app's function.
  const cachedRead: CachedRead = async key => runRegisteredRead(key);

  it("says no before the app registers a function", () => {
    expect(cachedReadRegistered()).toBe(false);
  });

  it("says yes once the app registers one under Cache Components", () => {
    registerCachedRead(cachedRead, "true");
    expect(cachedReadRegistered()).toBe(true);
  });

  it("says no where the app's build has Cache Components off", () => {
    // The app's file registers itself either way; with the value off, nextly
    // keeps `unstable_cache`, and so must the answer.
    registerCachedRead(cachedRead, undefined);
    expect(cachedReadRegistered()).toBe(false);
  });

  it("says no once the function is forgotten", () => {
    registerCachedRead(cachedRead, true);
    setCachedRead(undefined);
    expect(cachedReadRegistered()).toBe(false);
  });
});
