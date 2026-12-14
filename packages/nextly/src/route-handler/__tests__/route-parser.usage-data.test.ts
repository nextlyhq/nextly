/**
 * The usage-data routes: `/api/usage-data` alone for the switch, and `/notice` and
 * `/notice/dismiss` for the person's notice. Any other trailing segment is another path, so it
 * neither reads nor changes the site's switch or anyone's notice.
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

  it.each(["GET", "POST", "PUT"] as const)(
    "names /api/usage-data/notice getUsageNotice for %s, so the handler answers the verb",
    verb => {
      expect(parseRestRoute(["usage-data", "notice"], verb)).toMatchObject({
        service: "usageData",
        method: "getUsageNotice",
      });
    }
  );

  it.each(["POST", "GET"] as const)(
    "names /api/usage-data/notice/dismiss dismissUsageNotice for %s",
    verb => {
      expect(
        parseRestRoute(["usage-data", "notice", "dismiss"], verb)
      ).toMatchObject({ service: "usageData", method: "dismissUsageNotice" });
    }
  );

  it.each([
    [["usage-data", "notice", "other"], "POST"],
    [["usage-data", "notice", "dismiss", "user-2"], "POST"],
    [["usage-data", "notices"], "GET"],
  ] as const)(
    "does not route %j %s to the usage-data handler",
    (path, verb) => {
      expect(parseRestRoute([...path], verb)).toEqual({});
    }
  );
});
