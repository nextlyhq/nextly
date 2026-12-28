/**
 * A plugin's email to the site's owners, end to end on a real database, as a
 * booted plugin's `ctx.notify` sends it and a provider that captures every
 * email receives it:
 *
 * - Two active owners, a deactivated owner and an editor: one call queues
 *   exactly one email to each active owner, under a staff person's record,
 *   prefixed with the plugin's label, and writes one Activity log row as the
 *   System naming the plugin, the event and the count, and nothing of the
 *   email's words.
 * - The same dedupe key again is skipped, with no email and no row, and of
 *   two calls made at once with one key, one is queued and the other is
 *   skipped as a duplicate, spending none of the allowance.
 * - `/api/plugin-super-admin-emails` lists the plugin's declared events for
 *   an owner, refuses an editor and a change from another site's page, and
 *   an owner turning the event off records it and skips the next send, with
 *   nothing queued or counted.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { seedRolePresets } from "../../../database/seeders/role-presets";
import { recordSettingsActivity } from "../../audit/record-settings-activity";
import { seedAllPermissions } from "../../../init/seed-permissions";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { SUPER_ADMIN_SLUG } from "../../../services/access/super-admin";
import { ServiceContainer } from "../../../services/index";
import { consoleLogger } from "../../../shared/types";
import {
  defineSuperAdminEmail,
  PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
} from "../plugin-super-admin-email";
import { defineEmailProvider } from "../provider-definition";
import type { EmailProviderAdapter } from "../types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const PLUGIN = "@acme/owner-mail";

type SentOptions = Parameters<EmailProviderAdapter["send"]>[0];

/** Every email the capturing provider was handed, in order. */
const sent: SentOptions[] = [];

/** Every change the sending plugin's own queued-email observer was told of. */
const observed: unknown[] = [];

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-owner-mail",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    acceptsIdempotencyKey: true,
    send: async (options: SentOptions) => {
      sent.push(options);
      return { success: true, messageId: `captured-${sent.length}` };
    },
  }),
});

const CHANGED = defineSuperAdminEmail({
  event: "providers-changed",
  label: "AI providers changed in the config",
  why: "Content may now be sent to a new AI provider.",
  perDay: 3,
});

interface ActivityRow {
  id: string;
  actorType: string | null;
  collection: string;
  action: string;
  entryTitle: string | null;
  metadata: unknown;
}

const sentTo = (): string[] => sent.flatMap(email => [email.to].flat()).sort();

for (const dialect of getConfiguredTestDialects()) {
  describe(`a plugin's email to the owners — ${dialect}`, () => {
    let t: TestNextly;
    let ctx: PluginContext | undefined;
    let owner: { cookie: string; email: string };
    let secondOwner: { email: string };
    let formerOwner: { email: string };
    let editor: { cookie: string; email: string };
    /** The owner's id, for the keys and passes minted for them. */
    let ownerId: string;
    /** Someone who may read the Activity log and the site's settings. */
    let logReader: { cookie: string };

    async function roleIdOf(slug: string): Promise<string> {
      const [row] = await t.adapter.select<{ id: unknown }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: slug }] },
      });
      return String(row.id);
    }

    async function sessionOf(id: string, name: string, roleId: string) {
      const token = await signAccessToken(
        await buildClaims({
          userId: id,
          email: `${name}@owner-mail.test`,
          name,
          image: null,
          roleIds: [roleId],
          sessionEpoch: 0,
        }),
        SECRET
      );
      return `nextly_session=${token}`;
    }

    async function person(
      services: ServiceContainer,
      name: string,
      roleId: string,
      isActive = true
    ) {
      const email = `${name}@owner-mail.test`;
      const made = await t.nextly.users.create({
        email,
        password: "Password123!",
        data: { name, isActive },
      });
      const id = String((made.item as { id: string | number }).id);
      await services.userRoles.assignRoleToUser(id, roleId);
      return { cookie: await sessionOf(id, name, roleId), email, id };
    }

    async function rows(): Promise<ActivityRow[]> {
      return (await t.adapter.select<ActivityRow>("activity_log")).filter(
        row => row.collection === PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION
      );
    }

    /** The rows written since `before` was read, by id: dialects agree on no order. */
    async function addedSince(before: ActivityRow[]): Promise<ActivityRow[]> {
      const seen = new Set(before.map(row => String(row.id)));
      return (await rows()).filter(row => !seen.has(String(row.id)));
    }

    const factsOf = (row: ActivityRow): Record<string, unknown> =>
      (typeof row.metadata === "string"
        ? JSON.parse(row.metadata)
        : row.metadata) as Record<string, unknown>;

    async function call(
      method: "GET" | "PATCH",
      path: string[],
      headers: Record<string, string>,
      body?: unknown,
      origin = ORIGIN
    ) {
      const req = new Request(`${ORIGIN}/api/${path.join("/")}`, {
        method,
        headers: {
          origin,
          ...headers,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const res = await createDynamicHandlers()[method](req, {
        params: Promise.resolve({ params: path }),
      });
      const text = await res.text();
      return {
        status: res.status,
        text,
        body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
      };
    }

    const rest = (
      method: "GET" | "PATCH",
      cookie: string,
      body?: unknown,
      origin = ORIGIN
    ) => call(method, ["plugin-super-admin-emails"], { cookie }, body, origin);

    /** The rows the owner-email limits keep in the database store. */
    async function limitRows(): Promise<number> {
      return (await t.adapter.select<{ id: unknown }>("nextly_limit_store"))
        .length;
    }

    async function permissionIds(slugs: string[]): Promise<string[]> {
      const ids: string[] = [];
      for (let page = 1; ; page++) {
        const found = await t.nextly.permissions.find({ limit: 100, page });
        ids.push(
          ...found.items
            .filter(p => slugs.includes(p.slug))
            .map(p => String(p.id))
        );
        if (!found.meta.hasNext) break;
      }
      return ids;
    }

    const send = (dedupeKey: string) =>
      ctx?.notify?.superAdmins({
        event: CHANGED,
        subject: "AI providers changed",
        body: "Added: Mistral (mistral)",
        dedupeKey,
        adminPath: "/admin/settings/activity-log",
      });

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
      t = await createTestNextly({
        dialect,
        plugins: [
          definePlugin({
            name: "owner-mail-provider",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: { emailProviders: [capturing] },
          } as never),
          definePlugin({
            name: PLUGIN,
            version: "1.0.0",
            nextly: ">=0.0.0",
            admin: { appearance: { label: "Owner Mail" } },
            contributes: { superAdminEmails: [CHANGED] },
            init(context: PluginContext) {
              ctx = context;
              // The plugin's own queued-email observer: it must never be
              // told of an email to the owners, which would name them.
              context.services.email.onQueuedEmailChange(change => {
                observed.push(change);
              });
            },
          } as never),
        ],
      });
      await t.nextly.emailProviders.create({
        data: {
          name: "Capturing",
          type: "capturing-owner-mail",
          fromEmail: "site@owner-mail.test",
          configuration: {},
          isDefault: true,
        },
      });
      const services = new ServiceContainer(t.adapter);
      await seedAllPermissions();
      await seedRolePresets(t.adapter, consoleLogger);
      // The install's first account is its owner, made super-admin by its
      // creation, which also makes the role.
      const made = await t.nextly.users.create({
        email: "owner@owner-mail.test",
        password: "Password123!",
        data: { name: "owner", isActive: true },
      });
      ownerId = String((made.item as { id: string | number }).id);
      const superAdminRole = await roleIdOf(SUPER_ADMIN_SLUG);
      owner = {
        cookie: await sessionOf(ownerId, "owner", superAdminRole),
        email: "owner@owner-mail.test",
      };
      secondOwner = await person(services, "second-owner", superAdminRole);
      formerOwner = await person(
        services,
        "former-owner",
        superAdminRole,
        false
      );
      editor = await person(services, "editor", await roleIdOf("editor"));
      const readerRole = await t.nextly.roles.create({
        data: {
          name: "owner-mail-log-reader",
          slug: "owner-mail-log-reader",
          permissionIds: await permissionIds([
            "read-activity-log",
            "read-settings",
          ]),
        },
      });
      logReader = await person(
        services,
        "log-reader",
        String(readerRole.item.id)
      );
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      vi.unstubAllEnvs();
    });

    it("emails each active owner once, and records one System row with no words of the email", async () => {
      sent.length = 0;
      const before = await rows();
      const limitsBefore = await limitRows();
      expect(await send("generation-1")).toEqual({
        status: "queued",
        recipients: 2,
      });
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
      expect(sentTo()).not.toContain(formerOwner.email);
      expect(sentTo()).not.toContain(editor.email);
      expect(sent[0].subject).toBe("[Owner Mail] AI providers changed");

      // The plugin's own observer heard nothing of it.
      expect(observed).toEqual([]);
      // Counted in the database store, though the site keeps its other
      // limits in memory: a restart or another instance finds this count.
      expect(await limitRows()).toBeGreaterThan(limitsBefore);
      const added = await addedSince(before);
      expect(added).toHaveLength(1);
      expect(added[0].actorType).toBe("system");
      expect(added[0].action).toBe("run");
      expect(factsOf(added[0])).toEqual({
        plugin: PLUGIN,
        event: "providers-changed",
        recipients: 2,
      });
      const written = JSON.stringify(added[0]);
      expect(written).not.toContain("Mistral");
      expect(written).not.toContain("@owner-mail.test");
    });

    it("skips the same dedupe key again, with no email and no row", async () => {
      sent.length = 0;
      const before = (await rows()).length;
      expect(await send("generation-1")).toEqual({
        status: "skipped",
        reason: "duplicate",
      });
      expect(await rows()).toHaveLength(before);
      expect(sent).toHaveLength(0);
    });

    it("lists the event for an owner, refuses an editor and another site's page, and an owner's turning it off skips the next send", async () => {
      const listed = await rest("GET", owner.cookie);
      expect(listed.status, listed.text).toBe(200);
      expect(listed.body.items).toEqual([
        {
          plugin: PLUGIN,
          pluginLabel: "Owner Mail",
          event: "providers-changed",
          label: "AI providers changed in the config",
          why: "Content may now be sent to a new AI provider.",
          perDay: 3,
          enabled: true,
        },
      ]);

      expect((await rest("GET", editor.cookie)).status).toBe(403);
      const choice = {
        plugin: PLUGIN,
        event: "providers-changed",
        enabled: false,
      };
      expect((await rest("PATCH", editor.cookie, choice)).status).toBe(403);
      expect(
        (await rest("PATCH", owner.cookie, choice, "https://evil.example"))
          .status
      ).toBe(403);

      const before = await rows();
      const turned = await rest("PATCH", owner.cookie, choice);
      expect(turned.status, turned.text).toBe(200);
      const added = await addedSince(before);
      expect(added).toHaveLength(1);
      expect(added[0].actorType).toBe("user");
      expect(factsOf(added[0])).toMatchObject({
        plugin: PLUGIN,
        event: "providers-changed",
        enabled: false,
      });

      sent.length = 0;
      const rowsBefore = (await rows()).length;
      expect(await send("generation-2")).toEqual({
        status: "skipped",
        reason: "turned-off",
      });
      expect(await rows()).toHaveLength(rowsBefore);
      expect(sent).toHaveLength(0);

      // Back on, it sends again.
      expect(
        (await rest("PATCH", owner.cookie, { ...choice, enabled: true })).status
      ).toBe(200);
      expect(await send("generation-2")).toEqual({
        status: "queued",
        recipients: 2,
      });
    });

    it("sends for one of two calls made at once with the same dedupe key, and the other spends nothing", async () => {
      sent.length = 0;
      const before = await rows();
      const results = await Promise.all([
        send("generation-3"),
        send("generation-3"),
      ]);
      expect(results.filter(result => result?.status === "queued")).toEqual([
        { status: "queued", recipients: 2 },
      ]);
      // The other is told to ask again where the first had not sent it yet.
      const other = results.find(result => result?.status !== "queued");
      expect([
        { status: "unavailable" },
        { status: "skipped", reason: "duplicate" },
      ]).toContainEqual(other);
      expect(await send("generation-3")).toEqual({
        status: "skipped",
        reason: "duplicate",
      });
      expect(await addedSince(before)).toHaveLength(1);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
    });

    it("refuses an API key and an agent pass on the owners' route, whatever they hold", async () => {
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: Record<string, unknown>
        ) => Promise<{ key: string }>;
      };
      const { key } = await keys.createApiKey(ownerId, {
        name: "owner full-access key",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const pass = await signAccessToken(
        await buildClaims({
          userId: ownerId,
          email: owner.email,
          name: "owner",
          image: null,
          roleIds: [await roleIdOf(SUPER_ADMIN_SLUG)],
          sessionEpoch: 0,
        }),
        SECRET,
        900,
        "agentPass"
      );
      for (const authorization of [`Bearer ${key}`, `Bearer ${pass}`]) {
        for (const method of ["GET", "PATCH"] as const) {
          const answer = await call(
            method,
            ["plugin-super-admin-emails"],
            { authorization },
            method === "PATCH"
              ? { plugin: PLUGIN, event: "providers-changed", enabled: false }
              : undefined
          );
          expect([401, 403], `${method} ${answer.text}`).toContain(
            answer.status
          );
        }
      }
      // And nothing was turned off by either.
      const listed = await rest("GET", owner.cookie);
      expect(
        (listed.body.items as Array<{ enabled: boolean }>)[0].enabled
      ).toBe(true);
    });

    it("keeps the rows from someone who reads the Activity log but is no owner", async () => {
      // A row of the site's settings, which the reader may read, so their
      // read finds rows and leaves these out, rather than finding none.
      await recordSettingsActivity({
        action: "update",
        collection: "settings",
        entityId: "general",
        entityTitle: "General",
        changedFields: ["applicationName"],
        metadata: { area: "general" },
        actor: { type: "user", id: ownerId },
      });
      const asOwner = await call("GET", ["activity-log"], {
        cookie: owner.cookie,
      });
      expect(asOwner.status, asOwner.text).toBe(200);
      expect(asOwner.text).toContain(
        PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION
      );
      const asReader = await call("GET", ["activity-log"], {
        cookie: logReader.cookie,
      });
      expect(asReader.status, asReader.text).toBe(200);
      expect(
        (asReader.body.items as unknown[]).length,
        "the reader sees other rows"
      ).toBeGreaterThan(0);
      expect(asReader.text).not.toContain(
        PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION
      );
    });
  });
}
