/**
 * `GET /api/notices/kinds` through the real handler: the route table sends it
 * to the notices dispatch, which hands it to its own handler, and that refuses
 * an API key before reading anything.
 *
 * Asserted on the wire, by the handler's own refusal: a path the table or the
 * dispatch did not know would be answered as not found instead, so only a
 * request that reached `getNoticeKinds` answers with its words. The path one
 * letter longer is the control that tells the two apart.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("../auth/middleware", async importOriginal => {
  const actual = await importOriginal<typeof import("../auth/middleware")>();
  return {
    ...actual,
    // An API key, signed in: the one caller every notices route refuses.
    requireAuthentication: vi.fn(async () => ({
      userId: "alice",
      authMethod: "api-key",
    })),
  };
});

import { createDynamicHandlers } from "../routeHandler";
import { sanitizeConfig } from "../shared/types/config";

const ORIGINAL_DB_DIALECT = process.env.DB_DIALECT;

// sqlite is the one dialect that needs no connection string, and the key is
// refused before any service is reached.
process.env.DB_DIALECT = "sqlite";

afterAll(() => {
  if (ORIGINAL_DB_DIALECT === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = ORIGINAL_DB_DIALECT;
});

async function get(path: string): Promise<Response> {
  const handlers = createDynamicHandlers({
    config: sanitizeConfig({ collections: [] }),
  });
  return handlers.GET(
    new Request(`http://localhost/api/${path}`, { method: "GET" }),
    { params: Promise.resolve({ params: path.split("/") }) }
  );
}

describe("the notice kinds route", () => {
  it("reaches its handler, which refuses an API key", async () => {
    const response = await get("notices/kinds");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { message: "Only a signed-in person can have notices." },
    });
  });

  it("is a path of its own: one letter more is not routed to it", async () => {
    const response = await get("notices/kindsx");
    expect(response.status).not.toBe(403);
  });
});
