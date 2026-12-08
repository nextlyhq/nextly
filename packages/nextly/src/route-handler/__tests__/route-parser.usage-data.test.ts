/**
 * The usage-data route: `/api/usage-data` alone. A trailing segment is another path, so it
 * neither reads nor changes the site's switch.
 *
 * @module route-handler/__tests__/route-parser.usage-data.test
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("parsing the usage-data route", () => {
  it.each([
    ["GET", "getUsageData"],
    ["PATCH", "updateUsageData"],
  ] as const)("/api/usage-data %s → %s", (verb, method) => {
    expect(parseRestRoute(["usage-data"], verb)).toMatchObject({
      service: "usageData",
      method,
    });
  });

  it.each([
    [["usage-data", "site-id"], "GET"],
    [["usage-data", "enabled"], "PATCH"],
  ] as const)(
    "does not route %j %s to the usage-data handler",
    (path, verb) => {
      expect(parseRestRoute([...path], verb)).toEqual({});
    }
  );
});
