/**
 * The empty shell of a route that waits for its address, after a write expired
 * a read it holds only for its resumption: it is served without that read, so
 * Next.js, which refuses to draw an empty shell outside a build, is not asked
 * to, and no old text comes out of it. Written and read here by the installed
 * Next.js's own functions, so its format is not this test's idea of it.
 */
import {
  getDynamicHTMLPostponedState,
  parsePostponedState,
} from "next/dist/server/app-render/postponed-state.js";
import { createPrerenderResumeDataCache } from "next/dist/server/resume-data-cache/resume-data-cache.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  setNextlyLogger,
  type NextlyLogger,
} from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
import { withoutExpiredReads } from "../resume-data-tags";
import { LEDGER_RETENTION_MS } from "../tag-expiry-ledger";
import {
  expireTags,
  publishTagExpiryLedger,
  TAG_LOOKUP_TTL_MS,
} from "../tag-expiry-view";

import {
  MAX,
  memoryLedger,
  memoryStaleMarks,
  resetCacheState,
} from "./stale-marks-fixtures";

const T0 = Date.UTC(2026, 11, 30, 3, 0, 0);
const KEY = "/blog/[slug]";
const ctx = { kind: "APP_PAGE" as const };

/**
 * Next.js's `DynamicHTMLPreludeState`. TypeScript lets a file that is compiled
 * on its own name no member of a constant enum, so the two values stand here.
 */
type PreludeState = Parameters<typeof getDynamicHTMLPostponedState>[1];
const EMPTY_PRELUDE = 0 as PreludeState;
const FULL_PRELUDE = 1 as PreludeState;

/** How long a read may be used, in seconds, as `cacheLife` states it. */
interface Life {
  revalidate?: number;
  expire?: number;
}

/** A cached function's read, as a prerender of the installed Next.js keeps it. */
const read = (
  text: string,
  tags: string[],
  { revalidate = 31_536_000, expire = 31_536_000 }: Life = {}
) =>
  Promise.resolve({
    entry: {
      value: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      }),
      tags,
      stale: 300,
      timestamp: T0,
      expire,
      revalidate,
    },
    hasExplicitRevalidate: true,
    hasExplicitExpire: true,
    readRootParamNames: undefined,
  });

interface ShellOptions {
  reads?: Record<string, [text: string, tags: string[], life?: Life]>;
  /** Reads by `unstable_cache` or a cached `fetch`, by key: their bodies. */
  fetches?: Record<string, string>;
  compressed?: boolean;
  html?: string;
  tags?: string;
}

/** A route's stored shell, its postponed state written by Next.js. */
async function shell({
  reads = {},
  fetches = {},
  compressed = true,
  html = "",
  tags = "_N_T_/blog/[slug]/page",
}: ShellOptions) {
  const held = createPrerenderResumeDataCache();
  for (const [key, [text, named, life]] of Object.entries(reads)) {
    held.cache.set(key, read(text, named, life) as never);
  }
  for (const [key, body] of Object.entries(fetches)) {
    // As `unstable_cache` keeps one: its tags are told to the cache alone.
    held.fetch.set(key, {
      kind: "FETCH",
      data: { headers: {}, body, status: 200, url: "" },
      revalidate: 31_536_000,
    } as never);
  }
  held.encryptedBoundArgs.set("action", "bound");
  const postponed = await getDynamicHTMLPostponedState(
    // The length before the state counts what this string's `length` does.
    { title: "Größe 字 😀" } as never,
    html === "" ? EMPTY_PRELUDE : FULL_PRELUDE,
    new Map([["slug", ["%%drp:slug:1%%", "d"]]]) as never,
    held,
    true,
    undefined,
    !compressed
  );
  return {
    kind: "APP_PAGE",
    html,
    status: 200,
    headers: { "x-next-cache-tags": tags },
    postponed,
  };
}

/** What Next.js resumes a page with from a stored shell: its reads' texts, by key. */
async function resumed(value: unknown, compressed = true) {
  const { postponed } = value as { postponed: string };
  const state = parsePostponedState(postponed, undefined, !compressed);
  const { cache, fetch, encryptedBoundArgs } = state.renderResumeDataCache;
  const texts: Record<string, string> = {};
  for (const [key, entry] of cache) {
    const found = (await entry) as { entry: { value: ReadableStream } };
    texts[key] = await new Response(found.entry.value).text();
  }
  return {
    texts,
    fetches: [...fetch.keys()],
    bound: [...encryptedBoundArgs.keys()],
    // The state itself, not only its reads: it still resumes the same shell.
    data: (state as { data?: unknown }).data,
  };
}

const get = async (key = KEY) =>
  (await new IncrementalHandler().get(key, ctx)) as {
    value: unknown;
  } | null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0);
  resetCacheState();
  publishTagExpiryLedger(memoryLedger().ledger);
});

afterEach(() => {
  vi.useRealTimers();
  setNextlyLogger(undefined);
  resetCacheState();
});

const TWO = {
  post: ["The old text", ["posts"]] as [string, string[]],
  menu: ["Home", ["menus"]] as [string, string[]],
};

describe("an empty shell whose stored read expired", () => {
  it.each([true, false])(
    "is served without that read and with everything else (compressed: %s)",
    async compressed => {
      const stored = await shell({
        reads: { ...TWO, plain: ["No tag", []] },
        compressed,
      });
      await new IncrementalHandler().set(KEY, stored);
      const before = await resumed(stored, compressed);
      expect(before.texts).toEqual({
        post: "The old text",
        menu: "Home",
        plain: "No tag",
      });
      vi.advanceTimersByTime(1);
      await expireTags(["posts"]);

      const answer = await get();
      expect(answer).not.toBeNull();
      expect(await resumed(answer?.value, compressed)).toEqual({
        texts: { menu: "Home", plain: "No tag" },
        fetches: [],
        bound: ["action"],
        data: before.data,
      });
      // Only the state changed.
      expect({ ...(answer?.value as object), postponed: "" }).toEqual({
        ...stored,
        postponed: "",
      });
    }
  );

  it("holds no read whose tags Next.js doesn't keep with it, from the start", async () => {
    // Nothing says which write expires one, and Next.js would show it for good.
    const stored = await shell({ reads: TWO, fetches: { titles: "Old" } });
    expect((await resumed(stored)).fetches).toEqual(["titles"]);
    await new IncrementalHandler().set(KEY, stored);
    const answer = await resumed((await get())?.value);
    expect(answer.fetches).toEqual([]);
    expect(answer.texts).toEqual({ post: "The old text", menu: "Home" });
  });

  it("outlives the time an expiry is kept for, without the reads that may have expired", async () => {
    await new IncrementalHandler().set(
      KEY,
      await shell({ reads: { ...TWO, plain: ["No tag", []] } })
    );
    vi.advanceTimersByTime(LEDGER_RETENTION_MS + 1);
    const answer = await get();
    expect((await resumed(answer?.value)).texts).toEqual({ plain: "No tag" });
    // Every visit after it as well, which takes nothing apart again.
    expect((await get())?.value).toBe(answer?.value);
  });

  it.each([
    ["its revalidate time", 60, { revalidate: 60, expire: 3600 }],
    ["its expire time, the shorter", 600, { revalidate: 3600, expire: 600 }],
    // As the default lifetime is: no expire, which JSON writes as null.
    ["its revalidate time alone", 60, { revalidate: 60, expire: Infinity }],
  ])(
    "loses a read once %s has passed, with no tag and no write",
    async (_name, seconds, life) => {
      // Next.js shows a stored read however old it is.
      await new IncrementalHandler().set(
        KEY,
        await shell({ reads: { rate: ["1.10", [], life], ...TWO } })
      );
      vi.advanceTimersByTime((seconds - 1) * 1000);
      expect((await resumed((await get())?.value)).texts).toHaveProperty(
        "rate"
      );
      vi.advanceTimersByTime(1_000);
      const answer = await get();
      expect((await resumed(answer?.value)).texts).toEqual({
        post: "The old text",
        menu: "Home",
      });
      expect((await get())?.value).toBe(answer?.value);
    }
  );

  it("loses a read made of another one whose tag alone expired", async () => {
    // Next.js gives an outer read the tags of every read made inside it.
    await new IncrementalHandler().set(
      KEY,
      await shell({ reads: { page: ["Written by Ada", ["page", "authors"]] } })
    );
    vi.advanceTimersByTime(1);
    await expireTags(["authors"]);
    expect((await resumed((await get())?.value)).texts).toEqual({});
  });

  it("is served without a read another instance's write expired, once the ledger is asked again", async () => {
    const { ledger, recordElsewhere } = memoryLedger();
    publishTagExpiryLedger(ledger);
    await new IncrementalHandler().set(KEY, await shell({ reads: TWO }));
    vi.advanceTimersByTime(1);
    expect((await resumed((await get())?.value)).texts).toHaveProperty("post");
    recordElsewhere("posts");
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect((await resumed((await get())?.value)).texts).toEqual({
      menu: "Home",
    });
  });

  it("is served without a read a revalidate profile marked stale, as fresh as before", async () => {
    // Drawn again in the background, as a stale page is, it would be refused.
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    const handler = new IncrementalHandler();
    await handler.set(KEY, await shell({ reads: TWO }));
    const kept = (await handler.get(KEY, ctx))?.lastModified;
    vi.advanceTimersByTime(1);
    await handler.revalidateTag("posts", MAX);
    // Marked, not expired: the read is stale, and could still have been served.
    expect([...marks.rows.keys()]).toEqual(["posts"]);

    const answer = await handler.get(KEY, ctx);
    expect((await resumed(answer?.value)).texts).toEqual({ menu: "Home" });
    // Not dated back, which is how a stale page is handed over.
    expect(answer?.lastModified).toBe(kept);
  });

  it("is taken apart once, and again when another of its reads expires", async () => {
    await new IncrementalHandler().set(KEY, await shell({ reads: TWO }));
    vi.advanceTimersByTime(1);
    await expireTags(["posts"]);
    const first = await get();
    // The very value, so nothing was unpacked again for the second visit.
    expect((await get())?.value).toBe(first?.value);
    await expireTags(["menus"]);
    expect((await resumed((await get())?.value)).texts).toEqual({});
  });

  it("never replaces a shell made anew while the old one was judged", async () => {
    const { ledger, recordElsewhere } = memoryLedger();
    let answer: () => void = () => undefined;
    const asked = new Promise<void>(resolve => {
      answer = resolve;
    });
    await new IncrementalHandler().set(KEY, await shell({ reads: TWO }));
    vi.advanceTimersByTime(1);
    recordElsewhere("posts");
    vi.advanceTimersByTime(1);
    publishTagExpiryLedger({
      ...ledger,
      expiriesOf: async tags => {
        await asked;
        return ledger.expiriesOf(tags);
      },
    });
    const judging = get();
    vi.advanceTimersByTime(1);
    const anew = await shell({ reads: { post: ["The new text", ["posts"]] } });
    await new IncrementalHandler().set(KEY, anew);
    answer();
    expect((await resumed((await judging)?.value)).texts).toEqual({
      menu: "Home",
    });
    expect((await resumed((await get())?.value)).texts).toEqual({
      post: "The new text",
    });
  });
});

describe("an empty shell that can't be served so", () => {
  it("is refused past the time an expiry is kept for when its own tags name content", async () => {
    await new IncrementalHandler().set(
      KEY,
      await shell({ tags: "_N_T_/blog/[slug]/page,site-code" })
    );
    // A fill no read began is dated a minute back.
    vi.advanceTimersByTime(LEDGER_RETENTION_MS - 120_000);
    expect(await get()).not.toBeNull();
    vi.advanceTimersByTime(120_000);
    expect(await get()).toBeNull();
  });

  it("is refused when a tag of its own expired", async () => {
    await new IncrementalHandler().set(
      KEY,
      await shell({ reads: TWO, tags: "_N_T_/blog/[slug]/page,site-code" })
    );
    vi.advanceTimersByTime(1);
    await expireTags(["site-code"]);
    expect(await get()).toBeNull();
  });

  it("is refused, and said so once, when its reads can't be taken out", async () => {
    const logger: NextlyLogger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    setNextlyLogger(logger);
    const names = async (key: string) => {
      const stored = await shell({ reads: TWO });
      await new IncrementalHandler().set(key, stored);
      // Readable when it was stored, and not when it is judged.
      stored.postponed = `${stored.postponed.slice(0, -40)}%`;
    };
    await names("/a");
    await names("/b");
    vi.advanceTimersByTime(1);
    await expireTags(["posts"]);
    expect(await get("/a")).toBeNull();
    expect(await get("/b")).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "resume-data-not-rewritten" })
    );
  });
});

describe("an empty shell past the time an expiry is kept for", () => {
  it("is refused once its path was revalidated, as the ledger still says", async () => {
    await new IncrementalHandler().set(KEY, await shell({ reads: TWO }));
    vi.advanceTimersByTime(LEDGER_RETENTION_MS + 1);
    expect(await get()).not.toBeNull();
    await expireTags(["_N_T_/blog/[slug]/page"]);
    expect(await get()).toBeNull();
  });

  it("is refused when the reads it holds can't be read", async () => {
    const stored = await shell({ reads: TWO });
    const unknown = { ...stored, postponed: stored.postponed.slice(0, -40) };
    expect(() => withoutExpiredReads(unknown, () => false, T0)).toThrow();
    await new IncrementalHandler().set(KEY, unknown);
    // Judged by its own tags while an expiry of them would be known.
    expect((await get())?.value).toEqual(unknown);
    vi.advanceTimersByTime(LEDGER_RETENTION_MS + 1);
    expect(await get()).toBeNull();
  });
});

describe("a shell with content of its own", () => {
  it("is refused when a read it holds expired, since Next.js can draw it again", async () => {
    await new IncrementalHandler().set(
      KEY,
      await shell({ reads: TWO, html: "<p>Loading</p>" })
    );
    vi.advanceTimersByTime(1);
    await expireTags(["posts"]);
    expect(await get()).toBeNull();
  });
});
