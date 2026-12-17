/**
 * Every send follows the email rule of the site's environment, asked in front
 * of it: a local site, and a staging site with no catch-all address, write
 * every email to the log whatever provider is set up; a staging site with one
 * sends every email to it alone, through its provider, naming who it was
 * meant for, after the `email.beforeSend` filters have run; production sends
 * as addressed. What a send reports and records is the message that went out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  FilterSeams,
  getFilterRegistry,
  resetFilterRegistry,
  type EmailPayloadFilterValue,
} from "../../../filters";
import type { Logger } from "../../../services/shared";
import type { EmailRule } from "../../environments/catch-all/email-rule";
import type { EmailDeliveryInput } from "../delivery-record";
import { defineEmailProvider } from "../provider-definition";
import type { EmailDeliveryService } from "../services/email-delivery-service";
import { getEmailProviderRegistry } from "../services/email-provider-registry";
import type { EmailProviderService } from "../services/email-provider-service";
import { EmailService, type TestDelivery } from "../services/email-service";
import type { EmailTemplateService } from "../services/email-template-service";
import type { EmailProviderAdapter } from "../types";

const TYPE = "capturing-for-environment-test";

type Sent = Parameters<EmailProviderAdapter["send"]>[0];

const LOCAL: EmailRule = { environment: "local", route: "log" };
const STAGING_NO_INBOX: EmailRule = { environment: "staging", route: "log" };
const STAGING: EmailRule = {
  environment: "staging",
  route: "catch-all",
  address: "qa@harborcafe.com",
};
const PRODUCTION: EmailRule = { environment: "production", route: "normal" };

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

let calls: Sent[];
/** The id the capturing provider answers with. */
let messageId: string;
let lines: string[];
let recorded: EmailDeliveryInput[];

beforeEach(() => {
  calls = [];
  messageId = "<m1@mx.test>";
  lines = [];
  recorded = [];
  resetFilterRegistry();
  getEmailProviderRegistry().reset();
  getEmailProviderRegistry().register(
    defineEmailProvider({
      type: TYPE,
      label: "Capturing",
      configFields: [],
      parseConfig: input => input as Record<string, unknown>,
      // Takes every `to` in one message, so one send is one call.
      createAdapter: () => ({
        maxToPerMessage: 50,
        send: options => {
          calls.push(options);
          return Promise.resolve({ success: true, messageId });
        },
      }),
    })
  );
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  getEmailProviderRegistry().reset();
  resetFilterRegistry();
  vi.restoreAllMocks();
});

/** The site's configured default provider: one of the capturing kind. */
const DEFAULT_PROVIDER = {
  id: "provider-1",
  name: "Harbor mail",
  type: TYPE,
  configuration: {},
  fromEmail: "hello@harborcafe.com",
  fromName: null,
  isActive: true,
  isDefault: true,
};

/** A service with that provider set up, following `rule` where one is given. */
function service(rule?: EmailRule | (() => Promise<EmailRule>)): EmailService {
  const providerService = {
    getDefaultProviderDecrypted: vi.fn().mockResolvedValue(DEFAULT_PROVIDER),
    // A provider named by id is found only while it exists: one gone since
    // can't be read, as a deleted provider's id can't.
    getProviderDecrypted: vi.fn((id: string) =>
      id === DEFAULT_PROVIDER.id
        ? Promise.resolve(DEFAULT_PROVIDER)
        : Promise.reject(new Error(`no provider ${id}`))
    ),
  } as unknown as EmailProviderService;
  const deliveries = {
    recordAll: (rows: EmailDeliveryInput[]) => {
      recorded.push(...rows);
      return Promise.resolve();
    },
  } as unknown as EmailDeliveryService;
  return new EmailService(
    {
      getDrizzle: () => ({}),
      dialect: "sqlite",
    } as unknown as DrizzleAdapter,
    logger,
    providerService,
    {} as EmailTemplateService,
    undefined,
    undefined,
    deliveries,
    undefined,
    undefined,
    rule === undefined
      ? undefined
      : {
          now: typeof rule === "function" ? rule : () => Promise.resolve(rule),
        }
  );
}

const ORDER = {
  to: ["alice@customer.example", "bob@customer.example"],
  cc: ["carol@customer.example"],
  bcc: ["dan@customer.example"],
  subject: "Your order",
  html: "<p>Thanks</p>",
};

describe("a send on a local site", () => {
  it("is written to the log, naming the local site, and reaches no provider", async () => {
    let told: TestDelivery | undefined;
    const result = await service(LOCAL).send(ORDER, {
      provider: delivery => {
        told = delivery;
      },
    });
    expect(calls).toEqual([]);
    expect(result.success).toBe(true);
    expect(result.messageId).toMatch(/^log-/);
    expect(lines.join("\n")).toContain(
      "[nextly/email] message written to the log (local site):"
    );
    expect(told).toEqual({
      provider: "Log (no delivery)",
      type: "log",
      delivers: false,
      rule: LOCAL,
    });
  });

  it("records each recipient as written to the log, with the From the provider would use", async () => {
    await service(LOCAL).send(ORDER);
    // In any order: the log takes one `to` per message, as it always has.
    const rows = recorded.map(row => [row.to, row.providerType, row.status]);
    expect(rows.sort()).toEqual([
      ["alice@customer.example", "log", "sent"],
      ["bob@customer.example", "log", "sent"],
      ["carol@customer.example", "log", "sent"],
      ["dan@customer.example", "log", "sent"],
    ]);
    expect(lines.join("\n")).toContain("hello@harborcafe.com");
  });

  it("is written to the log even when a provider it names can't be used here", async () => {
    const result = await service(LOCAL).send({
      ...ORDER,
      providerId: "provider-gone",
    });
    expect(result.success).toBe(true);
    expect(calls).toEqual([]);
    expect(result.messageId).toMatch(/^log-/);
  });

  it("refuses a send naming a provider that can't be used, where the site sends as addressed", async () => {
    // The control: the same send on a production site reaches the lookup,
    // and its failure is the caller's.
    await expect(
      service(PRODUCTION).send({ ...ORDER, providerId: "provider-gone" })
    ).rejects.toThrow("no provider provider-gone");
  });
});

describe("a send on a staging site", () => {
  it("goes to the catch-all address alone, through the site's provider, naming who it was meant for", async () => {
    const result = await service(STAGING).send(ORDER);
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(1);
    const [sent] = calls;
    expect(sent.to).toBe("qa@harborcafe.com");
    expect(sent.toList).toBeUndefined();
    expect(sent.cc).toBeUndefined();
    expect(sent.bcc).toBeUndefined();
    expect(sent.text).toContain(
      "To: alice@customer.example, bob@customer.example\nCc: carol@customer.example\nBcc: dan@customer.example"
    );
    expect(sent.html).toContain("Sent from a staging site to its test inbox.");
  });

  it("keeps no provider id that carries a recipient the message names", async () => {
    messageId = "<delivery-alice@customer.example>";
    const result = await service(STAGING).send(ORDER);
    expect(result.success).toBe(true);
    expect(result.messageId).toBeUndefined();
    expect(recorded.map(row => row.messageId)).toEqual([null]);
  });

  it("records the catch-all address as the one recipient, through the site's provider", async () => {
    await service(STAGING).send(ORDER);
    expect(
      recorded.map(row => [row.to, row.recipientKind, row.providerType])
    ).toEqual([["qa@harborcafe.com", "to", TYPE]]);
  });

  it("redirects a recipient a filter added, and names it too", async () => {
    getFilterRegistry().addFilter(
      FilterSeams.EmailBeforeSend,
      (value: EmailPayloadFilterValue) => ({
        ...value,
        bcc: [...(value.bcc ?? []), "audit@partner.example"],
      })
    );
    await service(STAGING).send({
      to: "alice@customer.example",
      subject: "S",
      html: "<p>x</p>",
    });
    expect(calls.map(sent => [sent.to, sent.bcc])).toEqual([
      ["qa@harborcafe.com", undefined],
    ]);
    expect(calls[0].text).toContain("Bcc: audit@partner.example");
  });

  it("is written to the log, naming the staging site, when no catch-all address is set", async () => {
    const result = await service(STAGING_NO_INBOX).send(ORDER);
    expect(calls).toEqual([]);
    expect(result.messageId).toMatch(/^log-/);
    expect(lines.join("\n")).toContain(
      "[nextly/email] message written to the log (staging site):"
    );
  });
});

describe("a send on a production site", () => {
  it.each([
    ["following its rule", PRODUCTION],
    ["built without a rule", undefined],
  ] as const)("goes as addressed, %s", async (_name, rule) => {
    await service(rule).send(ORDER);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      to: "alice@customer.example",
      toList: ["alice@customer.example", "bob@customer.example"],
      cc: ["carol@customer.example"],
      bcc: ["dan@customer.example"],
      html: "<p>Thanks</p>",
    });
  });
});

describe("the rule in front of every send", () => {
  it("is asked once per send, so a changed address applies to the next email", async () => {
    let rule: EmailRule = STAGING;
    const site = service(() => Promise.resolve(rule));
    await site.send({
      to: "alice@customer.example",
      subject: "S",
      html: "<p>x</p>",
    });
    rule = { ...STAGING, address: "qa2@harborcafe.com" };
    await site.send({
      to: "alice@customer.example",
      subject: "S",
      html: "<p>x</p>",
    });
    expect(calls.map(sent => sent.to)).toEqual([
      "qa@harborcafe.com",
      "qa2@harborcafe.com",
    ]);
  });

  it("sends nothing when it can't be decided", async () => {
    const site = service(() => Promise.reject(new Error("database down")));
    await expect(site.send(ORDER)).rejects.toThrow("database down");
    expect(calls).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it.each([
    [LOCAL, { provider: "Log (no delivery)", type: "log", delivers: false }],
    [
      STAGING_NO_INBOX,
      { provider: "Log (no delivery)", type: "log", delivers: false },
    ],
    [STAGING, { provider: "Harbor mail", type: TYPE, delivers: true }],
  ] as const)(
    "says, before a test is sent, who would deliver it and under %o",
    async (rule, expected) => {
      expect(await service(rule).testDelivery()).toEqual({ ...expected, rule });
    }
  );

  it("names no rule on a production site, whose answer stays as it was", async () => {
    expect(await service(PRODUCTION).testDelivery()).toEqual({
      provider: "Harbor mail",
      type: TYPE,
      delivers: true,
    });
  });

  it("is the rule the email screens are told", async () => {
    expect(await service(STAGING).emailRuleInEffect()).toEqual(STAGING);
    expect(await service().emailRuleInEffect()).toBeNull();
  });
});
