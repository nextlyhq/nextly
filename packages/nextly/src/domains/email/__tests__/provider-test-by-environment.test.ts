/**
 * A provider's test follows the email rule of the site's environment, as
 * every send does: a local site, and a staging site with no catch-all
 * address, write it to the log without building the provider; a staging site
 * sends it through the provider to its catch-all address alone, naming the
 * person who asked; production sends it to that person, as today. The
 * delivery log records where it went, and the result says under which rule.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getCoreSchema } from "../../../schemas";
import type { Logger } from "../../../services/shared";
import { createTableBody } from "../../schema/pipeline/sql-templates/create-table-body";
import type { EmailRule } from "../../environments/catch-all/email-rule";
import type { EmailDeliveryInput } from "../delivery-record";
import { defineEmailProvider } from "../provider-definition";
import type { EmailDeliveryService } from "../services/email-delivery-service";
import { getEmailProviderRegistry } from "../services/email-provider-registry";
import { EmailProviderService } from "../services/email-provider-service";
import type { EmailProviderAdapter } from "../types";

vi.mock("../../../lib/env", () => ({
  env: {
    NEXTLY_SECRET: "test-secret-that-is-long-enough-for-derivation",
    DB_DIALECT: "sqlite",
    DATABASE_URL: undefined,
    NODE_ENV: "test",
  },
}));

const TYPE = "capturing-provider-test";
const PERSON = "maria@harborcafe.com";

const logger: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

type Sent = Parameters<EmailProviderAdapter["send"]>[0];

let calls: Sent[];
let built: number;
let lines: string[];
let recorded: EmailDeliveryInput[];
let sqlite: Database.Database;

function makeAdapter(db: ReturnType<typeof drizzle>): DrizzleAdapter {
  return {
    dialect: "sqlite" as const,
    getDrizzle: () => db,
    getCapabilities: () => ({ dialect: "sqlite" as const }),
    connect: async () => {},
    disconnect: async () => {},
    executeQuery: async () => [],
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  } as unknown as DrizzleAdapter;
}

/** Rendered from the shipped core schema, never hand-copied DDL. */
function createEmailProvidersTable(db: Database.Database): void {
  const spec = getCoreSchema("sqlite").tables.find(
    table => table.name === "email_providers"
  );
  if (!spec) expect.fail("email_providers is absent from the core schema");
  db.exec(
    `CREATE TABLE "email_providers" (\n${createTableBody(spec, (id: string) => `"${id}"`)}\n)`
  );
}

beforeEach(() => {
  calls = [];
  built = 0;
  lines = [];
  recorded = [];
  sqlite = new Database(":memory:");
  createEmailProvidersTable(sqlite);
  getEmailProviderRegistry().register(
    defineEmailProvider({
      type: TYPE,
      label: "Capturing",
      configFields: [],
      parseConfig: input => input as Record<string, unknown>,
      createAdapter: () => {
        built += 1;
        return {
          send: options => {
            calls.push(options);
            return Promise.resolve({
              success: true,
              messageId: "<t1@mx.test>",
            });
          },
        };
      },
    })
  );
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  sqlite.close();
  getEmailProviderRegistry().reset();
  vi.restoreAllMocks();
});

/** A saved provider of the capturing kind, and a service following `rule`. */
async function setUp(rule?: EmailRule) {
  const deliveries = {
    record: (row: EmailDeliveryInput) => {
      recorded.push(row);
      return Promise.resolve();
    },
  } as unknown as EmailDeliveryService;
  const service = new EmailProviderService(
    makeAdapter(drizzle({ client: sqlite })),
    logger,
    deliveries,
    rule === undefined ? undefined : { now: () => Promise.resolve(rule) }
  );
  const created = await service.createProvider({
    name: "Harbor mail",
    type: TYPE,
    fromEmail: "hello@harborcafe.com",
    fromName: null,
    configuration: {},
    isDefault: true,
    isActive: true,
  });
  built = 0;
  return { service, id: created.id };
}

describe("a provider's test on a local site", () => {
  const LOCAL: EmailRule = { environment: "local", route: "log" };

  it("is written to the log, naming the local site, and the provider is never built", async () => {
    const { service, id } = await setUp(LOCAL);
    const result = await service.testProvider(id, PERSON);
    expect(built).toBe(0);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toContain(
      "[nextly/email] message written to the log (local site):"
    );
    expect(result).toEqual({ success: true, to: PERSON, rule: LOCAL });
  });

  it("is recorded as written to the log for the person who asked", async () => {
    const { service, id } = await setUp(LOCAL);
    await service.testProvider(id, PERSON);
    expect(recorded).toEqual([
      expect.objectContaining({
        to: PERSON,
        providerId: null,
        providerType: "log",
        providerOrigin: "code",
        status: "sent",
      }),
    ]);
  });
});

describe("a provider's test on a staging site", () => {
  const STAGING: EmailRule = {
    environment: "staging",
    route: "catch-all",
    address: "qa@harborcafe.com",
  };

  it("goes through the provider to the catch-all address alone, naming the person", async () => {
    const { service, id } = await setUp(STAGING);
    const result = await service.testProvider(id, PERSON);
    expect(calls).toHaveLength(1);
    expect(calls[0].to).toBe("qa@harborcafe.com");
    expect(calls[0].html).toContain(`To: ${PERSON}`);
    expect(calls[0].html).toContain("This is a test email from your");
    expect(result).toEqual({
      success: true,
      to: "qa@harborcafe.com",
      rule: STAGING,
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        to: "qa@harborcafe.com",
        providerType: TYPE,
        status: "sent",
      }),
    ]);
  });

  it("is written to the log, naming the staging site, with no catch-all address", async () => {
    const rule: EmailRule = { environment: "staging", route: "log" };
    const { service, id } = await setUp(rule);
    const result = await service.testProvider(id, PERSON);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toContain("(staging site):");
    expect(result).toEqual({ success: true, to: PERSON, rule });
  });
});

describe("a provider's test on a production site", () => {
  it.each([
    [
      "following its rule",
      { environment: "production", route: "normal" } as EmailRule,
    ],
    ["built without a rule", undefined],
  ])("goes to the person who asked, %s", async (_name, rule) => {
    const { service, id } = await setUp(rule);
    const result = await service.testProvider(id, PERSON);
    expect(calls.map(sent => [sent.to, sent.html])).toEqual([
      [
        PERSON,
        "<p>This is a test email from your <strong>Harbor mail</strong> email provider.</p><p>If you received this, your provider is configured correctly.</p>",
      ],
    ]);
    // As today: a production site's answer names no rule.
    expect(result).toEqual({ success: true, to: PERSON });
    expect(recorded).toEqual([
      expect.objectContaining({
        to: PERSON,
        providerId: id,
        providerType: TYPE,
      }),
    ]);
  });
});
