/**
 * `nextly.webhooks.*` — the read-only webhook endpoints namespace.
 *
 * Each read asks the grant REST's webhook read routes ask, before anything is
 * read, and answers what the endpoint service answers, unchanged: the shape
 * `GET /admin/api/webhooks` and `/:id` send, with `failing` and `switchedOff`.
 * The decision itself is the shared one (`checkRead`), judged in its own
 * tests and by the integration read beside the switch-off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const listEndpoints = vi.fn();
const getEndpoint = vi.fn();
const checkRead = vi.fn();

vi.mock("../../../di/container", () => ({
  container: {
    has: () => true,
    get: () => ({ listEndpoints, getEndpoint }),
  },
}));

vi.mock("../helpers", () => ({ checkRead }));

const { SYSTEM_READ_POLICY } = await import(
  "../../../domains/auth/system-write-policy"
);
const { createWebhooksNamespace } = await import("../webhooks");

const ENDPOINT = {
  id: "wh_1",
  name: "Orders",
  url: "https://example.com/hooks",
  enabled: false,
  failing: null,
  switchedOff: {
    at: new Date("2026-11-26T21:47:00.000Z"),
    reason: "503 Service Unavailable",
    missedEvents: 14,
    until: null,
  },
};

const ctx = { defaultConfig: { overrideAccess: true } } as never;

beforeEach(() => {
  listEndpoints.mockReset().mockResolvedValue([ENDPOINT]);
  getEndpoint.mockReset().mockResolvedValue(ENDPOINT);
  checkRead.mockReset().mockResolvedValue(null);
});

describe("nextly.webhooks", () => {
  it("asks the grant REST's webhook reads ask, read-webhooks or update-webhooks", async () => {
    const webhooks = createWebhooksNamespace(ctx);
    const caller = { overrideAccess: false, user: { id: "u1" } };
    await webhooks.list(caller);
    await webhooks.get({ id: "wh_1", ...caller });

    expect(SYSTEM_READ_POLICY.webhooks.read).toEqual({
      anyOf: [
        { action: "read", resource: "webhooks" },
        { action: "update", resource: "webhooks" },
      ],
    });
    expect(checkRead).toHaveBeenCalledTimes(2);
    for (const call of checkRead.mock.calls) {
      expect(call[2]).toBe(SYSTEM_READ_POLICY.webhooks.read);
    }
    expect(checkRead.mock.calls[0]?.[1]).toEqual(caller);
  });

  it("reads nothing when the caller is refused", async () => {
    const refused = new Error("forbidden");
    checkRead.mockRejectedValue(refused);
    const webhooks = createWebhooksNamespace(ctx);

    await expect(webhooks.list({ overrideAccess: false })).rejects.toBe(
      refused
    );
    await expect(
      webhooks.get({ id: "wh_1", overrideAccess: false })
    ).rejects.toBe(refused);
    expect(listEndpoints).not.toHaveBeenCalled();
    expect(getEndpoint).not.toHaveBeenCalled();
  });

  it("answers the endpoint service's shape, as REST sends it", async () => {
    const webhooks = createWebhooksNamespace(ctx);

    expect(await webhooks.get({ id: "wh_1" })).toBe(ENDPOINT);
    expect(getEndpoint).toHaveBeenCalledWith("wh_1");
    // The list on one page, with the meta REST's list sends.
    expect(await webhooks.list()).toEqual({
      items: [ENDPOINT],
      meta: {
        total: 1,
        page: 1,
        limit: 1,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    });
  });

  it("answers null for an endpoint that is not there", async () => {
    getEndpoint.mockResolvedValue(null);
    expect(
      await createWebhooksNamespace(ctx).get({ id: "missing" })
    ).toBeNull();
  });
});
