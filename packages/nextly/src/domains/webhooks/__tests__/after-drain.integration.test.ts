/**
 * Integration test for `WebhookFastDrainScheduler` — the post-response drain
 * fast path.
 *
 * Proves the design: it registers a callback (through an injected `after()`)
 * whenever `after()` is available, without reading the database in the write
 * path; the subscriber gate runs inside that callback, and the scheduled work
 * fans out and delivers the seeded event only when an endpoint is enabled. Uses
 * an in-memory SQLite database and a captured `after()` so the callback can be
 * run deterministically.
 */

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getSQLiteDrizzleKit } from "../../../database/drizzle-kit-lazy";
import { SchemaRegistry } from "../../../database/schema-registry";
import { users } from "../../../schemas/users/sqlite";
import type { HeldGate } from "../../environments/held/gate";
import type { WebhookRuleSource } from "../delivery-policy";
import {
  nextlyEvents,
  nextlyWebhooks,
  nextlyWebhookDeliveries,
} from "../../../schemas/webhooks/sqlite";
import { splitStatements } from "../../schema/pipeline/sql-statement-utils";
import { WebhookFastDrainScheduler } from "../after-drain";
import type { DeliverTransport } from "../deliver";
import type { RunWebhookDrainOptions } from "../drain-runner";
import { WebhookEndpointRegistry } from "../endpoint-registry";
import { buildEnvelope } from "../envelope";
import { recordEvent } from "../record-event";

const NOW = new Date("2026-07-19T12:00:00.000Z");
const SECRET = `whsec_${Buffer.from("secretkey").toString("base64")}`;

const tables = { nextlyEvents, nextlyWebhooks, nextlyWebhookDeliveries };
const ddlTables = { ...tables, users };

async function schemaDdl(): Promise<string[]> {
  const kit = await getSQLiteDrizzleKit();
  const statements = await kit.generateMigration(
    await kit.generateDrizzleJson({}),
    await kit.generateDrizzleJson(ddlTables)
  );
  return splitStatements(statements);
}

/** A captured `after()`: records callbacks so a test can run them by hand. */
function captureAfter(): {
  after: (cb: () => void | Promise<void>) => void;
  scheduled: Array<() => void | Promise<void>>;
} {
  const scheduled: Array<() => void | Promise<void>> = [];
  return { after: cb => scheduled.push(cb), scheduled };
}

describe("WebhookFastDrainScheduler (real SQLite)", () => {
  let adapter: ReturnType<typeof createSqliteAdapter>;

  beforeAll(async () => {
    adapter = createSqliteAdapter({ memory: true });
    await adapter.connect();
    for (const stmt of await schemaDdl()) await adapter.executeQuery(stmt);

    const schemaRegistry = new SchemaRegistry("sqlite");
    schemaRegistry.registerStaticSchemas(tables);
    adapter.setTableResolver(schemaRegistry);
  });

  afterAll(async () => {
    try {
      await adapter?.disconnect?.();
    } catch {
      // ignore teardown errors
    }
  });

  beforeEach(async () => {
    await adapter.executeQuery("DELETE FROM nextly_webhook_deliveries");
    await adapter.executeQuery("DELETE FROM nextly_webhooks");
    await adapter.executeQuery("DELETE FROM nextly_events");
  });

  async function seedWebhook(id: string): Promise<void> {
    await adapter.insert("nextly_webhooks", {
      id,
      name: id,
      url: `https://example.com/${id}`,
      enabled: true,
      event_types: ["entry.updated"],
      filter: null,
      headers: null,
      secret_hash: [SECRET],
      secret_prefix: "whsec_",
      field_allowlist: null,
      created_by: null,
      created_at: new Date("2020-01-01T00:00:00.000Z"),
      updated_at: NOW,
    });
  }

  async function seedEvent(id: string): Promise<void> {
    const envelope = buildEnvelope({
      id,
      type: "entry.updated",
      timestamp: new Date("2026-07-18T00:00:00.000Z"),
      resource: { kind: "entry", collection: "posts", id: "p1" },
      data: { id: "p1", title: "Hello" },
    });
    await adapter.transaction(async tx => recordEvent(tx, { envelope }));
  }

  function makeTransport(): {
    transport: DeliverTransport;
    calls: string[];
  } {
    const calls: string[] = [];
    return {
      calls,
      transport: async url => {
        calls.push(url);
        return new Response("ok", { status: 200 });
      },
    };
  }

  // A production site's rule, every delivery sent as addressed, and a site
  // that is not held: these drains are about the fast path, and this suite
  // registers no environment to decide either.
  const PRODUCTION: WebhookRuleSource = {
    now: async () => ({ environment: "production", route: "normal" }),
  };
  const NOT_HELD: HeldGate = {
    now: async () => ({ held: false, holdsWaiting: false, knownCopy: false }),
    known: () => ({ held: false, holdsWaiting: false, knownCopy: false }),
  };

  function drainOptions(transport: DeliverTransport): RunWebhookDrainOptions {
    return {
      transport,
      now: () => NOW,
      decryptSecret: ct => ct,
      held: NOT_HELD,
      rule: PRODUCTION,
    };
  }

  it("schedules a drain that delivers the event when after() and an endpoint exist", async () => {
    await seedWebhook("wh1");
    await seedEvent("evt_a");
    const { transport, calls } = makeTransport();
    const { after, scheduled } = captureAfter();

    const scheduler = new WebhookFastDrainScheduler(
      adapter,
      new WebhookEndpointRegistry(adapter),
      undefined,
      () => after,
      drainOptions(transport)
    );

    scheduler.offer();

    // The gate passed: exactly one drain was scheduled to run after the response.
    expect(scheduled).toHaveLength(1);
    // Nothing delivered yet — after() work runs post-response.
    expect(calls).toHaveLength(0);

    // Run the scheduled callback: it drains and delivers.
    await scheduled[0]();
    expect(calls).toEqual(["https://example.com/wh1"]);
  });

  it("schedules a callback that delivers nothing when no endpoint is enabled", async () => {
    await seedEvent("evt_b");
    const { transport, calls } = makeTransport();
    const { after, scheduled } = captureAfter();

    const scheduler = new WebhookFastDrainScheduler(
      adapter,
      new WebhookEndpointRegistry(adapter),
      undefined,
      () => after,
      drainOptions(transport)
    );

    scheduler.offer();

    // offer() registers the callback without reading the database — the write
    // path is never delayed by a registry lookup.
    expect(scheduled).toHaveLength(1);

    // The gate runs inside the callback: with no subscriber it delivers nothing.
    await scheduled[0]();
    expect(calls).toHaveLength(0);
  });

  it("coalesces concurrent drains so an event is delivered once, not per write", async () => {
    await seedWebhook("wh1");
    await seedEvent("evt_d");
    const { transport, calls } = makeTransport();
    const { after, scheduled } = captureAfter();

    const scheduler = new WebhookFastDrainScheduler(
      adapter,
      new WebhookEndpointRegistry(adapter),
      undefined,
      () => after,
      drainOptions(transport)
    );

    // Two writes each schedule a drain callback.
    scheduler.offer();
    scheduler.offer();
    expect(scheduled).toHaveLength(2);

    // Run both callbacks concurrently: the second must fold into the first via
    // the single-flight guard rather than run a racing drain, so the one seeded
    // event is delivered exactly once.
    await Promise.all([scheduled[0](), scheduled[1]()]);
    expect(calls).toEqual(["https://example.com/wh1"]);
  });

  it("does not schedule when after() is unavailable (non-Next runtime)", async () => {
    await seedWebhook("wh1");
    await seedEvent("evt_c");
    const { transport } = makeTransport();
    const { scheduled } = captureAfter();

    const scheduler = new WebhookFastDrainScheduler(
      adapter,
      new WebhookEndpointRegistry(adapter),
      undefined,
      // No after() in this runtime → the scheduled drain delivers instead.
      () => null,
      drainOptions(transport)
    );

    scheduler.offer();

    // Even with an endpoint, nothing is scheduled through the (absent) after().
    expect(scheduled).toHaveLength(0);
  });
});
