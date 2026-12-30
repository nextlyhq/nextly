/**
 * The AI access routes: the level at `/api/ai-access` and who may connect AI
 * apps at `/api/ai-access/who-may-connect`. And what is connected, under
 * `/api/ai-access/connected`. Any other segment is another path, so a typo
 * neither reads nor changes any of them.
 *
 * @module route-handler/__tests__/route-parser.ai-access.test
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("parsing the AI access routes", () => {
  it.each([
    [["ai-access"], "GET", "getAIAccess"],
    [["ai-access"], "PATCH", "updateAIAccess"],
    [["ai-access", "who-may-connect"], "GET", "getWhoMayConnect"],
    [["ai-access", "who-may-connect"], "PATCH", "updateWhoMayConnect"],
    [["ai-access", "connected"], "GET", "listConnectionSources"],
    [["ai-access", "connected", "ending"], "GET", "getConnectionsEnding"],
    [["ai-access", "connected", "end-all"], "POST", "endAllConnections"],
    [["ai-access", "connected", "core:sign-ins"], "GET", "listConnections"],
  ] as const)("%j %s → %s", (path, verb, method) => {
    expect(parseRestRoute([...path], verb)).toMatchObject({
      service: "aiAccess",
      method,
    });
  });

  it("names a connection by its source and its id", () => {
    expect(
      parseRestRoute(
        ["ai-access", "connected", "core:sign-ins", "ncc_1"],
        "DELETE"
      )
    ).toMatchObject({
      method: "endConnection",
      routeParams: { source: "core:sign-ins", connectionId: "ncc_1" },
    });
  });

  it.each([
    [["@acme", "apps:connections", "app_1"]],
    [["@acme/apps:connections", "app_1"]],
  ])("reads a scoped plugin's source as one name: %j", segments => {
    expect(
      parseRestRoute(["ai-access", "connected", ...segments], "DELETE")
    ).toMatchObject({
      method: "endConnection",
      routeParams: { source: "@acme/apps:connections", connectionId: "app_1" },
    });
  });

  it("takes the source and the id from the path, never from the query", () => {
    expect(
      parseRestRoute(
        ["ai-access", "connected", "core:sign-ins"],
        "GET",
        new URLSearchParams({ source: "other:one", connectionId: "ncc_2" })
      ).routeParams
    ).toEqual({ source: "core:sign-ins", connectionId: "" });
  });

  it.each([
    [["ai-access", "who-may-conect"], "PATCH"],
    [["ai-access", "connected", "core:sign-ins", "ncc_1", "more"], "DELETE"],
    [["ai-access", "who-may-connect", "roles"], "GET"],
  ] as const)("does not route %j %s", (path, verb) => {
    expect(parseRestRoute([...path], verb)).toEqual({});
  });
});
