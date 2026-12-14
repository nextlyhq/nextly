/**
 * A site's config changing an environment's safety defaults
 * (`admin.environment.defaults`): the change is merged into the defaults the
 * environment service answers, so every feature that reads them follows it,
 * and which defaults it changed can be told from the answer alone.
 *
 * - an override applies to its own environment only, and only to the defaults
 *   it names; the others keep their built-in value;
 * - search is never changed by config: it follows the deploy alone;
 * - production is never changed: it already sends normally;
 * - the merged answer is frozen, like the built-in one;
 * - the changed defaults are exactly those that differ from the built-in ones;
 * - the environment service answers the merged defaults.
 */
import { describe, expect, it } from "vitest";

import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import { changedSafetyDefaults, safetyDefaultsFor } from "../defaults";
import { decideSiteEnvironment } from "../service";

describe("the config's overrides of the safety defaults", () => {
  it("change only the named defaults of the named environment", () => {
    const overrides = { staging: { email: "normal" } } as const;
    expect(safetyDefaultsFor("staging", overrides)).toEqual({
      email: "normal",
      webhooks: "one-by-one",
      search: "noindex-no-sitemap",
    });
    // Another environment keeps every built-in default.
    expect(safetyDefaultsFor("local", overrides)).toEqual({
      email: "log",
      webhooks: "off",
      search: "noindex",
    });
  });

  it("can change both email and webhooks, and never search", () => {
    // A config that slipped a search change past the start-up check (it is
    // refused there) still leaves search as the deploy decides it.
    const overrides = {
      local: { email: "normal", webhooks: "normal", search: "normal" },
    } as unknown as Parameters<typeof safetyDefaultsFor>[1];
    expect(safetyDefaultsFor("local", overrides)).toEqual({
      email: "normal",
      webhooks: "normal",
      search: "noindex",
    });
  });

  it("leave production as it is", () => {
    expect(
      safetyDefaultsFor("production", { staging: { email: "normal" } })
    ).toEqual({ email: "normal", webhooks: "normal", search: "normal" });
  });

  it("answer frozen defaults, so no reader changes another's", () => {
    const merged = safetyDefaultsFor("staging", {
      staging: { webhooks: "normal" },
    });
    expect(Object.isFrozen(merged)).toBe(true);
    expect(() => {
      (merged as { email: string }).email = "normal";
    }).toThrow(TypeError);
    // The built-in table is untouched by a merge.
    expect(safetyDefaultsFor("staging").webhooks).toBe("one-by-one");
  });

  it("name exactly the defaults that differ from the environment's own", () => {
    expect(
      changedSafetyDefaults(
        "staging",
        safetyDefaultsFor("staging", {
          staging: { email: "normal", webhooks: "normal" },
        })
      )
    ).toEqual(["email", "webhooks"]);
    expect(
      changedSafetyDefaults("staging", safetyDefaultsFor("staging"))
    ).toEqual([]);
    expect(
      changedSafetyDefaults("production", safetyDefaultsFor("production"))
    ).toEqual([]);
  });
});

describe("the environment service with the config's overrides", () => {
  it("answers the merged defaults for the decided environment", async () => {
    const state = await decideSiteEnvironment({
      meta: fakeMeta(),
      env: { NEXTLY_ENV: "staging" },
      database: { url: "file:./data/nextly.db" },
      productionStart: false,
      mayStamp: () => true,
      stampedBy: "start",
      siteId: async () => "0123456789abcdef0123456789abcdef",
      storageLocation: () => null,
      databaseFingerprint: async () => "sha256:this-database",
      now: () => new Date("2026-12-14T10:00:00.000Z"),
      defaultOverrides: { staging: { email: "normal" } },
    });
    expect(state.environment).toBe("staging");
    expect(state.defaults).toEqual({
      email: "normal",
      webhooks: "one-by-one",
      search: "noindex-no-sitemap",
    });
  });
});
