/**
 * The one revalidate profile path that still expires at once: an
 * `unstable_cache` read with no revalidate time (`revalidate: false`, stored
 * by Next.js as 0xfffffffe seconds), which Next.js judges stale by its age
 * alone and so cannot serve stale. Under a stale mark such a read is refused,
 * and the first such refusal in a process logs one line saying so. Later
 * ones, from another copy of the modules too, log nothing more. A profile the
 * handlers honour, a cached fetch with a revalidate time, and an immediate
 * expiry log nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
import { publishTagExpiryLedger } from "../tag-expiry-view";
import useCacheHandler from "../use-cache-handler";

import {
  cachedFetch,
  fetchRead,
  MAX,
  memoryLedger,
  memoryStaleMarks,
  resetCacheState,
  useCacheFill,
  useCacheRead,
} from "./stale-marks-fixtures";

const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);

/** What Next.js stores for `unstable_cache(fn, keys, { revalidate: false })`. */
const NO_REVALIDATE = 0xfffffffe;

const PROFILE_KIND = "cache-tag-profile-immediate";

const warn = vi.fn();
const ignore = () => undefined;

/** The profile lines logged so far. */
const profileLines = () =>
  warn.mock.calls.filter(
    ([payload]) => (payload as { kind?: unknown }).kind === PROFILE_KIND
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  warn.mockReset();
  setNextlyLogger({ warn, error: ignore, info: ignore, debug: ignore });
  resetCacheState();
  publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
});
afterEach(() => {
  publishTagExpiryLedger(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  setNextlyLogger(undefined);
});

/** An `unstable_cache` read with no revalidate time, stored under `tags`. */
const fillWithoutRevalidate = (key: string, tags: string[]) =>
  new IncrementalHandler().set(key, cachedFetch(NO_REVALIDATE), { tags });

describe("an unstable_cache read with no revalidate time under a stale mark", () => {
  it("is refused, and logged once per process, however many reads and marks", async () => {
    await fillWithoutRevalidate("a", ["posts"]);
    await fillWithoutRevalidate("b", ["pages"]);
    vi.advanceTimersByTime(1);
    await new IncrementalHandler().revalidateTag(["posts", "pages"], MAX);

    expect(await fetchRead("a", NO_REVALIDATE)).toBe("miss");
    expect(await fetchRead("b", NO_REVALIDATE)).toBe("miss");
    expect(profileLines()).toHaveLength(1);
    expect(profileLines()[0][0]).toMatchObject({
      kind: PROFILE_KIND,
      tags: ["posts"],
      docs: expect.stringContaining("/docs/guides/isr-caching"),
    });
  });

  it("stays quiet in another copy of the modules once one copy has logged it", async () => {
    await fillWithoutRevalidate("a", ["posts"]);
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], MAX);
    expect(await fetchRead("a", NO_REVALIDATE)).toBe("miss");
    expect(profileLines()).toHaveLength(1);

    // Next.js loads a handler from its file path, outside the app's bundle,
    // so one process can hold two copies of these modules. The fresh copy
    // has its own logger module, writing to the console by default.
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(ignore);
    vi.resetModules();
    const Fresh = (await import("../incremental-cache-handler")).default;
    await new Fresh().set("b", cachedFetch(NO_REVALIDATE), { tags: ["posts"] });
    vi.advanceTimersByTime(1);
    await new Fresh().revalidateTag(["posts"], MAX);
    expect(
      await new Fresh().get("b", { kind: "FETCH", revalidate: NO_REVALIDATE })
    ).toBeNull();

    expect(profileLines()).toHaveLength(1);
    expect(
      consoleWarn.mock.calls.filter(([line]) =>
        String(line).includes(PROFILE_KIND)
      )
    ).toHaveLength(0);
  });
});

describe("what logs nothing", () => {
  it("a profile on a use cache entry, which is served stale", async () => {
    await useCacheHandler.set(
      "k",
      Promise.resolve(useCacheFill("cached", ["posts"]))
    );
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], MAX);

    expect(await useCacheRead("k")).toBe("stale");
    expect(profileLines()).toHaveLength(0);
  });

  it("a profile on a cached fetch with a revalidate time, which is served stale", async () => {
    await new IncrementalHandler().set("k", cachedFetch(), { tags: ["posts"] });
    vi.advanceTimersByTime(1);
    await new IncrementalHandler().revalidateTag("posts", MAX);

    expect(await fetchRead("k")).toBe("stale");
    expect(profileLines()).toHaveLength(0);
  });

  it("an immediate expiry, which refuses the read as it always has", async () => {
    await fillWithoutRevalidate("k", ["posts"]);
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"]);
    await new IncrementalHandler().revalidateTag(["posts"], { expire: 0 });

    expect(await fetchRead("k", NO_REVALIDATE)).toBe("miss");
    expect(profileLines()).toHaveLength(0);
  });
});
