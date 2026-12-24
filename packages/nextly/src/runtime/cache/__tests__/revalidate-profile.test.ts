/**
 * A revalidate profile nextly's cache handlers cannot honour, such as
 * `revalidateTag(tag, "max")`: the tags still expire at once, as every expiry
 * does here, and the first such call in a process logs one line saying so.
 * Later calls, from either handler or from another copy of the modules, log
 * nothing more, and an immediate expiry never logs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
import { publishTagExpiryLedger } from "../tag-expiry-view";
import useCacheHandler from "../use-cache-handler";

const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);

/** What Next.js passes for `revalidateTag(tag, "max")`: a year, in seconds. */
const MAX = { expire: 31_536_000 };

const PROFILE_KIND = "cache-tag-profile-immediate";

const warn = vi.fn();
const ignore = () => undefined;

/** The profile lines logged so far. */
const profileLines = () =>
  warn.mock.calls.filter(
    ([payload]) => (payload as { kind?: unknown }).kind === PROFILE_KIND
  );

const useCacheEntry = (tags: string[]) => ({
  value: new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("cached"));
      controller.close();
    },
  }),
  tags,
  stale: 0,
  timestamp: Date.now(),
  expire: 3600,
  revalidate: 900,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  warn.mockReset();
  setNextlyLogger({ warn, error: ignore, info: ignore, debug: ignore });
  // A fresh process for each case: the view, the stores and the notice live
  // on `globalThis`, shared by every module copy on purpose.
  for (const key of [
    "__nextly_tag_expiry_view",
    "__nextly_cache_entries",
    "__nextly_cache_reads",
    "__nextly_cache_reads_overflowed_at",
    "__nextly_cache_profile_noticed",
  ]) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  publishTagExpiryLedger(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setNextlyLogger(undefined);
});

describe("a revalidate profile the cache handlers cannot honour", () => {
  it("is logged once per process, however many calls and handlers carry one", async () => {
    const incremental = new IncrementalHandler();
    await useCacheHandler.updateTags(["posts"], MAX);
    await incremental.revalidateTag(["posts"], MAX);
    await useCacheHandler.updateTags(["pages"], { expire: 60 });
    await incremental.revalidateTag("pages", { expire: 60 });

    expect(profileLines()).toHaveLength(1);
    expect(profileLines()[0][0]).toMatchObject({
      kind: PROFILE_KIND,
      tags: ["posts"],
      expireSeconds: MAX.expire,
      docs: expect.stringContaining("/docs/guides/isr-caching"),
    });
  });

  it("is not logged for an immediate expiry", async () => {
    const incremental = new IncrementalHandler();
    await useCacheHandler.updateTags(["posts"]);
    await useCacheHandler.updateTags(["posts"], { expire: 0 });
    await useCacheHandler.updateTags(["posts"], {});
    await incremental.revalidateTag(["posts"]);
    await incremental.revalidateTag(["posts"], { expire: 0 });

    expect(profileLines()).toHaveLength(0);
  });

  it("stays quiet in another copy of the modules once one copy has logged it", async () => {
    await useCacheHandler.updateTags(["posts"], MAX);
    expect(profileLines()).toHaveLength(1);

    // Next.js loads a handler from its file path, outside the app's bundle,
    // so one process can hold two copies of these modules. The fresh copy
    // has its own logger module, writing to the console by default.
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(ignore);
    vi.resetModules();
    const fresh = (await import("../use-cache-handler")).default;
    await fresh.updateTags(["posts"], MAX);

    expect(profileLines()).toHaveLength(1);
    expect(
      consoleWarn.mock.calls.filter(([line]) =>
        String(line).includes(PROFILE_KIND)
      )
    ).toHaveLength(0);
  });

  it("still expires a use cache entry at once", async () => {
    await useCacheHandler.set("k", Promise.resolve(useCacheEntry(["posts"])));
    expect(await useCacheHandler.get("k", [])).toBeDefined();

    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], MAX);
    expect(await useCacheHandler.get("k", [])).toBeUndefined();
    expect(await useCacheHandler.getExpiration(["posts"])).toBeGreaterThan(0);
  });

  it("still expires an incremental entry at once", async () => {
    const incremental = new IncrementalHandler();
    await incremental.set(
      "k",
      { kind: "FETCH", data: { n: 1 } },
      { tags: ["posts"] }
    );
    expect(await incremental.get("k")).not.toBeNull();

    vi.advanceTimersByTime(1);
    await incremental.revalidateTag(["posts"], MAX);
    expect(await incremental.get("k")).toBeNull();
  });
});
