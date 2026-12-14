/**
 * Settings › Environments end to end, on every configured dialect, through
 * core's own routes, with a plugin that sends newsletters and a capturing
 * email provider that records each message's recipients:
 *
 * - a newsletter the plugin declares on staging is held, unsent, and listed;
 *   released, it goes through core's email under the site's email rule, to the
 *   test inbox alone; discarded, nothing is sent and the plugin is told; each
 *   is recorded in the activity log;
 * - on a held production site it is held too, its release refused, and what
 *   waits counts it and the plugin's own held side effect, by their words;
 * - on a production site that is not held, the plugin is told to send it now;
 * - only a person who may change settings sets the test inbox, each change is
 *   recorded once, and the row carries no address;
 * - a staging site whose config sends email normally sends as addressed, and
 *   the page and System health both say the default changed.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { getDialectTables } from "../../../database/index";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { AdminEnvironmentConfig } from "../../../shared/types/config";
import { createBatchScope } from "../../widgets/batch-scope";
import { systemHealthWidget } from "../../widgets/core-widgets/system-health";
import { bindReadServices } from "../../widgets/declaration/read-services";
import { defineEmailProvider } from "../../email/provider-definition";

const TEST_INBOX = "qa@harborcafe.com";
const SUBSCRIBERS = ["alice@customer.example", "bob@customer.example"];

/** Every message's recipients, as the capturing provider was handed them. */
const sent: string[][] = [];

/** The refs the newsletter plugin was told were discarded. */
const discarded: string[] = [];

/** The search pings the newsletter plugin holds itself, while held. */
const pings: string[] = [];

/** The newsletter plugin's context, at the running site's start. */
let newsletters: PluginContext | undefined;

const capturing = defineEmailProvider<Record<string, never>>({
  type: "se-capturing",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async options => {
      sent.push([options.to].flat().map(String));
      return { success: true, messageId: `captured-${sent.length}` };
    },
  }),
});

const MAILER = definePlugin({
  name: "se-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { emailProviders: [capturing] },
} as never);

/**
 * A plugin that sends newsletters, held outside production through the SDK,
 * and holds its own search pings while the site is held.
 */
const NEWSLETTERS = definePlugin({
  name: "se-newsletters",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(context: PluginContext) {
    newsletters = context;
    context.site.bulkSends.handle("newsletter", {
      words: { one: "newsletter", other: "newsletters" },
      release: async send => {
        await context.services.email.send({
          to: SUBSCRIBERS,
          subject: send.title,
          html: "<p>This month at Harbor Café.</p>",
        });
      },
      discard: async send => {
        discarded.push(send.ref);
      },
    });
    context.site.declareHeld("search-ping", {
      words: { one: "search ping", other: "search pings" },
      count: async () => pings.length,
    });
  },
} as never);

const DECEMBER = {
  kind: "newsletter",
  ref: "issue-2026-12",
  title: "December newsletter",
  recipients: SUBSCRIBERS.length,
  dueAt: new Date("2026-12-06T09:00:00.000Z"),
};

let current: TestNextly | undefined;

afterEach(async () => {
  // The instance first: it puts back the environment it was booted in.
  try {
    await current?.destroy();
  } finally {
    current = undefined;
    newsletters = undefined;
    sent.length = 0;
    discarded.length = 0;
    pings.length = 0;
    vi.unstubAllEnvs();
    _resetEnvCache();
  }
}, 60_000);

describe.each(getConfiguredTestDialects())(
  "Settings › Environments — %s",
  (dialect: TestDialect) => {
    /**
     * A site whose deploy sets `env`, with the newsletter plugin, the
     * capturing provider as its default, and `environment` as its config's.
     */
    async function site(
      env: Record<string, string>,
      environment?: AdminEnvironmentConfig
    ): Promise<TestNextly> {
      // Read once, at the site's first ask: before the boot, as a deploy
      // sets it.
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [MAILER, NEWSLETTERS],
        ...(environment === undefined ? {} : { environment }),
      });
      await current.nextly.emailProviders.create({
        data: {
          name: "Capturing",
          type: "se-capturing",
          fromEmail: "hello@harborcafe.com",
          configuration: {},
          isDefault: true,
        },
      } as never);
      return current;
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

    /** A person holding the built-in role `slug`, signed in. */
    async function holderOf(t: TestNextly, slug: string) {
      await seedPermissionsAndRolePresets();
      const id = `se-${slug}`;
      const role = await new ServiceContainer(t.adapter).roles.findRoleIdBySlug(
        slug
      );
      if (role === null) throw new Error(`no ${slug} role was seeded`);
      const tables = getDialectTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        insert(table: unknown): { values(row: unknown): Promise<unknown> };
      };
      const now = new Date();
      await db.insert(tables.users).values({
        id,
        email: `${id}@example.test`,
        name: id,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(tables.userRoles).values({
        id: randomUUID(),
        userId: id,
        roleId: role.id,
        createdAt: now,
      });
      return { id, cookie: await sessionOf(t, id) };
    }

    /** A super admin, signed in. */
    async function owner(t: TestNextly) {
      const id = await superAdminUser(t, "se-owner");
      return { id, cookie: await sessionOf(t, id) };
    }

    /** One of the environment routes, as the site's own pages call it. */
    async function call(
      method: "GET" | "PATCH" | "POST",
      path: string,
      cookie: string,
      body?: unknown
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const params = ["environment", ...path.split("/")];
      const response = await createDynamicHandlers()[method](
        new Request(`http://localhost/api/${params.join("/")}`, {
          method,
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            cookie,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params }) }
      );
      return {
        status: response.status,
        json: (await response.json()) as Record<string, unknown>,
      };
    }

    /**
     * This site's activity rows about Settings › Environments, in whatever
     * order the database returns them: nothing here orders them.
     */
    async function environmentRows(t: TestNextly) {
      const rows = await t.adapter.select<{
        userId: string | null;
        entryTitle: string | null;
        metadata: unknown;
      }>("activity_log", {
        columns: ["userId", "entryTitle", "metadata"],
        where: { and: [{ column: "collection", op: "=", value: "settings" }] },
      });
      return rows
        .map(row => ({
          userId: row.userId,
          title: row.entryTitle,
          metadata: (typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata) as Record<string, unknown>,
        }))
        .filter(row => row.metadata.area === "environments");
    }

    /** Declare the December newsletter, as the plugin would before sending. */
    function declareDecember() {
      if (newsletters === undefined)
        throw new Error("the plugin never started");
      return newsletters.site.bulkSends.declare(DECEMBER);
    }

    it("holds a newsletter declared on staging, lists it, and releases it to the test inbox alone, recorded", async () => {
      const t = await site({ NEXTLY_ENV: "staging" });
      const admin = await owner(t);
      expect(
        (
          await call("PATCH", "test-inbox", admin.cookie, {
            address: TEST_INBOX,
          })
        ).status
      ).toBe(200);

      const decision = await declareDecember();

      expect(decision).toEqual({ held: true, id: expect.any(String) });
      expect(sent).toEqual([]);
      const before = await call("GET", "settings", admin.cookie);
      expect(before.status).toBe(200);
      expect(before.json.testInbox).toEqual({ address: TEST_INBOX });
      expect(before.json.heldSends).toEqual([
        {
          id: decision.held ? decision.id : "",
          title: "December newsletter",
          recipients: 2,
          dueAt: "2026-12-06T09:00:00.000Z",
          words: { one: "newsletter", other: "newsletters" },
        },
      ]);

      const released = await call(
        "POST",
        `held-sends/${decision.held ? decision.id : ""}/release`,
        admin.cookie
      );

      expect(released.status).toBe(200);
      // Through core's email, under staging's rule: one message, to the test
      // inbox alone, never to a subscriber.
      expect(sent).toEqual([[TEST_INBOX]]);
      expect(
        (await call("GET", "settings", admin.cookie)).json.heldSends
      ).toEqual([]);
      // Both rows and no other, in any order: the database's order is its own.
      const recorded = (await environmentRows(t)).map(row => [
        row.userId,
        row.title,
        row.metadata.operation ?? row.metadata.changedFields,
      ]);
      expect(recorded).toHaveLength(2);
      expect(recorded).toEqual(
        expect.arrayContaining([
          [admin.id, "Environments", ["testInbox"]],
          [admin.id, "December newsletter", "held-send-released"],
        ])
      );
    });

    it("discards a held newsletter: nothing is sent, the plugin is told, and the discard is recorded", async () => {
      const t = await site({ NEXTLY_ENV: "local" });
      const admin = await owner(t);
      const decision = await declareDecember();
      if (!decision.held) throw new Error("a local site sends no newsletter");

      const discard = await call(
        "POST",
        `held-sends/${decision.id}/discard`,
        admin.cookie
      );

      expect(discard.status).toBe(200);
      expect(sent).toEqual([]);
      expect(discarded).toEqual(["issue-2026-12"]);
      expect(
        (await call("GET", "settings", admin.cookie)).json.heldSends
      ).toEqual([]);
      expect(
        (await environmentRows(t)).map(row => row.metadata.operation)
      ).toEqual(["held-send-discarded"]);
    });

    it("holds it on a held production site too, refuses its release, and counts it and the plugin's own held pings with what waits", async () => {
      // Production by the host's signal, held for a `NEXTLY_ENV` that is no
      // environment.
      const t = await site({ NEXTLY_ENV: "prod", VERCEL_ENV: "production" });
      const admin = await owner(t);

      const decision = await declareDecember();
      // The plugin holds its own ping, as the SDK told it the site is held.
      const reading = await newsletters!.site.read();
      expect(reading).toEqual({ environment: "production", held: true });
      pings.push("https://harborcafe.com/menu");

      expect(decision).toEqual({ held: true, id: expect.any(String) });
      const release = await call(
        "POST",
        `held-sends/${decision.held ? decision.id : ""}/release`,
        admin.cookie
      );
      expect(release.status).toBe(409);
      expect(sent).toEqual([]);
      const heldAnswer = await createDynamicHandlers().GET(
        new Request("http://localhost/api/environment/held", {
          headers: { cookie: admin.cookie },
        }),
        { params: Promise.resolve({ params: ["environment", "held"] }) }
      );
      const waiting = ((await heldAnswer.json()) as { waiting: unknown[] })
        .waiting;
      expect(waiting).toEqual(
        expect.arrayContaining([
          {
            kind: "bulk-send",
            count: 1,
            words: { one: "newsletter", other: "newsletters" },
          },
          {
            kind: "plugin",
            count: 1,
            words: { one: "search ping", other: "search pings" },
          },
        ])
      );
      // Discarding is allowed while held.
      expect(
        (
          await call(
            "POST",
            `held-sends/${decision.held ? decision.id : ""}/discard`,
            admin.cookie
          )
        ).status
      ).toBe(200);
    });

    it("tells the plugin to send it now on a production site that is not held, and holds nothing", async () => {
      const t = await site({ NEXTLY_ENV: "production" });
      const admin = await owner(t);

      expect(await declareDecember()).toEqual({ held: false });
      const answer = await call("GET", "settings", admin.cookie);
      expect(answer.json.environment).toBe("production");
      expect(answer.json.heldSends).toBeNull();
    });

    it("lets only a person who may change settings set the test inbox, recording each change once and never the address", async () => {
      const t = await site({ NEXTLY_ENV: "staging" });
      const editor = await holderOf(t, "editor");
      const admin = await holderOf(t, "admin");

      expect(
        (
          await call("PATCH", "test-inbox", editor.cookie, {
            address: TEST_INBOX,
          })
        ).status
      ).toBe(403);
      expect((await call("GET", "settings", editor.cookie)).status).toBe(403);
      expect(await environmentRows(t)).toEqual([]);

      expect(
        (
          await call("PATCH", "test-inbox", admin.cookie, {
            address: TEST_INBOX,
          })
        ).status
      ).toBe(200);
      // The same address again moves nothing, and records nothing.
      expect(
        (
          await call("PATCH", "test-inbox", admin.cookie, {
            address: TEST_INBOX,
          })
        ).status
      ).toBe(200);
      expect(
        (await call("PATCH", "test-inbox", admin.cookie, { address: "nope" }))
          .status
      ).toBe(400);
      expect(
        (await call("GET", "settings", admin.cookie)).json.testInbox
      ).toEqual({ address: TEST_INBOX });

      const rows = await environmentRows(t);
      expect(rows.map(row => [row.userId, row.metadata.changedFields])).toEqual(
        [[admin.id, ["testInbox"]]]
      );
      expect(JSON.stringify(rows)).not.toContain(TEST_INBOX);
    });

    it("sends as addressed on a staging site whose config sends email normally, and says so on the page and in System health", async () => {
      const t = await site(
        { NEXTLY_ENV: "staging" },
        { defaults: { staging: { email: "normal" } } }
      );
      const admin = await owner(t);
      await call("PATCH", "test-inbox", admin.cookie, {
        address: "old@example.com",
      });
      // Removing it changes no delivery here, so nothing promises the log.
      expect(
        (await call("PATCH", "test-inbox", admin.cookie, { address: null }))
          .json.message
      ).toBe("Test inbox removed.");
      await call("PATCH", "test-inbox", admin.cookie, { address: TEST_INBOX });

      await t.nextly.email.send({
        to: SUBSCRIBERS,
        subject: "Your order",
        html: "<p>Thanks.</p>",
      });

      expect(sent.flat().sort()).toEqual([...SUBSCRIBERS].sort());
      const page = (await call("GET", "settings", admin.cookie)).json;
      expect(page.defaults).toEqual({
        email: "normal",
        webhooks: "one-by-one",
        search: "noindex-no-sitemap",
      });
      expect(page.changedDefaults).toEqual(["email"]);
      const signal = new AbortController().signal;
      const now = new Date();
      const health = await systemHealthWidget.load({
        settings: {},
        user: { id: admin.id },
        signal,
        now,
        scope: createBatchScope().forOwner("core"),
        size: { w: 4, h: 3, tier: "medium" },
        services: bindReadServices({
          caller: { user: { id: admin.id } },
          prepare: () => Promise.reject(new Error("no collection is read")),
          signal,
          now,
        }),
      });
      expect(health).toMatchObject({
        changedDefaults: { environment: "staging", changed: ["email"] },
      });
    });
  }
);
