/**
 * A media list read started ahead of the screen that shows it.
 *
 * Media's route starts its first page while the screen's code loads; the
 * screen's own read of the same address then takes that answer, once,
 * instead of asking again. Whatever goes wrong with the early read, the
 * screen still gets its list: a failed, stale or different read is asked
 * for afresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authFetch = vi.hoisted(() => vi.fn());

vi.mock("../../lib/api/refreshInterceptor", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../lib/api/refreshInterceptor")>();
  return { ...actual, authFetch };
});

type MediaApi = typeof import("../mediaApi");

/** The module afresh, so no early read or noted answer carries between cases. */
async function freshApi(): Promise<MediaApi> {
  vi.resetModules();
  return import("../mediaApi");
}

const FIRST_PAGE = {
  page: 1,
  limit: 24,
  folderId: null,
  sortBy: "uploadedAt",
  sortOrder: "desc",
} as const;
const FIRST_PAGE_ADDRESS =
  "/admin/api/media?page=1&limit=24&sortBy=uploadedAt&sortOrder=desc";

/** A list answer naming `id`, so each request's answer can be told apart. */
function listOf(id: string): Response {
  return new Response(
    JSON.stringify({
      items: [{ id }],
      meta: {
        total: 1,
        page: 1,
        limit: 24,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

/** Answers each request in turn with the next of `ids`. */
function answering(...ids: string[]): void {
  let next = 0;
  authFetch.mockImplementation(() => {
    const id = ids[next] ?? "extra";
    next += 1;
    return Promise.resolve(listOf(id));
  });
}

const asked = (): string[] => authFetch.mock.calls.map(call => call[0]);

beforeEach(() => {
  authFetch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an early media list read", () => {
  it("is taken by the screen's read of the same address, once", async () => {
    const api = await freshApi();
    answering("early", "later");
    api.startMediaListRead(FIRST_PAGE);
    expect(asked()).toEqual([FIRST_PAGE_ADDRESS]);

    // The screen's first read is the request already on its way.
    const first = await api.fetchMedia(FIRST_PAGE);
    expect(first.data.map(item => item.id)).toEqual(["early"]);
    expect(asked()).toEqual([FIRST_PAGE_ADDRESS]);

    // Taken once: a later read of the same page asks again.
    const again = await api.fetchMedia(FIRST_PAGE);
    expect(again.data.map(item => item.id)).toEqual(["later"]);
    expect(asked()).toHaveLength(2);
  });

  it("is not taken by a read of another address", async () => {
    const api = await freshApi();
    answering("early", "folder");
    api.startMediaListRead(FIRST_PAGE);
    const inFolder = await api.fetchMedia({ ...FIRST_PAGE, folderId: "f1" });
    expect(inFolder.data.map(item => item.id)).toEqual(["folder"]);
    expect(asked()).toEqual([
      FIRST_PAGE_ADDRESS,
      `${FIRST_PAGE_ADDRESS}&folderId=f1`,
    ]);
  });

  it("is asked for again by the screen when it failed", async () => {
    const api = await freshApi();
    authFetch
      .mockImplementationOnce(() => Promise.reject(new TypeError("offline")))
      .mockImplementationOnce(() => Promise.resolve(listOf("retried")));
    api.startMediaListRead(FIRST_PAGE);
    const first = await api.fetchMedia(FIRST_PAGE);
    expect(first.data.map(item => item.id)).toEqual(["retried"]);
    expect(asked()).toEqual([FIRST_PAGE_ADDRESS, FIRST_PAGE_ADDRESS]);
  });

  it("is not taken once it has waited longer than it is kept", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const api = await freshApi();
    answering("early", "fresh");
    api.startMediaListRead(FIRST_PAGE);
    vi.setSystemTime(Date.now() + 31_000);
    const first = await api.fetchMedia(FIRST_PAGE);
    expect(first.data.map(item => item.id)).toEqual(["fresh"]);
    expect(asked()).toHaveLength(2);
  });

  it("starts again once an untaken read lapses: a hover never clicked is no answer the screen holds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const api = await freshApi();
    answering("hovered", "hovered again", "screen");
    // A pointer rests on Media's link, and the read answers, untaken.
    api.startMediaListRead(FIRST_PAGE);
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
    vi.setSystemTime(Date.now() + 31_000);
    // Later it rests there again: the first answer never reached the
    // screen's cache, so a new read starts, and a click takes it.
    api.startMediaListRead(FIRST_PAGE);
    expect(asked()).toHaveLength(2);
    const first = await api.fetchMedia(FIRST_PAGE);
    expect(first.data.map(item => item.id)).toEqual(["hovered again"]);
    expect(asked()).toHaveLength(2);
  });

  it("asks nothing while the same read is on its way, or its answer is fresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const api = await freshApi();
    answering("early", "later");
    api.startMediaListRead(FIRST_PAGE);
    api.startMediaListRead(FIRST_PAGE);
    expect(asked()).toHaveLength(1);
    await api.fetchMedia(FIRST_PAGE);

    // Answered a moment ago: the screen's cache holds it and asks nothing,
    // so an early read would only be left untaken.
    vi.setSystemTime(Date.now() + 60_000);
    api.startMediaListRead(FIRST_PAGE);
    expect(asked()).toHaveLength(1);
    // Past the time an answer is kept fresh, the screen asks, and so does
    // the early read.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    api.startMediaListRead(FIRST_PAGE);
    expect(asked()).toHaveLength(2);
  });
});
