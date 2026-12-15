/**
 * The person's own preferences route: one path, read and changed. The
 * built-in router answers it, so a plugin's root route at the same path loses
 * to core by the ordering, and no list of core's paths is kept. A longer path,
 * or another verb, is another route and is not answered as this one.
 *
 * @module route-handler/__tests__/route-parser.me-preferences.test
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("parsing the preferences route", () => {
  it("routes GET /me/preferences to the read", () => {
    expect(parseRestRoute(["me", "preferences"], "GET")).toMatchObject({
      service: "mePreferences",
      method: "getMyPreferences",
    });
  });

  it("routes PATCH /me/preferences to the change", () => {
    expect(parseRestRoute(["me", "preferences"], "PATCH")).toMatchObject({
      service: "mePreferences",
      method: "patchMyPreferences",
    });
  });

  it.each([
    [["me", "preferences", "anything"], "GET"],
    [["me", "preferences", "content-folds"], "PATCH"],
    [["me", "preferences"], "POST"],
    [["me", "preferences"], "PUT"],
    [["me", "preferences"], "DELETE"],
  ] as const)("does not route %j %s to it", (path, verb) => {
    expect(parseRestRoute([...path], verb).service).not.toBe("mePreferences");
  });
});
