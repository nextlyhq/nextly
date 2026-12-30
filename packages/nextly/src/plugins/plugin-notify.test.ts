/**
 * A plugin's `ctx.notify`: present only for a plugin that declares an email
 * to the owners, and sending by the declarations its start checked under the
 * name it booted as, so a plugin that declares nothing has no way to reach
 * the owners and one that renames itself can't send another's events.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineSuperAdminEmail } from "../domains/email/plugin-super-admin-email";

import { pluginNotifyOf } from "./plugin-notify";
import {
  collectSuperAdminEmails,
  publishSuperAdminEmails,
} from "./validate-super-admin-emails";

const CHANGED = defineSuperAdminEmail({
  event: "providers-changed",
  label: "AI providers changed in the config",
  why: "Content may now be sent to a new AI provider or address.",
});

afterEach(() => {
  publishSuperAdminEmails(new Map());
});

describe("a plugin's ctx.notify", () => {
  it("is absent for a plugin that declares no email, or an empty list", () => {
    expect(pluginNotifyOf(undefined, "@acme/ai")).toEqual({});
    expect(pluginNotifyOf({ contributes: {} }, "@acme/ai")).toEqual({});
    expect(
      pluginNotifyOf({ contributes: { superAdminEmails: [] } }, "@acme/ai")
    ).toEqual({});
  });

  it("is present for a plugin that declares one", () => {
    const { notify } = pluginNotifyOf(
      { contributes: { superAdminEmails: [CHANGED] } },
      "@acme/ai"
    );
    expect(typeof notify?.superAdmins).toBe("function");
  });

  it("sends only the events published for the name it booted under", async () => {
    // Published for another plugin: this one's context declares the same
    // event, but its start published nothing for it.
    publishSuperAdminEmails(
      collectSuperAdminEmails([
        {
          name: "@acme/other",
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
    // Refused before anything of the site is read, so no service is needed.
    await expect(
      notify?.superAdmins({ event: CHANGED, subject: "Hi", body: "Hello" })
    ).resolves.toEqual({ status: "invalid", problem: "undeclared-event" });
  });
});
