/**
 * The person's own recent items route: one path, read, and written when they
 * open an item. A longer path, or another verb, is another route and is not
 * answered as this one.
 *
 * @module route-handler/__tests__/route-parser.me-recent.test
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("parsing the recent items route", () => {
  it("routes GET /me/recent to the read", () => {
    expect(parseRestRoute(["me", "recent"], "GET")).toMatchObject({
      service: "meRecent",
      method: "getMyRecentItems",
    });
  });

  it("routes POST /me/recent to the record of an open", () => {
    expect(parseRestRoute(["me", "recent"], "POST")).toMatchObject({
      service: "meRecent",
      method: "postMyRecentItem",
    });
  });

  it.each([
    [["me", "recent", "anything"], "GET"],
    [["me", "recent", "anything"], "POST"],
    [["me", "recent"], "PATCH"],
    [["me", "recent"], "PUT"],
    [["me", "recent"], "DELETE"],
  ] as const)("does not route %j %s to it", (path, verb) => {
    expect(parseRestRoute([...path], verb).service).not.toBe("meRecent");
  });
});
