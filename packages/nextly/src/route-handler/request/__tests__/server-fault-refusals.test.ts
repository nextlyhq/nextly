/**
 * The refusals of the routes the request handler serves directly that no
 * request can reach as a client sends it, each answered as the one error
 * envelope, `application/problem+json` with the request id in the body the
 * same as in the `x-request-id` header:
 *
 * - **A method name no handler knows.** The dashboard, translations, schema,
 *   API key and webhook handlers each switch over the method names the route
 *   parser hands them, and the parser hands over only the names its tables
 *   hold: a path naming any other operation is not found before it reaches a
 *   handler. A name reaching a handler's default is the parser's table and the
 *   handler disagreeing, a server fault: 500 `INTERNAL_ERROR`.
 * - **The general settings service missing** when the sidebar groups are
 *   saved: a dependency the start did not register, 503
 *   `SERVICE_UNAVAILABLE`.
 *
 * Called directly, since that is the only way such a name or such a start
 * reaches them.
 */
import { describe, expect, it, vi } from "vitest";

// The settings-change gate, standing for a caller allowed through it: the
// answer under test comes after it.
vi.mock("../../../auth/list-read-gates", () => ({
  requireListRead: vi.fn(async () => ({ userId: "u-1", permissions: [] })),
}));

import { handleWebhookRequest } from "../../webhook-dispatch";
import { handleAdminMetaSidebarGroups } from "../admin-meta";
import {
  handleApiKeyRequest,
  handleDashboardRequest,
  handleSchemaRequest,
  handleTranslationsRequest,
} from "../direct-dispatch";

const UNKNOWN = "noSuchOperation";

/** The answer read as the one envelope, its status and code. */
async function envelopeOf(
  response: Response
): Promise<{ status: number; code: unknown }> {
  expect(response.headers.get("content-type")).toMatch(
    /^application\/problem\+json/
  );
  const body = (await response.json()) as {
    error?: { code?: unknown; message?: unknown; requestId?: unknown };
  };
  expect(typeof body.error).toBe("object");
  expect(typeof body.error?.message).toBe("string");
  const header = response.headers.get("x-request-id");
  expect(header).toBeTruthy();
  expect(body.error?.requestId).toBe(header);
  return { status: response.status, code: body.error?.code };
}

const request = (path: string, method = "GET") =>
  new Request(`http://localhost/api/${path}`, { method });

describe("a method name no directly served handler knows", () => {
  it.each([
    [
      "dashboard",
      () => handleDashboardRequest(request("dashboard/x"), UNKNOWN),
    ],
    [
      "translations",
      () => handleTranslationsRequest(request("translations/x"), UNKNOWN),
    ],
    ["schema", () => handleSchemaRequest(request("schema/x"), UNKNOWN)],
    [
      "API keys",
      () => handleApiKeyRequest(request("api-keys/x"), UNKNOWN, undefined),
    ],
    [
      "webhooks",
      () => handleWebhookRequest(request("webhooks/x"), UNKNOWN, undefined),
    ],
  ])("is a server fault in the envelope (%s)", async (_name, answer) => {
    expect(await envelopeOf(await answer())).toEqual({
      status: 500,
      code: "INTERNAL_ERROR",
    });
  });
});

describe("the sidebar groups saved with no general settings service registered", () => {
  it("is a missing dependency in the envelope", async () => {
    const answer = await handleAdminMetaSidebarGroups(
      new Request("http://localhost/api/admin-meta/sidebar-groups", {
        method: "PATCH",
        body: JSON.stringify({ groups: [] }),
        headers: { "content-type": "application/json" },
      })
    );
    expect(await envelopeOf(answer)).toEqual({
      status: 503,
      code: "SERVICE_UNAVAILABLE",
    });
  });
});
