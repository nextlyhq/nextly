/**
 * Settings › Environments' routes:
 *
 * - each path parses to its handler whatever the verb, so the handler can
 *   refuse a verb it does not serve, and a path under them that is none of
 *   them is no route of theirs;
 * - reading asks `read-settings`, and every change asks `update-settings`,
 *   each before anything is read or written;
 * - a change comes from a signed-in person: an API key is refused, before
 *   anything is written.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  asked: [] as string[][],
  touched: 0,
  caller: "refused" as "refused" | "key",
}));

vi.mock("../../../auth/middleware", () => ({
  requireAnyPermission: async (
    _req: Request,
    permissions: Array<{ action: string; resource: string }>
  ) => {
    calls.asked.push(permissions.map(p => `${p.action}-${p.resource}`));
    return calls.caller === "refused"
      ? {
          success: false,
          statusCode: 403,
          message: "You can't do that.",
          error: "Forbidden",
          data: null,
          code: "FORBIDDEN",
        }
      : { authMethod: "api-key", userId: "key-1", apiKeyId: "key-1" };
  },
  isErrorResponse: (value: object) => "statusCode" in value,
}));
vi.mock("../current", () => ({
  currentSiteEnvironment: async () => {
    calls.touched += 1;
    throw new Error("read before the caller was known");
  },
}));
vi.mock("../settings/test-inbox", () => ({
  changeTestInbox: async () => {
    calls.touched += 1;
    throw new Error("written before the caller was known");
  },
}));
vi.mock("../bulk-sends/decide", () => ({
  releaseHeldSend: async () => {
    calls.touched += 1;
    throw new Error("released before the caller was known");
  },
  discardHeldSend: async () => {
    calls.touched += 1;
    throw new Error("discarded before the caller was known");
  },
}));

import {
  discardHeldSendRoute,
  getEnvironmentSettings,
  releaseHeldSendRoute,
  updateTestInbox,
} from "../../../api/environment-settings";
import { parseRestRoute } from "../../../route-handler/route-parser";

const ID = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  calls.asked = [];
  calls.touched = 0;
  calls.caller = "refused";
});

/** A request to the environment routes, from the site's own pages. */
function request(path: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost/api/environment/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("the Settings › Environments routes", () => {
  it.each([
    [["environment", "settings"], "getEnvironmentSettings", undefined],
    [["environment", "test-inbox"], "updateTestInbox", undefined],
    [["environment", "held-sends", ID, "release"], "releaseHeldSend", ID],
    [["environment", "held-sends", ID, "discard"], "discardHeldSend", ID],
  ])("parse %j to %s, whatever the verb", (path, method, id) => {
    for (const verb of ["GET", "POST", "PATCH"]) {
      const parsed = parseRestRoute(path, verb);
      expect(parsed).toMatchObject({ service: "environment", method });
      if (id !== undefined) expect(parsed.routeParams?.id).toBe(id);
    }
  });

  it.each([
    [["environment", "settings", "more"]],
    [["environment", "held-sends", ID]],
    [["environment", "held-sends", ID, "send"]],
    [["environment", "held-sends", ID, "release", "more"]],
    [["environment", "test-inbox", "more"]],
  ])("leave %j to whatever else answers it", path => {
    expect(parseRestRoute(path, "POST")).not.toMatchObject({
      service: "environment",
    });
  });

  it("ask read-settings to read, before anything is read", async () => {
    const response = await getEnvironmentSettings(request("settings", "GET"));
    expect(response.status).toBe(403);
    expect(calls.asked).toEqual([["read-settings"]]);
    expect(calls.touched).toBe(0);
  });

  it.each([
    [
      "the test inbox",
      () =>
        updateTestInbox(
          request("test-inbox", "PATCH", { address: "qa@example.com" })
        ),
    ],
    [
      "a release",
      () =>
        releaseHeldSendRoute(request(`held-sends/${ID}/release`, "POST"), ID),
    ],
    [
      "a discard",
      () =>
        discardHeldSendRoute(request(`held-sends/${ID}/discard`, "POST"), ID),
    ],
  ])(
    "ask update-settings for %s, before anything is written",
    async (_what, send) => {
      const response = await send();
      expect(response.status).toBe(403);
      expect(calls.asked).toEqual([["update-settings"]]);
      expect(calls.touched).toBe(0);
    }
  );

  it.each([
    [
      "the test inbox",
      () =>
        updateTestInbox(
          request("test-inbox", "PATCH", { address: "qa@example.com" })
        ),
    ],
    [
      "a release",
      () =>
        releaseHeldSendRoute(request(`held-sends/${ID}/release`, "POST"), ID),
    ],
    [
      "a discard",
      () =>
        discardHeldSendRoute(request(`held-sends/${ID}/discard`, "POST"), ID),
    ],
  ])(
    "refuse an API key %s, before anything is written",
    async (_what, send) => {
      calls.caller = "key";
      const response = await send();
      expect(response.status).toBe(403);
      expect(calls.touched).toBe(0);
    }
  );
});
