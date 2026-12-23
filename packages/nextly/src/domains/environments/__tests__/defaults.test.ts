/**
 * The safety defaults of each environment: email to the log on local and to
 * the one catch-all address on staging, staff included; webhooks off on local and
 * switched on one by one on staging; `noindex` everywhere but production, with
 * no sitemap on staging; production as today. Frozen, so a feature that reads
 * them can't change another's.
 */
import { describe, expect, it } from "vitest";

import { safetyDefaultsFor } from "../defaults";
import { SITE_ENVIRONMENTS } from "../environments";

describe("the safety defaults by environment", () => {
  it.each([
    ["local", { email: "log", webhooks: "off", search: "noindex" }],
    [
      "staging",
      {
        email: "catch-all",
        webhooks: "one-by-one",
        search: "noindex-no-sitemap",
      },
    ],
    ["production", { email: "normal", webhooks: "normal", search: "normal" }],
  ] as const)("%s", (environment, expected) => {
    expect(safetyDefaultsFor(environment)).toEqual(expected);
  });

  it("every environment has defaults, and no reader can change them", () => {
    for (const environment of SITE_ENVIRONMENTS) {
      const defaults = safetyDefaultsFor(environment);
      expect(Object.isFrozen(defaults)).toBe(true);
      expect(() => {
        (defaults as { email: string }).email = "normal";
      }).toThrow(TypeError);
    }
    expect(safetyDefaultsFor("local").email).toBe("log");
  });
});
