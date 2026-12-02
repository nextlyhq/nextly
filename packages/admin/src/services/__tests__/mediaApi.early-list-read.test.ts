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

/**
 * The network: every request, early or the screen's, reaches this. The
 * screen's reads go through `authFetch`, recorded apart (`viaAuthFetch`), so
 * a test can tell a read that may refresh and redirect from one that may not.
 */
const network = vi.hoisted(() => vi.fn());
const viaAuthFetch = vi.hoisted(() => [] as string[]);

vi.mock("../../lib/api/refreshInterceptor", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../lib/api/refreshInterceptor")>();
  return {
    ...actual,
    authFetch: (url: string, init?: RequestInit) => {
      viaAuthFetch.push(url);
      return network(url, init);
    },
  };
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
  network.mockImplementation(() => {
    const id = ids[next] ?? "extra";
    next += 1;
    return Promise.resolve(listOf(id));
  });
}

const asked = (): string[] => network.mock.calls.map(call => call[0]);

beforeEach(() => {
  network.mockReset();
  viaAuthFetch.length = 0;
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
    network
      .mockImplementationOnce(() => Promise.reject(new TypeError("offline")))
      .mockImplementationOnce(() => Promise.resolve(listOf("retried")));
    api.startMediaListRead(FIRST_PAGE);
    const first = await api.fetchMedia(FIRST_PAGE);
    expect(first.data.map(item => item.id)).toEqual(["retried"]);
    expect(asked()).toEqual([FIRST_PAGE_ADDRESS, FIRST_PAGE_ADDRESS]);
  });

  it("leaves a refusal to the screen's own read, which may refresh or sign in", async () => {
    // A tab opened on Media before the admin knows it is signed in: the
    // early read is refused. It must not send the visitor to the sign-in
    // page itself, ahead of the route's guard, which may draw the form in
    // place and keep the address.
    const api = await freshApi();
    network
      .mockImplementationOnce(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "AUTH_REQUIRED", message: "Sign in." },
            }),
            { status: 401, headers: { "Content-Type": "application/json" } }
          )
        )
      )
      .mockImplementationOnce(() => Promise.resolve(listOf("signed in")));
    api.startMediaListRead(FIRST_PAGE);
    expect(viaAuthFetch).toEqual([]);
    const first = await api.fetchMedia(FIRST_PAGE);
    // The early read went out as is and was refused; the screen's own read,
    // through authFetch, is the one that answers (or, signed out, signs in).
    expect(first.data.map(item => item.id)).toEqual(["signed in"]);
    expect(viaAuthFetch).toEqual([FIRST_PAGE_ADDRESS]);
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
