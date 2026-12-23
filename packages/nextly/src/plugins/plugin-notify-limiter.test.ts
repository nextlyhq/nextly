/**
 * The limiter behind a plugin's `ctx.notify`: built once per context, on the
 * database limit store, even when two first sends arrive at once, so both
 * sends, and the release of either, use one limiter.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineSuperAdminEmail } from "../domains/email/plugin-super-admin-email";

import { pluginNotifyOf } from "./plugin-notify";
import {
  collectSuperAdminEmails,
  publishSuperAdminEmails,
} from "./validate-super-admin-emails";

/** How many limiters were built, and the deps each was built from. */
const built = vi.hoisted(() => ({ count: 0, deps: [] as unknown[] }));

vi.mock("../domains/limits/plugin-super-admin-email-limits", async () => ({
  ...(await vi.importActual<
    typeof import("../domains/limits/plugin-super-admin-email-limits")
  >("../domains/limits/plugin-super-admin-email-limits")),
  createPluginSuperAdminEmailLimits: (deps: unknown) => {
    built.count += 1;
    built.deps.push(deps);
    return {
      // Refused, so the send stops before anything is written.
      reserve: async () => ({
        status: "refused",
        retryAfterMs: 1000,
        refusedBy: ["plugin"],
        entries: [],
      }),
      release: async () => ({ status: "done" }),
      shared: true,
    };
  },
}));

vi.mock("./limits/plugin-limits", () => ({
  ownerEmailLimiterDeps: () => ({ store: "the database store" }),
}));

vi.mock("../domains/environments/current", () => ({
  currentSiteEnvironment: async () => ({
    environment: "production",
    held: false,
  }),
}));

vi.mock("../domains/email/staff-addresses", () => ({
  ownerAddresses: async () => [{ id: "owner-1", email: "owner@example.com" }],
}));

vi.mock("../di/service-access", async importOriginal => ({
  ...(await importOriginal<typeof import("../di/service-access")>()),
  getService: (name: string) =>
    ({
      adapter: { transactionOpenInFlow: () => false },
      metaService: { getEntry: async () => ({ present: false }) },
      emailService: { isConfigured: async () => true },
      generalSettingsService: {
        getSettings: async () => ({ applicationName: "Acme" }),
      },
    })[name],
}));

const CHANGED = defineSuperAdminEmail({
  event: "providers-changed",
  label: "AI providers changed",
  why: "Content may go somewhere new.",
});

afterEach(() => {
  publishSuperAdminEmails(new Map());
  built.count = 0;
  built.deps = [];
});

describe("the limiter behind ctx.notify", () => {
  it("is built once, on the owner-email store, for two first sends at once", async () => {
    publishSuperAdminEmails(
      collectSuperAdminEmails([
        {
          name: "@acme/ai",
          version: "1.0.0",
          nextly: "*",
          contributes: { superAdminEmails: [CHANGED] },
        },
      ])
    );
    const { notify } = pluginNotifyOf(
      { contributes: { superAdminEmails: [CHANGED] } },
      "@acme/ai"
    );
    const input = { event: CHANGED, subject: "Changed", body: "Added one" };
    const results = await Promise.all([
      notify?.superAdmins(input),
      notify?.superAdmins(input),
    ]);
    expect(results.map(result => result?.status)).toEqual([
      "refused",
      "refused",
    ]);
    expect(built.count).toBe(1);
    expect(built.deps).toEqual([{ store: "the database store" }]);
  });
});
