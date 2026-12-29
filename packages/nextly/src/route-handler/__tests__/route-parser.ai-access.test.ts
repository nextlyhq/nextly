/**
 * The AI access routes: the level at `/api/ai-access` and who may connect AI
 * apps at `/api/ai-access/who-may-connect`. Any other segment is another
 * path, so a typo neither reads nor changes either.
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
  ] as const)("%j %s → %s", (path, verb, method) => {
    expect(parseRestRoute([...path], verb)).toMatchObject({
      service: "aiAccess",
      method,
    });
  });

  it.each([
    [["ai-access", "who-may-conect"], "PATCH"],
    [["ai-access", "who-may-connect", "roles"], "GET"],
  ] as const)("does not route %j %s", (path, verb) => {
    expect(parseRestRoute([...path], verb)).toEqual({});
  });
});
