/**
 * `nextly webhooks prune` keeps to the webhook retention the app's
 * configuration sets, on every dialect: run as a shell runs it, against a
 * project whose `nextly.config.ts` exports `defineConfig(...)` as every app's
 * does, with nothing about the configuration mocked.
 *
 * The loader once took that export through `defineConfig` again, and the
 * second pass put the default windows back: a site that switched retention
 * off, or kept events longer, was pruned at 30, 90 and 7 days anyway. Each
 * row seeded here is one the defaults would remove, and each window has a
 * row past it too, so a pass that removed nothing would fail as well.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { buildEnvelope } from "../../../domains/webhooks/envelope";
import { recordEvent } from "../../../domains/webhooks/record-event";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { definedConfigProject } from "../../__tests__/helpers/defined-config-project";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";
import { account, makeSuperAdmin } from "../../__tests__/helpers/local-people";

const DAY = 24 * 60 * 60 * 1000;

describe.each(getConfiguredTestDialects())(
  "webhooks prune with the configured retention (%s)",
  (dialect: TestDialect) => {
    let project: string | undefined;
    let instance: TestNextly | undefined;
    const saved = {
      url: process.env.DATABASE_URL,
      dialect: process.env.DB_DIALECT,
    };

    afterEach(async () => {
      await instance?.destroy();
      instance = undefined;
      if (saved.url === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved.url;
      if (saved.dialect === undefined) delete process.env.DB_DIALECT;
      else process.env.DB_DIALECT = saved.dialect;
      _resetEnvCache();
      if (project !== undefined)
        rmSync(project, { recursive: true, force: true });
      project = undefined;
    });

    /**
     * A project configured with `webhooks`, and a database the CLI's own
     * connection reaches, as `webhooks-prune-dry-run` sets them up.
     */
    async function setUp(webhooks: string): Promise<TestNextly> {
      project = definedConfigProject(`{ webhooks: ${webhooks} }`);
      if (dialect === "sqlite") {
        // A file the command's own connection opens, which in-memory is not.
        const url = `file:${join(project, "test.db")}`;
        process.env.DB_DIALECT = "sqlite";
        process.env.DATABASE_URL = url;
        _resetEnvCache();
        instance = await createTestNextly({
          adapter: await createAdapter({ type: "sqlite", url } as Parameters<
            typeof createAdapter
          >[0]),
        });
      } else {
        // Points DATABASE_URL at a database of its own for this test.
        instance = await createTestNextly({ dialect });
      }
      // An administrator, whom the command acts as on this database on this machine.
      await account(instance, "retention-admin", "Admin", new Date());
      await makeSuperAdmin(instance, "retention-admin");
      // An enabled endpoint, so a pass removes only events already fanned
      // out, which every event here is.
      await instance.adapter.insert("nextly_webhooks", {
        id: "wh-retention",
        name: "endpoint",
        url: "https://example.test/hook",
        enabled: true,
        event_types: ["entry.updated"],
        secret_hash: [],
        secret_prefix: "whsec_r",
      });
      return instance;
    }

    /** An event recorded and fanned out `days` ago, in `retentionClass`. */
    async function eventAged(
      t: TestNextly,
      days: number,
      retentionClass: "webhook" | "audit"
    ): Promise<string> {
      const id = randomUUID();
      const envelope = buildEnvelope({
        id,
        type: "entry.updated",
        timestamp: new Date(),
        resource: { kind: "entry", collection: "posts", id: "p1" },
        data: { id: "p1", title: "Hello" },
      });
      await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
      const at = new Date(Date.now() - days * DAY);
      await t.adapter.update(
        "nextly_events",
        { created_at: at, fanned_out_at: at, retention_class: retentionClass },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      return id;
    }

    /** A delivery of `eventId` that ended, delivered, `days` ago. */
    async function deliveryEnded(
      t: TestNextly,
      eventId: string,
      days: number
    ): Promise<string> {
      const id = randomUUID();
      const at = new Date(Date.now() - days * DAY);
      await t.adapter.insert("nextly_webhook_deliveries", {
        id,
        webhook_id: "wh-retention",
        event_id: eventId,
        status: "delivered",
        attempt_count: 1,
        created_at: at,
        updated_at: at,
      });
      return id;
    }

    /** The ids left in a table, sorted. */
    async function idsIn(t: TestNextly, table: string): Promise<string[]> {
      const rows = await t.adapter.select<{ id: string }>(table, {
        columns: ["id"],
      });
      return rows.map(row => String(row.id)).sort();
    }

    /** A pass that deletes, consented to, as a cron would run it. */
    const prune = (cwd: string) =>
      runNextly(["webhooks", "prune", "--accept-data-loss"], cwd, {
        NODE_ENV: undefined,
        NEXTLY_ACCEPT_DATA_LOSS: undefined,
        NEXTLY_SECRET: randomBytes(32).toString("hex"),
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      });

    it(
      "prunes nothing when retention is false",
      async () => {
        const t = await setUp("{ retention: false }");
        // Each past its default window: webhook 30 days, audit 90,
        // deliveries 7.
        const recent = await eventAged(t, 0, "webhook");
        await deliveryEnded(t, recent, 20);
        await eventAged(t, 60, "webhook");
        await eventAged(t, 200, "audit");
        const events = await idsIn(t, "nextly_events");
        const deliveries = await idsIn(t, "nextly_webhook_deliveries");

        const run = await prune(project!);
        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(run.stdout).toContain(
          "Webhook retention is disabled (webhooks.retention = false)."
        );
        expect(await idsIn(t, "nextly_events")).toEqual(events);
        expect(await idsIn(t, "nextly_webhook_deliveries")).toEqual(deliveries);
      },
      2 * NEXTLY_RUN_TIMEOUT
    );

    it(
      "keeps rows the default windows would prune when the windows are longer",
      async () => {
        const t = await setUp(
          `{ retention: { eventsMaxAgeMs: ${120 * DAY}, auditEventsMaxAgeMs: ${200 * DAY}, deliveriesMaxAgeMs: ${30 * DAY} } }`
        );
        // Recent events, one delivery each (an endpoint has one per event).
        const recent = await eventAged(t, 0, "webhook");
        const other = await eventAged(t, 0, "webhook");
        // Inside the configured windows, past the default ones.
        const keptDelivery = await deliveryEnded(t, recent, 20);
        const keptWebhook = await eventAged(t, 60, "webhook");
        const keptAudit = await eventAged(t, 150, "audit");
        // Past the configured windows: the pass ran, on these windows.
        await deliveryEnded(t, other, 40);
        await eventAged(t, 150, "webhook");
        await eventAged(t, 250, "audit");

        const run = await prune(project!);
        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(run.stdout).toContain(
          "Removed 1 webhook event(s), 1 audit event(s), and 1 terminal delivery row(s)"
        );
        expect(await idsIn(t, "nextly_events")).toEqual(
          [recent, other, keptWebhook, keptAudit].sort()
        );
        expect(await idsIn(t, "nextly_webhook_deliveries")).toEqual([
          keptDelivery,
        ]);
      },
      2 * NEXTLY_RUN_TIMEOUT
    );

    it(
      "records each pass as one system row, its rows counted per table, naming the person it acted as",
      async () => {
        const t = await setUp("{}");
        // Past the default windows: one webhook event, one audit event, one delivery.
        const recent = await eventAged(t, 0, "webhook");
        await deliveryEnded(t, recent, 20);
        await eventAged(t, 60, "webhook");
        await eventAged(t, 200, "audit");
        const before = new Set(
          (await t.adapter.select<{ id: string }>("activity_log", {})).map(
            row => String(row.id)
          )
        );

        const run = await prune(project!);
        expect(run.status, run.stdout + run.stderr).toBe(0);

        const rows = (
          await t.adapter.select<Record<string, unknown>>("activity_log", {})
        ).filter(row => !before.has(String(row.id)));
        const facts = (row: Record<string, unknown>) => {
          const value = row.metadata;
          return (
            typeof value === "string" ? JSON.parse(value) : value
          ) as Record<string, unknown>;
        };
        expect(
          rows.map(row => ({
            actorType: row.actorType,
            userId: row.userId,
            action: row.action,
            collection: row.collection,
            run: facts(row).run,
            outcome: facts(row).outcome,
            collections: facts(row).collections,
          }))
        ).toEqual([
          {
            actorType: "user",
            userId: "retention-admin",
            action: "run",
            collection: "system-runs",
            run: "webhook-prune",
            outcome: "finished",
            collections: {
              nextly_events: { deleted: 2 },
              nextly_webhook_deliveries: { deleted: 1 },
            },
          },
        ]);
      },
      2 * NEXTLY_RUN_TIMEOUT
    );
  }
);
