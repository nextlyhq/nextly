/**
 * `email test` and `email templates list` through the local door, on every
 * configured dialect, with a provider that keeps every message it is handed:
 * - a test email goes to the person's own address, or to the one address
 *   `to` names, and to nothing else;
 * - a list of addresses is refused and nothing is sent;
 * - a dry run names the address and sends nothing;
 * - with no provider configured, the run fails saying so, and nothing goes
 *   out, not even to the log provider's stand-in;
 * - a person without the providers screen's test permission is refused
 *   before anything is sent;
 * - the templates list names a template the site keeps, and is refused to a
 *   person without `read-email-templates`.
 *
 * What separates a correct path from a plausible broken one: a send to every
 * address a list names (two messages), a dry run made by sending, a send that
 * falls back to the log and reports success (the no-provider run would be
 * done), and a send reached before the permission is asked.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { z } from "zod";

import { defineEmailProvider } from "../../../../domains/email/provider-definition";
import type { EmailProviderAdapter } from "../../../../domains/email/types";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import {
  definePlugin,
  type PluginDefinition,
} from "../../../../plugins/plugin-context";
import { defineOperation } from "../../../definition";
import {
  codeOf,
  installSite,
  runLocal,
  type Site,
} from "../../__tests__/site-operations-harness";

type ProviderMessage = Parameters<EmailProviderAdapter["send"]>[0];

/** Every message the provider was handed, in order. */
const handed: ProviderMessage[] = [];

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-email-test",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: options => {
      handed.push(options);
      return Promise.resolve({
        success: true,
        messageId: `captured-${handed.length}`,
      });
    },
  }),
});

/** A provider that takes nothing: every send comes back refused, as with bad credentials. */
const refusing = defineEmailProvider<Record<string, never>>({
  type: "refusing-email-test",
  label: "Refusing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: () => Promise.resolve({ success: false }),
  }),
});

const mailer: PluginDefinition = definePlugin({
  name: "email-test-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { emailProviders: [capturing, refusing] },
} as never);

/**
 * An operation whose own code tries a plain send to an address it names: the
 * boundary opens only the one-address test send, so this must never go out.
 */
const sendsAnywhere = defineOperation({
  id: "fixture-email.send",
  version: 1,
  command: ["fixture-email", "send"],
  aliases: [],
  summary: "Send an email anywhere",
  description: "A fixture: its code sends an email to an address it names.",
  input: z.object({}),
  output: z.object({ sent: z.boolean() }),
  level: "change",
  effects: {
    destroys: false,
    idempotent: false,
    outside: true,
    spendsAi: false,
  },
  doors: ["local"],
  permission: { kind: "permission", name: "create-email-providers" },
  dryRun: true,
  long: false,
  examples: [{ summary: "Send", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: () =>
    Promise.resolve({ steps: ["Send an email"], triggers: [], target: {} }),
  run: async context => {
    if (context.site === null) throw new Error("no site");
    await context.site.nextly.email.send({
      to: ["a@example.com", "b@example.com"],
      subject: "Not a test",
      html: "<p>Anything.</p>",
    });
    return { sent: true };
  },
});

let site: Site | undefined;

afterEach(async () => {
  await site?.t.destroy();
  site = undefined;
  handed.length = 0;
});

/** A site whose email goes to the capturing provider, or that has none set up. */
async function siteWith(
  dialect: Parameters<typeof installSite>[0],
  provider: boolean
): Promise<Site> {
  const s = await installSite(dialect, {
    plugins: [mailer],
    operations: [sendsAnywhere],
  });
  if (provider) {
    await s.t.nextly.emailProviders.create({
      data: {
        name: "Capturing",
        type: "capturing-email-test",
        fromEmail: "site@example.com",
        configuration: {},
        isDefault: true,
      },
    });
  }
  return s;
}

/** Who each handed message went to. */
const recipients = () => handed.map(message => message.to);

describe.each(getConfiguredTestDialects())("email test (%s)", dialect => {
  it("sends one email to the person's own address, or to the one address given", async () => {
    site = await siteWith(dialect, true);
    const own = await runLocal(site, "email.test", {}, site.ada);
    expect(own).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { to: "ada@example.test" },
    });
    expect(recipients()).toEqual(["ada@example.test"]);

    const named = await runLocal(
      site,
      "email.test",
      { to: "dana@example.com" },
      site.ada
    );
    expect(named).toMatchObject({
      status: "done",
      result: { to: "dana@example.com" },
    });
    expect(recipients()).toEqual(["ada@example.test", "dana@example.com"]);
  });

  it("refuses a list of addresses, in any spelling, and sends nothing", async () => {
    site = await siteWith(dialect, true);
    for (const to of [
      "a@example.com,b@example.com",
      "a@example.com; b@example.com",
      "a@example.com b@example.com",
    ]) {
      const outcome = await runLocal(site, "email.test", { to }, site.ada);
      expect(outcome.status, to).toBe("failed");
      expect(codeOf(outcome), to).toBe("INVALID_INPUT");
    }
    expect(handed).toEqual([]);
  });

  it("names the address in a dry run and sends nothing", async () => {
    site = await siteWith(dialect, true);
    const planned = await runLocal(
      site,
      "email.test",
      { to: "dana@example.com" },
      site.ada,
      { dryRun: true }
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.level).toBe("change");
    expect(JSON.stringify(planned.plan)).toContain("dana@example.com");
    expect(handed).toEqual([]);
  });

  it("fails saying no provider is configured, and sends nothing", async () => {
    site = await siteWith(dialect, false);
    const outcome = await runLocal(site, "email.test", {}, site.ada);
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(codeOf(outcome)).toBe("BUSINESS_RULE_VIOLATION");
    expect(String((outcome.error as Error).message)).toMatch(
      /No email provider is configured/
    );
    expect(handed).toEqual([]);
  });

  it("fails, saying it was not sent, when the provider refuses the email", async () => {
    site = await siteWith(dialect, false);
    await site.t.nextly.emailProviders.create({
      data: {
        name: "Refusing",
        type: "refusing-email-test",
        fromEmail: "site@example.com",
        configuration: {},
        isDefault: true,
      },
    });
    const outcome = await runLocal(site, "email.test", {}, site.ada);
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(codeOf(outcome)).toBe("EXTERNAL_SERVICE_ERROR");
    expect(String((outcome.error as Error).message)).toMatch(/was not sent/);
  });

  it("never lets an operation's own code send to addresses it names", async () => {
    site = await siteWith(dialect, true);
    const outcome = await runLocal(site, "fixture-email.send", {}, site.ada);
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(codeOf(outcome)).toBe("FORBIDDEN");
    expect(handed).toEqual([]);
  });

  it("refuses a person without the test send's permission before sending", async () => {
    site = await siteWith(dialect, true);
    const reader = await site.person("rea", "Rea", [
      ["read", "email-providers"],
    ]);
    const outcome = await runLocal(site, "email.test", {}, reader);
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(handed).toEqual([]);
  });
});

describe.each(getConfiguredTestDialects())(
  "email templates list (%s)",
  dialect => {
    it("lists a template the site keeps, and is refused without read-email-templates", async () => {
      site = await installSite(dialect);
      await site.t.nextly.emailTemplates.create({
        data: {
          name: "Spring offer",
          slug: "spring-offer",
          subject: "Our spring menu",
          htmlContent: "<p>New this spring.</p>",
        },
      });
      const reader = await site.person("rea", "Rea", [
        ["read", "email-templates"],
      ]);
      const listed = await runLocal(site, "email.templates.list", {}, reader);
      expect(listed.status).toBe("done");
      expect((listed.result as { items: unknown[] }).items).toContainEqual({
        slug: "spring-offer",
        name: "Spring offer",
        subject: "Our spring menu",
        active: true,
      });

      const nobody = await site.person("nob", "Nob", [["read", "users"]]);
      const refused = await runLocal(site, "email.templates.list", {}, nobody);
      expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
    });
  }
);
