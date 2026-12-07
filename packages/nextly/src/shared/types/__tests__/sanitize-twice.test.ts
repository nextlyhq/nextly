/**
 * Sanitizing a configuration that is already sanitized changes nothing.
 *
 * An app's config file exports `defineConfig(...)`, which validates and
 * sanitizes, and the config loader that every CLI command and the development
 * reload go through runs `defineConfig` on that export again. The sanitized
 * object keeps the RESOLVED retention (`auditRetention`, `webhookRetention`,
 * `webhookAuditEnabled`) and not the blocks it was resolved from (`audit`,
 * `webhooks`), so a second pass that resolved from the blocks alone put the
 * defaults back: a site that keeps its logs forever had them pruned at 90 and
 * 180 days by a development start, and `nextly webhooks:prune` pruned on the
 * default window. Both ways a sanitized config arrives again are held here:
 * the object itself, and a copy of it, which carries no sign of having been
 * sanitized.
 */
import { describe, expect, it } from "vitest";

import { defineConfig } from "../../../collections/config/define-config";
import type { NextlyConfig } from "../config";
import { sanitizeConfig } from "../config";

const DAY = 24 * 60 * 60 * 1000;

/** Configurations whose retention differs from every default. */
const CASES: Record<string, NextlyConfig> = {
  "both logs kept forever": { audit: { retention: false } },
  "a 400-day activity window": {
    audit: { retention: { activityMaxAgeMs: 400 * DAY } },
  },
  "webhook retention off, and the audit seam on": {
    webhooks: { retention: false, audit: true },
  },
  "a custom webhook window": {
    webhooks: { retention: { maxAgeMs: 365 * DAY } as never },
  },
  "everything at once, beside other blocks": {
    audit: { retention: { activityMaxAgeMs: false, authMaxAgeMs: 500 * DAY } },
    webhooks: { retention: false, audit: true },
    email: { retention: { maxAgeMs: 60 * DAY } } as never,
    rateLimit: { enabled: false },
    apiKeys: { rateLimit: { requestsPerHour: 50 } },
    auth: { allowRegistration: true, minPasswordLength: 14 },
    localization: { locales: ["en", "fr"], defaultLocale: "en" } as never,
  },
};

describe.each(Object.entries(CASES))("sanitizing twice (%s)", (_, input) => {
  it("defineConfig(defineConfig(x)) is defineConfig(x), returned as it is", () => {
    const once = defineConfig(input);
    expect(defineConfig(once)).toEqual(once);
    // Not resolved again at all: the same object comes back.
    expect(defineConfig(once)).toBe(once);
  });

  it("sanitizing a copy of a sanitized config gives the same config", () => {
    // A spread carries none of the marks a sanitized object may hold.
    const once = sanitizeConfig(input);
    expect(sanitizeConfig({ ...once } as never)).toEqual(once);
  });

  it("keeps the resolved retention the first pass made", () => {
    const once = defineConfig(input);
    const twice = sanitizeConfig({ ...defineConfig(once) } as never);
    expect(twice.auditRetention).toEqual(once.auditRetention);
    expect(twice.webhookRetention).toEqual(once.webhookRetention);
    expect(twice.webhookAuditEnabled).toBe(once.webhookAuditEnabled);
    expect(twice.emailRetention).toEqual(once.emailRetention);
  });
});
