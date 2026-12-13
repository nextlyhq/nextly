/**
 * `/api/notices`: whose notices, and who may ask.
 *
 * The person is always the signed-in user. These tests assert what the route
 * asked of the service — the userId it passed — rather than only the response,
 * because a route that read a `userId` from the query would answer 200 with
 * someone else's notices and look exactly like one that did not.
 *
 * @module api/__tests__/notices-route.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { requireAuthentication, service, email } = vi.hoisted(() => ({
  requireAuthentication: vi.fn(),
  /** Core's email service: whether it is registered, and what it answers. */
  email: {
    registered: true,
    isConfigured: vi.fn(async () => true),
  },
  service: {
    find: vi.fn(async () => ({ rows: [], total: 0, page: 1, limit: 20 })),
    // Distinct numbers, so an answer that swaps two fields is caught.
    counts: vi.fn(async () => ({
      total: 3,
      forYou: 2,
      alerts: 4,
      critical: 1,
    })),
    markRead: vi.fn(async () => 2),
    markUnread: vi.fn(async () => 1),
    markDone: vi.fn(async () => 5),
    markUndone: vi.fn(async () => 6),
    settingsOf: vi.fn(async () => [{ kind: "workflows.assigned" }]),
    updateSetting: vi.fn(
      async (
        _userId: string,
        _kind: string,
        _change: { inApp?: boolean; email?: boolean }
      ): Promise<{ kind: string }> => ({ kind: "workflows.assigned" })
    ),
    resetSettings: vi.fn(async () => 3),
    kinds: vi.fn(async () => [
      { key: "workflows.assigned", label: "Assigned to you", tab: "for-you" },
    ]),
  },
}));

vi.mock("../../auth/middleware", () => ({
  requireAuthentication,
  isErrorResponse: () => false,
}));
vi.mock("../../auth/middleware/to-nextly-error", () => ({
  toNextlyAuthError: (e: unknown) => e,
}));
// The notices service under its name, and core's email service where the
// test registers it, so a route that asked the wrong service is caught.
vi.mock("../../di", () => ({
  container: {
    has: (name: string) => name !== "emailService" || email.registered,
    get: (name: string) => (name === "emailService" ? email : service),
  },
}));
// The same container where it is imported directly, as the shared answer to
// whether the site sends email imports it.
vi.mock("../../di/container", () => ({
  container: {
    has: (name: string) => name !== "emailService" || email.registered,
    get: (name: string) => (name === "emailService" ? email : service),
  },
}));

const {
  getNotices,
  getNoticeCount,
  getNoticeKinds,
  getNoticeSettings,
  markNoticesDone,
  markNoticesRead,
  markNoticesUndone,
  markNoticesUnread,
  resetNoticeSettings,
  updateNoticeSetting,
} = await import("../notices");
const { NoticeSettings } = await import(
  "../../domains/notices/notice-settings"
);
const {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
  registeredNoticeKind,
} = await import("../../domains/notices/notice-kinds");

const session = { userId: "alice", authMethod: "session" };

/** A group's key as the list gives it: a SHA-256 digest in hex. */
const GROUP = "a".repeat(64);

beforeEach(() => {
  vi.clearAllMocks();
  requireAuthentication.mockResolvedValue(session);
  email.registered = true;
  email.isConfigured.mockResolvedValue(true);
});

const get = (path: string) =>
  new Request(`https://example.test/api/notices${path}`);
const post = (body: unknown, path = "read", method = "POST") =>
  new Request(`https://example.test/api/notices/${path}`, {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
const settings = (method: string, body?: unknown) =>
  new Request("https://example.test/api/notices/settings", {
    method,
    ...(body === undefined
      ? {}
      : {
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }),
  });

describe("/api/notices", () => {
  it("reads the signed-in person's notices, whatever the query names", async () => {
    const res = await getNotices(get("?userId=bob&unread=true&page=2&limit=5"));
    expect(res.status).toBe(200);
    expect(service.find).toHaveBeenCalledWith({
      userId: "alice",
      unread: true,
      page: 2,
      limit: 5,
    });
    // A per-person answer is never kept by a shared cache.
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("counts the signed-in person's Inbox in one answer, whatever the query names", async () => {
    const res = await getNoticeCount(get("/count?userId=bob"));
    expect(await res.json()).toEqual({
      total: 3,
      forYou: 2,
      alerts: 4,
      critical: 1,
    });
    expect(service.counts.mock.calls).toEqual([["alice"]]);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("lists open alerts and Done items for the signed-in person only", async () => {
    await getNotices(get("?tab=alerts&open=true&userId=bob"));
    expect(service.find).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "alice", tab: "alerts", open: true })
    );
    await getNotices(get("?done=true&userId=bob"));
    expect(service.find).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "alice", done: true })
    );
  });

  it("reads the Done view, one kind, unread only and one group, for the signed-in person only", async () => {
    await getNotices(
      get("?tab=done&kind=workflows.assigned&unread=true&userId=bob")
    );
    expect(service.find).toHaveBeenLastCalledWith({
      userId: "alice",
      done: true,
      kind: "workflows.assigned",
      unread: true,
    });
    await getNotices(
      get(`?tab=for-you&kind=forms.submitted&group=${GROUP}&userId=bob`)
    );
    expect(service.find).toHaveBeenLastCalledWith({
      userId: "alice",
      tab: "for-you",
      kind: "forms.submitted",
      group: GROUP,
    });
  });

  it("keeps reading the Done view by its older spelling, done=true", async () => {
    await getNotices(get("?done=true&kind=workflows.assigned"));
    expect(service.find).toHaveBeenLastCalledWith({
      userId: "alice",
      done: true,
      kind: "workflows.assigned",
    });
  });

  it("lists the kinds the signed-in person may receive, whatever the query names", async () => {
    const res = await getNoticeKinds(get("/kinds?userId=bob"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      items: [
        { key: "workflows.assigned", label: "Assigned to you", tab: "for-you" },
      ],
    });
    expect(service.kinds.mock.calls).toEqual([["alice"]]);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it.each([
    ["open that is not true or false", "?open=1"],
    ["done that is not true or false", "?done=yes"],
    ["the Done view beside done=false", "?tab=done&done=false"],
    ["an empty kind", "?kind="],
    ["a group without its kind", `?group=${GROUP}`],
    ["a group that is no group's key", "?kind=forms.submitted&group=abc123"],
    ["a kind longer than any kind's key", `?kind=${"k".repeat(65)}`],
    ["a tab that does not exist", "?tab=everything"],
  ])("refuses %s", async (_, query) => {
    expect((await getNotices(get(query))).status).toBe(400);
    expect(service.find).not.toHaveBeenCalled();
  });

  it.each([
    ["done", () => markNoticesDone, () => service.markDone, 5],
    ["undone", () => markNoticesUndone, () => service.markUndone, 6],
  ] as const)(
    "marks items %s for the signed-in person only",
    async (path, route, mark, marked) => {
      const res = await route()(post({ ids: ["n1"] }, path));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ marked });
      expect(mark()).toHaveBeenCalledWith({ userId: "alice", ids: ["n1"] });
    }
  );

  it.each([
    ["a body naming another person", { ids: ["n1"], userId: "bob" }],
    ["every item at once", { all: true }],
    ["no ids", {}],
  ])("refuses marking done or undone with %s", async (_, body) => {
    expect((await markNoticesDone(post(body, "done"))).status).toBe(400);
    expect((await markNoticesUndone(post(body, "undone"))).status).toBe(400);
    expect(service.markDone).not.toHaveBeenCalled();
    expect(service.markUndone).not.toHaveBeenCalled();
  });

  it("marks read only for the signed-in person", async () => {
    const res = await markNoticesRead(post({ ids: ["n1", "n2"] }));
    expect(res.status).toBe(200);
    expect(service.markRead).toHaveBeenCalledWith({
      userId: "alice",
      ids: ["n1", "n2"],
    });
    await markNoticesRead(post({ all: true }));
    expect(service.markRead).toHaveBeenLastCalledWith({
      userId: "alice",
      all: true,
    });
  });

  it.each([
    ["a body naming another person", { ids: ["n1"], userId: "bob" }],
    ["a body with neither ids nor all", {}],
    ["`all` that is not true", { all: false }],
  ])("refuses %s", async (_, body) => {
    const res = await markNoticesRead(post(body));
    expect(res.status).toBe(400);
    expect(service.markRead).not.toHaveBeenCalled();
  });

  it.each([
    ["unread that is not true or false", "?unread=yes"],
    ["a page that is not a whole number", "?page=2a"],
  ])("refuses %s", async (_, query) => {
    const res = await getNotices(get(query));
    expect(res.status).toBe(400);
    expect(service.find).not.toHaveBeenCalled();
  });

  it("reads one tab of the signed-in person's Inbox", async () => {
    await getNotices(get("?tab=alerts&userId=bob"));
    expect(service.find).toHaveBeenCalledWith({
      userId: "alice",
      tab: "alerts",
      unread: undefined,
      open: undefined,
      done: undefined,
      page: undefined,
      limit: undefined,
    });
  });

  it("marks every unread item of one tab read, for the signed-in person only", async () => {
    const res = await markNoticesRead(post({ all: true, tab: "for-you" }));
    expect(res.status).toBe(200);
    expect(service.markRead).toHaveBeenCalledWith({
      userId: "alice",
      all: true,
      tab: "for-you",
    });
  });

  it("passes on the open view a mark-read was made from, by ids or for a whole tab", async () => {
    await markNoticesRead(post({ ids: ["n1"], open: true }));
    expect(service.markRead).toHaveBeenLastCalledWith({
      userId: "alice",
      ids: ["n1"],
      open: true,
    });
    await markNoticesRead(post({ all: true, tab: "alerts", open: true }));
    expect(service.markRead).toHaveBeenLastCalledWith({
      userId: "alice",
      all: true,
      tab: "alerts",
      open: true,
    });
    const refused = await markNoticesRead(post({ ids: ["n1"], open: "yes" }));
    expect(refused.status).toBe(400);
  });

  it("marks items unread again, for the signed-in person only", async () => {
    const res = await markNoticesUnread(post({ ids: ["n1"] }, "unread"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ marked: 1 });
    expect(service.markUnread).toHaveBeenCalledWith({
      userId: "alice",
      ids: ["n1"],
    });
  });

  it.each([
    ["a body naming another person", { ids: ["n1"], userId: "bob" }],
    ["every item at once", { all: true }],
    ["no ids", {}],
  ])("refuses marking unread with %s", async (_, body) => {
    const res = await markNoticesUnread(post(body, "unread"));
    expect(res.status).toBe(400);
    expect(service.markUnread).not.toHaveBeenCalled();
  });

  it.each([
    // `done` is a view of the list's own (`tab=done`), so a view that does
    // not exist is spelled otherwise.
    ["a view that does not exist", "?tab=archived"],
    ["a tab spelled another way", "?tab=For%20you"],
  ])("refuses %s on the list", async (_, query) => {
    expect((await getNotices(get(query))).status).toBe(400);
    expect(service.find).not.toHaveBeenCalled();
  });

  it("refuses a mark-all-read of one tab that names another person", async () => {
    const res = await markNoticesRead(
      post({ all: true, tab: "for-you", userId: "bob" })
    );
    expect(res.status).toBe(400);
    expect(service.markRead).not.toHaveBeenCalled();
  });

  it("refuses a tab on marking read by id, and a tab that does not exist", async () => {
    // A tab says which unread items "all" means; beside ids it means nothing.
    for (const body of [
      { ids: ["n1"], tab: "alerts" },
      { all: true, tab: "done" },
      { all: true, tab: "everything" },
    ]) {
      expect((await markNoticesRead(post(body))).status).toBe(400);
    }
    expect(service.markRead).not.toHaveBeenCalled();
  });

  it("reads, changes and resets the signed-in person's notification settings, whatever the request names", async () => {
    const read = await getNoticeSettings(
      new Request("https://example.test/api/notices/settings?userId=bob")
    );
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      items: [{ kind: "workflows.assigned" }],
    });
    expect(read.headers.get("Cache-Control")).toBe("private, no-store");
    // The person, and the site's email answer, asked once and handed on.
    expect(service.settingsOf.mock.calls).toEqual([["alice", true]]);

    const changed = await updateNoticeSetting(
      settings("PATCH", { kind: "workflows.assigned", email: false })
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      item: { kind: "workflows.assigned" },
    });
    expect(service.updateSetting.mock.calls).toEqual([
      ["alice", "workflows.assigned", { email: false }],
    ]);

    const reset = await resetNoticeSettings(settings("DELETE"));
    expect(await reset.json()).toMatchObject({ reset: 3 });
    expect(service.resetSettings.mock.calls).toEqual([["alice"]]);
  });

  it.each([
    ["sends email", true, true, true],
    ["has an email service but no provider set up", true, false, false],
    ["has no email service at all", false, true, false],
  ])(
    "says in the settings' meta whether the site can send email, when it %s",
    async (_, registered, configured, emailSetUp) => {
      email.registered = registered;
      email.isConfigured.mockResolvedValue(configured);
      const read = await getNoticeSettings(get("/settings"));
      expect(read.status).toBe(200);
      // The whole meta, so a provider's name or anything else added beside
      // the one flag is caught.
      expect((await read.json()).meta).toEqual({
        total: 1,
        page: 1,
        limit: 1,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
        emailSetUp,
      });
      // An unregistered service is never reached for.
      expect(email.isConfigured).toHaveBeenCalledTimes(registered ? 1 : 0);
    }
  );

  it.each([
    [
      "another person's id",
      { kind: "workflows.assigned", email: false, userId: "bob" },
    ],
    ["no switch", { kind: "workflows.assigned" }],
    ["no kind", { email: false }],
    [
      "a switch that is not true or false",
      { kind: "workflows.assigned", email: "off" },
    ],
  ])("refuses a settings change naming %s", async (_, body) => {
    expect((await updateNoticeSetting(settings("PATCH", body))).status).toBe(
      400
    );
    expect(service.updateSetting).not.toHaveBeenCalled();
  });

  it.each([
    ["refuses it where email isn't set up", false, 409],
    ["accepts it where email is set up", true, 200],
  ])(
    "turning a critical alert's In the app off: %s",
    async (_, configured, status) => {
      email.isConfigured.mockResolvedValue(configured);
      // The service's own settings over an empty table, so the change is
      // judged by the rules themselves, with the site's sending read
      // through the same container the route's meta is.
      registerNoticeKind(
        defineNoticeKind({
          key: "releases.stopped",
          intent: "operational",
          critical: true,
          label: "Release stopped",
          subjectType: "release",
          data: z.object({}),
          render: () => ({ title: "A release stopped" }),
          channels: { inApp: true, email: true, emailTiming: "immediate" },
        })
      );
      // As the service hands kinds over: read back from the registry.
      const stopped = registeredNoticeKind("releases.stopped")!;
      const written: Record<string, unknown>[] = [];
      const own = new NoticeSettings({
        tableExists: async () => true,
        select: async <T>() => [] as T[],
        upsert: async <T>(_table: string, data: Record<string, unknown>) => {
          written.push(data);
          return undefined as T;
        },
        updateCount: async () => 0,
        delete: async () => 0,
      });
      service.updateSetting.mockImplementationOnce((userId, _kind, change) =>
        own.update(userId, stopped, change)
      );
      try {
        const res = await updateNoticeSetting(
          settings("PATCH", { kind: "releases.stopped", inApp: false })
        );
        expect(res.status).toBe(status);
        if (configured) {
          expect(written).toMatchObject([
            { kind: "releases.stopped", inApp: false },
          ]);
        } else {
          expect(await res.json()).toMatchObject({
            error: {
              message:
                "A critical alert always reaches your Inbox while email isn't set up on this site.",
            },
          });
          expect(written).toEqual([]);
        }
        expect(email.isConfigured).toHaveBeenCalledTimes(1);
      } finally {
        clearNoticeKindsForTests();
      }
    }
  );

  it("refuses an API key on every route, before reading anything", async () => {
    // Notices are a person's own inbox in the admin; a key has none.
    requireAuthentication.mockResolvedValue({
      userId: "alice",
      authMethod: "api-key",
    });
    for (const res of [
      await getNotices(get("")),
      await getNoticeCount(get("/count")),
      await getNoticeKinds(get("/kinds")),
      await getNoticeSettings(get("/settings")),
      await updateNoticeSetting(
        settings("PATCH", { kind: "workflows.assigned", email: false })
      ),
      await resetNoticeSettings(settings("DELETE")),
      await getNotices(get("?tab=done&kind=workflows.assigned&unread=true")),
      await markNoticesRead(post({ all: true })),
      await markNoticesRead(post({ all: true, tab: "alerts" })),
      await markNoticesUnread(post({ ids: ["n1"] }, "unread")),
      await markNoticesDone(post({ ids: ["n1"] }, "done")),
      await markNoticesUndone(post({ ids: ["n1"] }, "undone")),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: { message: "Only a signed-in person can have notices." },
      });
    }
    expect(service.find).not.toHaveBeenCalled();
    expect(service.counts).not.toHaveBeenCalled();
    expect(service.kinds).not.toHaveBeenCalled();
    expect(service.settingsOf).not.toHaveBeenCalled();
    expect(email.isConfigured).not.toHaveBeenCalled();
    expect(service.updateSetting).not.toHaveBeenCalled();
    expect(service.resetSettings).not.toHaveBeenCalled();
    expect(service.markRead).not.toHaveBeenCalled();
    expect(service.markUnread).not.toHaveBeenCalled();
    expect(service.markDone).not.toHaveBeenCalled();
    expect(service.markUndone).not.toHaveBeenCalled();
  });
});
