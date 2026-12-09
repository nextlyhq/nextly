/**
 * The safety defaults of each role: email to the log on local and preview,
 * to one catch-all on staging; webhooks off on local and preview, switched on
 * one by one on staging; `noindex` everywhere but production, with no
 * sitemap on preview and staging; production as today. Frozen, so a feature
 * that reads them can't change another's.
 */
import { describe, expect, it } from "vitest";

import { safetyDefaultsFor } from "../defaults";
import { SITE_ROLES } from "../role/roles";

describe("the safety defaults by role", () => {
  it.each([
    ["local", { email: "log", webhooks: "off", search: "noindex" }],
    [
      "preview",
      { email: "log", webhooks: "off", search: "noindex-no-sitemap" },
    ],
    [
      "staging",
      {
        email: "catch-all",
        webhooks: "one-by-one",
        search: "noindex-no-sitemap",
      },
    ],
    ["production", { email: "normal", webhooks: "normal", search: "normal" }],
  ] as const)("%s", (role, expected) => {
    expect(safetyDefaultsFor(role)).toEqual(expected);
  });

  it("every role has defaults, and no reader can change them", () => {
    for (const role of SITE_ROLES) {
      const defaults = safetyDefaultsFor(role);
      expect(Object.isFrozen(defaults)).toBe(true);
      expect(() => {
        (defaults as { email: string }).email = "normal";
      }).toThrow(TypeError);
    }
    expect(safetyDefaultsFor("local").email).toBe("log");
  });
});
