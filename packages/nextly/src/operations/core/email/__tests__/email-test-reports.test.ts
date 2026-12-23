/**
 * What `email test` says became of the email, for a provider set in the site's
 * code (no stored row to test), under each email rule the site's environment
 * can follow: sent as addressed, written to the log (a local site), sent to
 * the catch-all address (a staging site), or kept unsent (a held site). Only
 * the first may say "Sent ... to" the address asked.
 *
 * What separates a truthful report from a plausible broken one: the rule left
 * out of the answer, so a log or catch-all delivery reads as sent to the
 * address asked.
 */
import { describe, expect, it, vi } from "vitest";

import { createEmailNamespace } from "../../../../direct-api/namespaces/email";
import type { NextlyContext } from "../../../../direct-api/namespaces/context";
import type { EmailRule } from "../../../../domains/environments/catch-all/email-rule";
import type { OperationRunContext } from "../../../definition";
import { EMAIL_OPERATIONS } from "..";

/** The email namespace over a site whose provider is set in code, under `rule`. */
function namespaceUnder(rule: EmailRule | null, held = false) {
  const send = vi.fn(() =>
    Promise.resolve({
      success: true,
      messageId: "m-1",
      ...(held ? { held: true as const } : {}),
    })
  );
  const ctx = {
    // A trusted instance: the permission is the run path's, tested elsewhere.
    defaultConfig: { overrideAccess: true },
    emailProviderService: { getDefaultProvider: () => Promise.resolve(null) },
    emailSendService: {
      isConfigured: () => Promise.resolve(true),
      emailRuleInEffect: () => Promise.resolve(rule),
      send,
    },
  } as unknown as NextlyContext;
  return { email: createEmailNamespace(ctx), send };
}

const emailTest = EMAIL_OPERATIONS.find(op => op.id === "email.test");
if (emailTest === undefined) throw new Error("email.test is in core's list");

/** The operation's run and its text, over the namespace `email`. */
async function reportOf(
  email: ReturnType<typeof namespaceUnder>["email"]
): Promise<string> {
  const context = {
    door: "local",
    access: { kind: "person", person: { id: "ada", name: "Ada" } },
    site: { nextly: { email } },
    plan: null,
  } as unknown as OperationRunContext;
  const result = await emailTest!.run(context, { to: "dana@example.com" });
  return emailTest!.text!(result as never, { color: false, again: [] }).join(
    "\n"
  );
}

describe("email test's report for a provider set in code", () => {
  it("says sent, to the address asked, where the site sends as addressed (control)", async () => {
    const { email, send } = namespaceUnder({
      environment: "production",
      route: "normal",
    });
    const sent = await email.sendTest({ to: "dana@example.com" });
    expect(sent).toMatchObject({ success: true, to: "dana@example.com" });
    expect(sent.rule).toBeUndefined();
    expect(await reportOf(email)).toBe(
      "Sent one test email to dana@example.com."
    );
    expect(send).toHaveBeenCalled();
  });

  it("says it was written to the log, not sent, on a site whose rule logs", async () => {
    const { email } = namespaceUnder({ environment: "local", route: "log" });
    const sent = await email.sendTest({ to: "dana@example.com" });
    expect(sent.rule?.route).toBe("log");
    const report = await reportOf(email);
    expect(report).toMatch(/written to the log, not sent/);
    expect(report).not.toMatch(/^Sent/);
  });

  it("names the catch-all address it went to, on a site whose rule sends there", async () => {
    const { email } = namespaceUnder({
      environment: "staging",
      route: "catch-all",
      address: "inbox@staging.example",
    });
    const sent = await email.sendTest({ to: "dana@example.com" });
    expect(sent).toMatchObject({ to: "inbox@staging.example" });
    const report = await reportOf(email);
    expect(report).toContain("catch-all address inbox@staging.example");
    expect(report).not.toContain("dana@example.com");
  });

  it("says it was kept unsent on a held site", async () => {
    const { email } = namespaceUnder(null, true);
    expect(await reportOf(email)).toMatch(/kept unsent/);
  });
});
