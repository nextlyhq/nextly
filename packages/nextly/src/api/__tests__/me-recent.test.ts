/**
 * `/api/me/recent`: the signed-in person's recent items, read and recorded as
 * that person and only for them.
 *
 * The service is the test's, so each case asserts what the route asked of it,
 * not only what it answered: a route that recorded for the person named in
 * the query, or recorded a refused request, would answer all the same.
 *
 * @module api/__tests__/me-recent.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

const { signedInPerson, service } = vi.hoisted(() => ({
  signedInPerson: vi.fn(),
  service: { list: vi.fn(), record: vi.fn() },
}));

// The route boots the instance before it reads; these tests read through the
// test's service, so the instance and its database adapters stay unloaded.
vi.mock("../../init", () => ({ getCachedNextly: vi.fn() }));
vi.mock("../signed-in-person", () => ({ signedInPerson }));
vi.mock("../authenticated-read", async importOriginal => ({
  ...(await importOriginal<typeof import("../authenticated-read")>()),
  readCaller: async (auth: { userId: string }) => ({
    user: { id: auth.userId },
  }),
}));
vi.mock("../../domains/recent-items/recent-items-service", () => ({
  recentItemsService: () => service,
}));

const { getMyRecentItems, postMyRecentItem } = await import("../me-recent");

const URL_BASE = "https://example.test/admin/api/me/recent";

/** A write from the app's own pages, as the admin sends one. */
function post(body: unknown, origin = "https://example.test"): Request {
  return new Request(URL_BASE, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  signedInPerson.mockResolvedValue({ userId: "ana", authMethod: "session" });
  service.list.mockResolvedValue([]);
  service.record.mockResolvedValue(undefined);
});

describe("reading /api/me/recent", () => {
  it("answers the signed-in person's items as a list, never another person's", async () => {
    service.list.mockResolvedValue([
      {
        targetType: "entry",
        targetSlug: "posts",
        entryId: "p1",
        title: "Hello",
        openedAt: "2026-12-18T09:00:00.000Z",
      },
    ]);

    const res = await getMyRecentItems(
      new Request(`${URL_BASE}?limit=3&userId=ben`)
    );
    const body = (await res.json()) as { items: unknown[]; meta: unknown };

    expect(res.status).toBe(200);
    expect(body.items).toHaveLength(1);
    expect(body.meta).toMatchObject({ total: 1, limit: 3 });
    expect(service.list).toHaveBeenCalledWith({ user: { id: "ana" } }, 3);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("reads five by default, and refuses a limit that is no count up to 20", async () => {
    await getMyRecentItems(new Request(URL_BASE));
    expect(service.list).toHaveBeenCalledWith({ user: { id: "ana" } }, 5);

    for (const limit of ["0", "21", "two", "-1"]) {
      const res = await getMyRecentItems(
        new Request(`${URL_BASE}?limit=${limit}`)
      );
      expect(res.status).toBe(400);
    }
    expect(service.list).toHaveBeenCalledTimes(1);
  });

  it("refuses whoever the sign-in refuses, an API key among them", async () => {
    signedInPerson.mockRejectedValue(
      NextlyError.personOnly({ logContext: { doing: "have recent items" } })
    );

    const res = await getMyRecentItems(new Request(URL_BASE));

    expect(res.status).toBe(403);
    expect(service.list).not.toHaveBeenCalled();
  });
});

describe("recording an open at /api/me/recent", () => {
  it("records an entry or a Single for the signed-in person", async () => {
    const entry = await postMyRecentItem(
      post({ targetType: "entry", targetSlug: "posts", entryId: "p1" })
    );
    const single = await postMyRecentItem(
      post({ targetType: "single", targetSlug: "home" })
    );

    expect(entry.status).toBe(200);
    expect(single.status).toBe(200);
    expect(service.record).toHaveBeenNthCalledWith(
      1,
      { user: { id: "ana" } },
      { targetType: "entry", targetSlug: "posts", entryId: "p1" }
    );
    expect(service.record).toHaveBeenNthCalledWith(
      2,
      { user: { id: "ana" } },
      { targetType: "single", targetSlug: "home" }
    );
  });

  it("refuses a body that names no item, recording nothing", async () => {
    for (const body of [
      {},
      { targetType: "entry", targetSlug: "posts" },
      { targetType: "single", targetSlug: "home", entryId: "x" },
      { targetType: "collection", targetSlug: "posts", entryId: "p1" },
      { targetType: "entry", targetSlug: "", entryId: "p1" },
      {
        targetType: "entry",
        targetSlug: "posts",
        entryId: "p1",
        userId: "ben",
      },
    ]) {
      const res = await postMyRecentItem(post(body));
      expect(res.status).toBe(400);
    }
    expect(service.record).not.toHaveBeenCalled();
  });

  it("refuses a session write from another site before it reads the body", async () => {
    const res = await postMyRecentItem(
      post(
        { targetType: "entry", targetSlug: "posts", entryId: "p1" },
        "https://elsewhere.example"
      )
    );

    expect(res.status).toBe(403);
    expect(service.record).not.toHaveBeenCalled();
  });

  it("refuses whoever the sign-in refuses, an API key among them", async () => {
    signedInPerson.mockRejectedValue(
      NextlyError.personOnly({ logContext: { doing: "have recent items" } })
    );

    const res = await postMyRecentItem(
      post({ targetType: "entry", targetSlug: "posts", entryId: "p1" })
    );

    expect(res.status).toBe(403);
    expect(service.record).not.toHaveBeenCalled();
  });

  it("answers not found where the service refuses the item, as for one that does not exist", async () => {
    service.record.mockRejectedValue(NextlyError.notFound());

    const res = await postMyRecentItem(
      post({ targetType: "entry", targetSlug: "posts", entryId: "p1" })
    );

    expect(res.status).toBe(404);
  });
});
