/**
 * Webhooks by the site's environment, through a real site on every
 * configured dialect, its own drain and a receiver of the test's own that
 * records every request it is sent:
 *
 * - a local site sends no delivery of an enabled webhook, and records each
 *   as "Not sent: webhooks are off on local sites";
 * - a staging site sends only the webhook switched on for it ("Send from
 *   this staging site") and records the other as not sent;
 * - a production site sends as before, and has no switch to set;
 * - a copy of a production database, adopted as staging, sends none of the
 *   webhooks production enabled, since production never sets the switch;
 * - on a database `nextly migrate` has not given the switch yet, a staging
 *   site reads every switch as off and a production site still sends;
 * - only a person who may change settings sets the switch, and each change
 *   is in this site's activity log;
 * - "Send test" follows the same rule: a local site sends none, a staging
 *   site only for a webhook switched on there, production as before.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import type { SiteEnvironment } from "../../environments/environments";
import { stampFields, type SiteStamp } from "../../environments/stamp/shape";
import {
  adoptStamp,
  readSiteRecord,
  writeFirstStamp,
} from "../../environments/stamp/store";
import { MetaService } from "../../meta/services/meta-service";
import {
  deliverDueDeliveries,
  type DeliverDatabase,
  type DeliverTransport,
} from "../deliver";
import {
  DEFAULT_MAX_ATTEMPTS,
  type WebhookRuleSource,
} from "../delivery-policy";
import { runWebhookDrain, type WebhookDrainDatabase } from "../drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../endpoint-registry";
import { fanOutDueEvents } from "../fan-out";
import { resetWebhookActivation } from "../recording-activation";
import { decryptWebhookSecret } from "../secret";
import { WebhookEndpointService } from "../services/webhook-endpoint-service";

const POSTS = defineCollection({
  slug: "wbe_posts",
  access: { read: () => true, create: () => true },
  fields: [text({ name: "title" })],
});

const LOCAL_REASON = "Not sent: webhooks are off on local sites";
const STAGING_REASON =
  "Not sent: “Send from this staging site” is off for this webhook";

/** A person, as a service call made on their behalf names them. */
const PERSON = { type: "user" as const, id: "person-1" };

/** Two public addresses, told apart by their paths. */
const ORDERS = "https://93.184.216.34/orders";
const SEARCH = "https://93.184.216.34/search";

/** A receiver that records every request a drain makes, and answers 200. */
function receiver(): { transport: DeliverTransport; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    transport: async url => {
      calls.push(url);
      return new Response("ok", { status: 200 });
    },
  };
}

/** A database of the test's own, outliving the sites booted on it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

let current: TestNextly | undefined;
let own: OwnDatabase[] = [];

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  for (const db of own) await db.drop();
  own = [];
  // The recording gate is process-global: an endpoint made here must not
  // keep it open for the files after this one.
  resetWebhookActivation();
  vi.unstubAllEnvs();
  _resetEnvCache();
}, 60_000);

describe.each(getConfiguredTestDialects())(
  "webhooks by the site's environment — %s",
  (dialect: TestDialect) => {
    /** A site in `environment`, on a database of its own. */
    async function site(environment: SiteEnvironment): Promise<TestNextly> {
      // One site at a time: the one before goes first.
      await current?.destroy();
      // Read once, at the site's first ask: before the boot, as a deploy
      // sets it.
      vi.stubEnv("NEXTLY_ENV", environment);
      current = await createTestNextly(
        dialect === "sqlite"
          ? { collections: [POSTS] }
          : { dialect, collections: [POSTS] }
      );
      return current;
    }

    function endpoints(t: TestNextly): WebhookEndpointService {
      return t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
    }

    /** An enabled webhook for new entries, at `url`, answering its id. */
    async function webhook(t: TestNextly, name: string, url: string) {
      const { endpoint } = await endpoints(t).createEndpoint(
        { name, url, eventTypes: ["entry.created"] },
        null,
        PERSON
      );
      return endpoint.id;
    }

    /** An entry created, as a person publishing one records its event. */
    async function newEntry(t: TestNextly, title: string): Promise<void> {
      // Made in the second after the webhooks were. MySQL keeps whole
      // seconds and rounds, so a webhook made at .7 of a second is stored
      // at the next one, and fan-out sends it no event from before then.
      await new Promise(resolve =>
        setTimeout(resolve, 1000 - (Date.now() % 1000) + 10)
      );
      await t.nextly.create({ collection: "wbe_posts", data: { title } });
    }

    /** The running site's own drain, with `transport` in place of the network. */
    async function drain(
      t: TestNextly,
      transport: DeliverTransport
    ): Promise<void> {
      await runWebhookDrain(
        t.adapter as unknown as WebhookDrainDatabase,
        new WebhookEndpointRegistry(
          t.adapter as unknown as WebhookEndpointReader
        ),
        { transport }
      );
    }

    /** Each delivery's webhook, status and reason, sorted by webhook. */
    async function deliveries(t: TestNextly) {
      const rows = await t.adapter.select<{
        webhookId: string;
        status: string;
        lastError: string | null;
        attemptCount: number;
      }>("nextly_webhook_deliveries", {
        columns: ["webhookId", "status", "lastError", "attemptCount"],
      });
      return rows.sort((a, b) => a.webhookId.localeCompare(b.webhookId));
    }

    it("a local site sends no delivery of an enabled webhook, and records it as not sent", async () => {
      const t = await site("local");
      const id = await webhook(t, "Orders", ORDERS);
      await newEntry(t, "Hello");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([]);
      expect(await deliveries(t)).toEqual([
        {
          webhookId: id,
          status: "not-sent",
          lastError: LOCAL_REASON,
          attemptCount: 0,
        },
      ]);
      // A local site has no switch to show.
      expect((await endpoints(t).getEndpoint(id))?.sendFromStaging).toBeNull();
    });

    it("a staging site sends only the webhook switched on for it, and records the other as not sent", async () => {
      const t = await site("staging");
      const on = await webhook(t, "Orders", ORDERS);
      const off = await webhook(t, "Search", SEARCH);
      // Every webhook starts off.
      expect((await endpoints(t).getEndpoint(on))?.sendFromStaging).toBe(false);
      const switched = await endpoints(t).updateEndpoint(
        on,
        { sendFromStaging: true },
        PERSON
      );
      expect(switched.sendFromStaging).toBe(true);
      await newEntry(t, "Hello");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([ORDERS]);
      const byWebhook = new Map(
        (await deliveries(t)).map(row => [row.webhookId, row])
      );
      expect(byWebhook.get(on)).toMatchObject({ status: "delivered" });
      expect(byWebhook.get(off)).toMatchObject({
        status: "not-sent",
        lastError: STAGING_REASON,
      });

      // Turned off again, the next entry's delivery is not sent either.
      await endpoints(t).updateEndpoint(on, { sendFromStaging: false }, PERSON);
      await newEntry(t, "Again");
      await drain(t, network.transport);
      expect(network.calls).toEqual([ORDERS]);
    });

    it("a production site sends every webhook as before, and has no switch to set", async () => {
      const t = await site("production");
      const id = await webhook(t, "Orders", ORDERS);
      await expect(
        endpoints(t).updateEndpoint(id, { sendFromStaging: true }, PERSON)
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await newEntry(t, "Hello");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([ORDERS]);
      expect(await deliveries(t)).toEqual([
        {
          webhookId: id,
          status: "delivered",
          lastError: null,
          attemptCount: 1,
        },
      ]);
      expect((await endpoints(t).getEndpoint(id))?.sendFromStaging).toBeNull();
    });

    /** The database as a release before the switch left it. */
    async function withoutTheSwitch(t: TestNextly): Promise<void> {
      await t.adapter.executeQuery(
        "ALTER TABLE nextly_webhooks DROP COLUMN send_from_staging"
      );
    }

    it("a staging site reads a switch as off while migrate has not added its column", async () => {
      const t = await site("staging");
      const id = await webhook(t, "Orders", ORDERS);
      // Switched on, so only a reading that takes the missing column as off
      // keeps the delivery from going out.
      await endpoints(t).updateEndpoint(id, { sendFromStaging: true }, PERSON);
      await withoutTheSwitch(t);
      // Recorded after: the drain fans it out on the old database too.
      await newEntry(t, "Hello");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([]);
      expect(await deliveries(t)).toEqual([
        {
          webhookId: id,
          status: "not-sent",
          lastError: STAGING_REASON,
          attemptCount: 0,
        },
      ]);
    });

    it("a production site still sends while migrate has not added the switch's column", async () => {
      const t = await site("production");
      const id = await webhook(t, "Orders", ORDERS);
      await withoutTheSwitch(t);
      await newEntry(t, "Hello");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([ORDERS]);
      expect(await deliveries(t)).toEqual([
        {
          webhookId: id,
          status: "delivered",
          lastError: null,
          attemptCount: 1,
        },
      ]);
    });

    it("sends a test only where a delivery would go, and says why not", async () => {
      const network = receiver();
      const test = (t: TestNextly, id: string) =>
        endpoints(t).testEndpoint(id, { transport: network.transport });

      const local = await site("local");
      const onLocal = await webhook(local, "Orders", ORDERS);
      expect(await test(local, onLocal)).toEqual({
        delivered: false,
        latencyMs: 0,
        notSent: LOCAL_REASON,
      });
      expect(network.calls).toEqual([]);

      const staging = await site("staging");
      const onStaging = await webhook(staging, "Orders", ORDERS);
      expect(await test(staging, onStaging)).toEqual({
        delivered: false,
        latencyMs: 0,
        notSent: STAGING_REASON,
      });
      expect(network.calls).toEqual([]);
      await endpoints(staging).updateEndpoint(
        onStaging,
        { sendFromStaging: true },
        PERSON
      );
      expect(await test(staging, onStaging)).toMatchObject({
        delivered: true,
        statusCode: 200,
      });
      expect(network.calls).toEqual([ORDERS]);

      const production = await site("production");
      const onProduction = await webhook(production, "Orders", ORDERS);
      expect(await test(production, onProduction)).toMatchObject({
        delivered: true,
      });
      expect(network.calls).toEqual([ORDERS, ORDERS]);
    });

    /** The events recorded so far, fanned out into waiting deliveries. */
    async function fanOut(t: TestNextly): Promise<void> {
      await fanOutDueEvents({
        db: t.adapter as unknown as WebhookDrainDatabase,
        loadEndpoints: () =>
          new WebhookEndpointRegistry(
            t.adapter as unknown as WebhookEndpointReader
          ).getEnabledEndpointsFresh(),
      });
    }

    it("a staging site tries a delivery again later, spending no attempt, when its switch can't be read", async () => {
      const t = await site("staging");
      const id = await webhook(t, "Orders", ORDERS);
      await endpoints(t).updateEndpoint(id, { sendFromStaging: true }, PERSON);
      await newEntry(t, "Hello");
      await fanOut(t);
      // One attempt left: one more counted would end it for good.
      await t.adapter.update(
        "nextly_webhook_deliveries",
        { attempt_count: DEFAULT_MAX_ATTEMPTS - 1 },
        { and: [{ column: "webhookId", op: "=", value: id }] }
      );
      const db = t.adapter as unknown as DeliverDatabase;
      // The database briefly unreachable for the switch's read alone.
      const unreachable = new Proxy(db, {
        get(target, name) {
          if (name === "select") {
            return (table: string, options?: { columns?: string[] }) =>
              options?.columns?.includes("sendFromStaging")
                ? Promise.reject(new Error("connection reset"))
                : target.select(table, options);
          }
          const value: unknown = Reflect.get(target, name);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const staging: WebhookRuleSource = {
        now: async () => ({ environment: "staging", route: "one-by-one" }),
      };
      const network = receiver();

      await deliverDueDeliveries({
        db: unreachable,
        decryptSecret: decryptWebhookSecret,
        transport: network.transport,
        rule: staging,
      });

      expect(network.calls).toEqual([]);
      const [waiting] = await t.adapter.select<{
        status: string;
        attemptCount: number;
        nextAttemptAt: Date | null;
      }>("nextly_webhook_deliveries", {
        columns: ["status", "attemptCount", "nextAttemptAt"],
      });
      expect(waiting).toMatchObject({
        status: "pending",
        attemptCount: DEFAULT_MAX_ATTEMPTS - 1,
      });
      expect(waiting?.nextAttemptAt).toBeInstanceOf(Date);

      // Once the switch can be read, the delivery goes out.
      await deliverDueDeliveries({
        db,
        decryptSecret: decryptWebhookSecret,
        transport: network.transport,
        rule: staging,
        now: () => new Date(Date.now() + 2 * 60 * 60 * 1000),
      });
      expect(network.calls).toEqual([ORDERS]);
    });

    it("writes no webhook when the site's environment can't be decided", async () => {
      const t = await site("staging");
      const undecided = new WebhookEndpointService(
        t.adapter as never,
        consoleLogger,
        undefined,
        { now: () => Promise.reject(new Error("no environment")) }
      );

      await expect(
        undecided.createEndpoint(
          { name: "Orders", url: ORDERS, eventTypes: ["entry.created"] },
          null,
          PERSON
        )
      ).rejects.toThrow("no environment");
      // Refused before the write: no endpoint whose secret nobody was shown.
      expect(await endpoints(t).listEndpoints()).toEqual([]);
    });

    /** A database of the test's own, which sites are booted on in turn. */
    async function ownDatabase(name: string): Promise<OwnDatabase> {
      let db: OwnDatabase;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), `nextly-${name}-`));
        db = {
          url: `file:${join(dir, "site.db")}`,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        };
      } else {
        db = await createScratchDatabase(dialect, `nextly_${name}`);
      }
      own.push(db);
      return db;
    }

    /** A site in `environment` on `db`, as a deploy pointed at it starts. */
    async function siteOn(
      db: OwnDatabase,
      environment: SiteEnvironment
    ): Promise<TestNextly> {
      await current?.destroy();
      vi.stubEnv("NEXTLY_ENV", environment);
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", db.url);
      _resetEnvCache();
      const adapter = await createAdapter({
        type: dialect,
        url: db.url,
      } as Parameters<typeof createAdapter>[0]);
      current = await createTestNextly({
        adapter: adapter as never,
        collections: [POSTS],
      });
      return current;
    }

    const metaOf = (t: TestNextly) => new MetaService(t.adapter, consoleLogger);

    /** The stamp the site's database holds. */
    async function stampOf(t: TestNextly): Promise<SiteStamp> {
      const found = await readSiteRecord(metaOf(t));
      if (found.kind !== "present" || found.record.stamp === null) {
        throw new Error(`no stamp stored: ${JSON.stringify(found)}`);
      }
      return found.record.stamp;
    }

    it("a copy of a production database, adopted as staging, sends none of the webhooks production enabled", async () => {
      // Production's first start stamps its database.
      const live = await ownDatabase("wbe_live");
      const production = await siteOn(live, "production");
      await endpoints(production).listEndpoints();
      const stamp = await stampOf(production);
      expect(stamp.environment).toBe("production");

      // The copy carries production's stamp, its enabled webhooks and the
      // deliveries production had waiting, as production wrote them: it can
      // set no switch.
      const copy = await ownDatabase("wbe_copy");
      let t = await siteOn(copy, "production");
      await writeFirstStamp(metaOf(t), stamp);
      const orders = await webhook(t, "Orders", ORDERS);
      const search = await webhook(t, "Search", SEARCH);
      await expect(
        endpoints(t).updateEndpoint(orders, { sendFromStaging: true }, PERSON)
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await newEntry(t, "Waiting");
      await fanOut(t);
      expect((await deliveries(t)).map(row => row.status)).toEqual([
        "pending",
        "pending",
      ]);

      // Adopted as staging before the staging deploy starts on it.
      const adopted = await adoptStamp(
        metaOf(t),
        stamp,
        {
          ...stampFields(stamp),
          environment: "staging",
          environmentSource: "config",
          stampedAt: new Date().toISOString(),
          databaseFingerprint: null,
        },
        new Date()
      );
      expect(adopted.kind).toBe("adopted");
      t = await siteOn(copy, "staging");
      for (const id of [orders, search]) {
        expect((await endpoints(t).getEndpoint(id))?.sendFromStaging).toBe(
          false
        );
      }
      await newEntry(t, "On staging");
      const network = receiver();

      await drain(t, network.transport);

      expect(network.calls).toEqual([]);
      const rows = await deliveries(t);
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(row).toMatchObject({
          status: "not-sent",
          lastError: STAGING_REASON,
        });
      }
    });

    /** A person holding the built-in role `slug`, signed in, by their cookie. */
    async function holderOf(t: TestNextly, slug: string): Promise<string> {
      const userId = `wbe-${slug}`;
      const role = await new ServiceContainer(t.adapter).roles.findRoleIdBySlug(
        slug
      );
      if (role === null) throw new Error(`no ${slug} role was seeded`);
      const db = t.adapter.getDrizzle() as unknown as {
        insert(table: unknown): { values(row: unknown): Promise<unknown> };
      };
      const tables = getDialectTables(t.adapter.dialect);
      const now = new Date();
      await db.insert(tables.users).values({
        id: userId,
        email: `${userId}@example.test`,
        name: userId,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(tables.userRoles).values({
        id: randomUUID(),
        userId,
        roleId: role.id,
        createdAt: now,
      });
      return sessionOf(t, userId);
    }

    /** `userId`'s session cookie, naming every role they hold. */
    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const roleIds = (
        await t.adapter.select<{ roleId: string }>("user_roles", {
          columns: ["roleId"],
          where: { and: [{ column: "userId", op: "=", value: userId }] },
        })
      ).map(row => String(row.roleId));
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: `${userId}@example.test`,
          name: userId,
          image: null,
          roleIds,
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET!
      );
      return `nextly_session=${token}`;
    }

    /** `PATCH /api/webhooks/<id>` as a signed-in person, answering its status. */
    async function patchAs(
      cookie: string,
      id: string,
      body: Record<string, unknown>
    ): Promise<number> {
      const path = ["webhooks", id];
      const response = await createDynamicHandlers().PATCH(
        new Request(`http://localhost/api/${path.join("/")}`, {
          method: "PATCH",
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            cookie,
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      return response.status;
    }

    /** This site's activity rows about webhook `id` naming the switch. */
    async function switchRows(t: TestNextly, id: string) {
      const rows = await t.adapter.select<{
        userId: string;
        entryId: string | null;
        metadata: unknown;
      }>("activity_log", {
        columns: ["userId", "entryId", "metadata"],
        where: { and: [{ column: "collection", op: "=", value: "webhooks" }] },
      });
      return rows
        .filter(row => row.entryId === id)
        .map(row => ({
          userId: row.userId,
          metadata: (typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata) as Record<string, unknown>,
        }))
        .filter(row =>
          (row.metadata.changedFields as string[] | undefined)?.includes(
            "sendFromStaging"
          )
        );
    }

    it("lets only a person who may change settings set the switch, and records each change on this site", async () => {
      const t = await site("staging");
      // The built-in roles, as the site's start seeds them.
      await seedPermissionsAndRolePresets();
      const id = await webhook(t, "Orders", ORDERS);
      const editor = await holderOf(t, "editor");
      const admin = await holderOf(t, "admin");
      // May change webhooks, and not settings.
      await userWhoMay(t, "wbe-hooks", "update", ["webhooks"]);
      const hooks = await sessionOf(t, "wbe-hooks");

      expect(await patchAs(editor, id, { sendFromStaging: true })).toBe(403);
      expect(await patchAs(hooks, id, { sendFromStaging: true })).toBe(403);
      // The control: the same person may change the webhook otherwise.
      expect(await patchAs(hooks, id, { name: "Orders sync" })).toBe(200);
      expect((await endpoints(t).getEndpoint(id))?.sendFromStaging).toBe(false);
      expect(await switchRows(t, id)).toEqual([]);

      expect(await patchAs(admin, id, { sendFromStaging: true })).toBe(200);
      expect((await endpoints(t).getEndpoint(id))?.sendFromStaging).toBe(true);
      expect(await patchAs(admin, id, { sendFromStaging: false })).toBe(200);

      const rows = await switchRows(t, id);
      expect(rows.map(row => row.userId)).toEqual(["wbe-admin", "wbe-admin"]);
      expect(rows.map(row => row.metadata.values)).toEqual(
        expect.arrayContaining([
          { sendFromStaging: { before: false, after: true } },
          { sendFromStaging: { before: true, after: false } },
        ])
      );
    });
  }
);
