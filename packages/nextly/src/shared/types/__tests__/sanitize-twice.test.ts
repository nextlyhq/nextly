/**
 * Sanitizing a configuration that is already sanitized changes nothing, and
 * `defineConfig` returns a configuration it made, and only one it made,
 * without validating it again.
 *
 * An app's config file exports `defineConfig(...)`, which validates and
 * sanitizes, and the config loader that every CLI command and the development
 * start go through took that export through `defineConfig` again. The
 * sanitized object keeps the RESOLVED retention (`auditRetention`,
 * `webhookRetention`, `webhookAuditEnabled`) and not the blocks it was
 * resolved from (`audit`, `webhooks`), so a second pass that resolved from the
 * blocks alone put the defaults back. Both ways a sanitized config arrives
 * again are held here: the object `defineConfig` made, and a config only
 * sanitized (or a copy of one), which carries no sign of having been
 * validated and must be validated again.
 */
import { describe, expect, it } from "vitest";

import { defineConfig } from "../../../collections/config/define-config";
import type { NextlyConfig, SanitizedNextlyConfig } from "../config";
import { sanitizeConfig } from "../config";

const DAY = 24 * 60 * 60 * 1000;

/** The retention a sanitized config resolved, to compare passes by. */
type Retention = Pick<
  SanitizedNextlyConfig,
  | "auditRetention"
  | "webhookRetention"
  | "webhookAuditEnabled"
  | "emailRetention"
>;

/** Configurations whose retention differs from every default, and what each resolves to. */
const CASES: Record<
  string,
  { input: NextlyConfig; expected: Partial<Retention> }
> = {
  "both logs kept forever": {
    input: { audit: { retention: false } },
    expected: {
      auditRetention: expect.objectContaining({
        activityMaxAgeMs: false,
        authMaxAgeMs: false,
      }),
    },
  },
  "a 400-day activity window": {
    input: { audit: { retention: { activityMaxAgeMs: 400 * DAY } } },
    expected: {
      auditRetention: expect.objectContaining({ activityMaxAgeMs: 400 * DAY }),
    },
  },
  "webhook retention off, and the audit seam on": {
    input: { webhooks: { retention: false, audit: true } },
    expected: { webhookRetention: null, webhookAuditEnabled: true },
  },
  "custom webhook windows": {
    input: {
      webhooks: {
        retention: {
          eventsMaxAgeMs: 365 * DAY,
          deliveriesMaxAgeMs: 60 * DAY,
          auditEventsMaxAgeMs: 730 * DAY,
        },
      },
    },
    expected: {
      webhookRetention: expect.objectContaining({
        eventsMaxAgeMs: 365 * DAY,
        deliveriesMaxAgeMs: 60 * DAY,
        auditEventsMaxAgeMs: 730 * DAY,
      }),
    },
  },
  "everything at once, beside other blocks": {
    input: {
      audit: {
        retention: { activityMaxAgeMs: false, authMaxAgeMs: 500 * DAY },
      },
      webhooks: { retention: { eventsMaxAgeMs: 400 * DAY }, audit: true },
      rateLimit: { enabled: false },
      apiKeys: { rateLimit: { requestsPerHour: 50 } },
      auth: { allowRegistration: true, minPasswordLength: 14 },
      localization: { locales: ["en", "fr"], defaultLocale: "en" },
    },
    expected: {
      auditRetention: expect.objectContaining({
        activityMaxAgeMs: false,
        authMaxAgeMs: 500 * DAY,
      }),
      webhookRetention: expect.objectContaining({ eventsMaxAgeMs: 400 * DAY }),
      webhookAuditEnabled: true,
    },
  },
};

describe.each(Object.entries(CASES))(
  "sanitizing twice (%s)",
  (_, { input, expected }) => {
    it("resolves the configured values on the first pass", () => {
      // Without this, a fixture the resolver ignores would resolve to the
      // defaults on both passes and every comparison below would hold.
      expect(defineConfig(input)).toMatchObject(expected);
      expect(sanitizeConfig(input)).toMatchObject(expected);
    });

    it("defineConfig(defineConfig(x)) is defineConfig(x), returned as it is", () => {
      const once = defineConfig(input);
      const twice = defineConfig(once);
      expect(twice).toBe(once);
      expect(twice).toMatchObject(expected);
    });

    it("sanitizing a sanitized config, or a copy of it, keeps its values", () => {
      const once = sanitizeConfig(input);
      expect(sanitizeConfig(once)).toEqual(once);
      expect(sanitizeConfig(once)).toMatchObject(expected);
      // A spread carries none of the marks a config may hold.
      expect(sanitizeConfig({ ...once })).toEqual(once);
      expect(sanitizeConfig({ ...once })).toMatchObject(expected);
    });

    it("defineConfig validates a config only sanitized, and keeps its values", () => {
      const sanitized = sanitizeConfig(input);
      const defined = defineConfig(sanitized);
      expect(defined).not.toBe(sanitized);
      expect(defined).toMatchObject(expected);
    });
  }
);

describe("a configuration sanitized but never validated", () => {
  /** A default language the site does not list: refused by validation. */
  const invalid: NextlyConfig = {
    localization: { locales: ["en"], defaultLocale: "fr" },
  };

  it("is refused by defineConfig, as the same configuration written plainly is", () => {
    // The control: validation refuses it as written.
    expect(() => defineConfig(invalid)).toThrow();
    // And having been through the bare sanitizer earns it nothing.
    expect(() => defineConfig(sanitizeConfig(invalid))).toThrow();
  });
});
