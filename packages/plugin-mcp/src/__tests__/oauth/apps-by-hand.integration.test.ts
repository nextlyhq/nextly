/**
 * Apps added by hand, through the dispatcher that serves the routes, on every
 * configured dialect: who may add, list and remove them, what an added app's
 * client ID then does at sign-in, and what the audit log records.
 *
 * The callers are real: a session cookie signed as core signs one, with the
 * CSRF token the admin sends, and an API key minted by core's key service.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientDocumentFetcher } from "../../oauth/document-fetch";
import { clientKeyOf, resolveClient } from "../../oauth/registry";
import { buildMcpPlugin } from "../../plugin";
import { apps } from "../../schema/tables";
import {
  ALLOWED,
  bearer,
  keyGranting,
  ownerOf,
  type Handlers,
} from "../helpers";

import { EVERY_PART, LISTED } from "./every-part";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** How a caller authenticates: headers to add to a request. */
type Credential = Record<string, string>;

/** A session cookie for `userId`, with the admin's CSRF token. */
async function sessionOf(userId: string, email: string): Promise<Credential> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email,
      name: email,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return {
    cookie: `nextly_session=${token}; nextly_csrf=${CSRF}`,
    "x-csrf-token": CSRF,
    origin: ORIGIN,
  };
}

/** A fetcher no case may reach: an app added by hand is never fetched. */
const unreachableFetcher = vi.fn<ClientDocumentFetcher>(async () => {
  throw new Error("this case must not fetch");
});

describe.each(getConfiguredTestDialects())(
  "apps added by hand (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** Boot with the endpoint on; the plugin's context, the handlers and the owner's session. */
    async function boot(): Promise<{
      handle: TestNextly;
      ctx: PluginContext;
      handlers: Handlers;
      owner: Credential;
      ownerId: string;
    }> {
      const plugin = buildMcpPlugin(
        { enabled: true, allowedHosts: [ALLOWED] },
        EVERY_PART
      );
      let captured: PluginContext | undefined;
      const handle = await createTestNextly({
        dialect,
        pluginConsent: LISTED,
        plugins: [{ ...plugin, init: ctx => void (captured = ctx) }],
      });
      current = handle;
      if (captured === undefined) throw new Error("the plugin did not start");
      // The install's first user holds the seeded super-admin role, and so
      // `manage-ai-access`.
      const ownerId = await ownerOf(handle);
      return {
        handle,
        ctx: captured,
        handlers: createDynamicHandlers(),
        owner: await sessionOf(ownerId, "owner@example.com"),
        ownerId,
      };
    }

    /** One call to the routes, with an optional query string: its status and its JSON. */
    async function call(
      handlers: Handlers,
      method: "GET" | "POST" | "DELETE",
      segments: string[],
      credential: Credential,
      body?: unknown,
      search = ""
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const headers: Record<string, string> = { host: ALLOWED, ...credential };
      if (body !== undefined) headers["content-type"] = "application/json";
      const query = search === "" ? "" : `?${search}`;
      const response = await handlers[method](
        new Request(`${ORIGIN}/api/${segments.join("/")}${query}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params: segments }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        json: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
      };
    }

    const list = (h: Handlers, c: Credential, search = "") =>
      call(h, "GET", ["mcp", "apps"], c, undefined, search);
    const add = (h: Handlers, c: Credential, body: unknown) =>
      call(h, "POST", ["mcp", "apps"], c, body);
    const remove = (h: Handlers, c: Credential, id: string) =>
      call(h, "DELETE", ["mcp", "apps", id], c);

    const GEMINI = {
      name: "Gemini CLI",
      redirectUris: [
        "http://localhost:7777/oauth/callback",
        "http://localhost:7777/oauth/callback",
      ],
    };

    /** The audit rows of `kind`. */
    async function auditRows(handle: TestNextly, kind: string) {
      return handle.adapter.select<{
        kind: string;
        actorUserId: string | null;
        metadata: unknown;
      }>("audit_log", {
        where: { and: [{ column: "kind", op: "=", value: kind }] },
      });
    }

    /** The trace a row records beside an app's name: its SHA-256 and length. */
    const nameTrace = (name: string): string =>
      `sha256 ${createHash("sha256").update(name, "utf8").digest("hex")}, ${[...name].length} characters`;

    const metadataOf = (value: unknown): Record<string, unknown> =>
      typeof value === "string"
        ? (JSON.parse(value) as Record<string, unknown>)
        : ((value ?? {}) as Record<string, unknown>);

    it("adds, lists and removes an app, whose client ID signs in until it is removed", async () => {
      const { handle, ctx, handlers, owner, ownerId } = await boot();

      const added = await add(handlers, owner, GEMINI);
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      const item = added.json.item as {
        id: string;
        clientId: string;
        name: string;
        redirectUris: string[];
      };
      expect(item.clientId).toMatch(/^nextly-app-[0-9A-Za-z]{22}$/);
      expect(item).toMatchObject({
        name: "Gemini CLI",
        // The repeated address is kept once.
        redirectUris: ["http://localhost:7777/oauth/callback"],
      });

      const listed = await list(handlers, owner);
      expect(listed.status).toBe(200);
      expect(listed.json).toMatchObject({
        items: [{ id: item.id, clientId: item.clientId, name: "Gemini CLI" }],
        meta: { total: 1, page: 1, hasNext: false, hasPrev: false },
      });

      const resolverDeps = {
        ctx,
        fetchDocument: unreachableFetcher,
        siteHosts: new Set([ALLOWED]),
      };
      expect(
        await resolveClient(resolverDeps, item.clientId, { userId: ownerId })
      ).toMatchObject({ ok: true, from: "by-hand" });

      const removed = await remove(handlers, owner, item.id);
      expect(removed.status, JSON.stringify(removed.json)).toBe(200);
      expect((await list(handlers, owner)).json).toMatchObject({
        items: [],
        meta: { total: 0 },
      });
      expect(
        await resolveClient(resolverDeps, item.clientId, { userId: ownerId })
      ).toMatchObject({ ok: false, reason: "unknown" });
      // Removed once; a second removal finds nothing.
      expect((await remove(handlers, owner, item.id)).status).toBe(404);
      expect(unreachableFetcher).not.toHaveBeenCalled();

      // Each change is in the audit log, with the person who made it, the
      // app's id, its name and each of its return addresses.
      const [addedRow] = await auditRows(
        handle,
        "nextlyhq-plugin-mcp.ai-app.added-by-hand"
      );
      const [removedRow] = await auditRows(
        handle,
        "nextlyhq-plugin-mcp.ai-app.removed"
      );
      expect(addedRow?.actorUserId).toBe(ownerId);
      const recorded = {
        appId: item.id,
        appName: "Gemini CLI",
        appNameSha256: nameTrace("Gemini CLI"),
        redirectUri1: "http://localhost:7777/oauth/callback",
      };
      expect(metadataOf(addedRow?.metadata)).toEqual(recorded);
      expect(removedRow?.actorUserId).toBe(ownerId);
      expect(metadataOf(removedRow?.metadata)).toEqual(recorded);
    });

    it("records all ten return addresses at their longest, each readable from the audit row, on add and on remove", async () => {
      const { handle, handlers, owner } = await boot();
      // Ten different https addresses of 255 characters, the longest accepted.
      const addresses = Array.from({ length: 10 }, (_, n) => {
        const start = `https://app.example.com/callback/${n}/`;
        return `${start}${"a".repeat(255 - start.length)}`;
      });
      expect(addresses.every(address => address.length === 255)).toBe(true);

      const added = await add(handlers, owner, {
        name: "Long Addresses",
        redirectUris: addresses,
      });
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      const id = (added.json.item as { id: string }).id;
      expect((await remove(handlers, owner, id)).status).toBe(200);

      const expected = Object.fromEntries(
        addresses.map((address, n) => [`redirectUri${n + 1}`, address])
      );
      for (const kind of [
        "nextlyhq-plugin-mcp.ai-app.added-by-hand",
        "nextlyhq-plugin-mcp.ai-app.removed",
      ]) {
        const [row] = await auditRows(handle, kind);
        expect(metadataOf(row?.metadata), kind).toEqual({
          appId: id,
          appName: "Long Addresses",
          appNameSha256: nameTrace("Long Addresses"),
          ...expected,
        });
      }
    });

    it.each(["Basic CLI", "Bearer Bot"])(
      "records a trace of the name %j, which core keeps out of the row as a possible credential",
      async name => {
        const { handle, handlers, owner } = await boot();
        const added = await add(handlers, owner, {
          name,
          redirectUris: ["http://localhost:7777/oauth/callback"],
        });
        expect(added.status, JSON.stringify(added.json)).toBe(201);
        const [row] = await auditRows(
          handle,
          "nextlyhq-plugin-mcp.ai-app.added-by-hand"
        );
        const facts = metadataOf(row?.metadata);
        // Core's own choice, written through its real audit write: a value
        // that begins like an Authorization header is left out of the row.
        expect(facts.appName).toBeUndefined();
        // The trace stays: the name's SHA-256 and length.
        expect(facts.appNameSha256).toBe(nameTrace(name));
      }
    );

    it("lists apps added in one second newest id first, each once, in one order on every read", async () => {
      const { ctx, handlers, owner } = await boot();
      // Six apps with one created time, as apps added within one second are
      // stored. Their ids are written out of order, so neither the order the
      // rows went in nor its reverse is the order the list promises.
      const idOf = (n: number) => `01a2b000-0000-7000-8000-00000000000${n}`;
      const createdAt = new Date("2026-12-25T05:00:00.000Z");
      for (const n of [3, 0, 5, 1, 4, 2]) {
        const clientId = `nextly-app-${"A".repeat(21)}${n}`;
        await ctx.db.insert(apps, {
          id: idOf(n),
          kind: "by-hand",
          clientId,
          clientKey: clientKeyOf(clientId),
          nameKey: String(n).repeat(64),
          name: `Tied App ${n}`,
          host: null,
          redirectUris: JSON.stringify(["http://localhost:7777/cb"]),
          createdAt,
        });
      }

      // Two pages of three, read three times over.
      for (let read = 0; read < 3; read += 1) {
        const ids: string[] = [];
        for (const page of [1, 2]) {
          const answer = await list(handlers, owner, `page=${page}&limit=3`);
          expect(answer.status).toBe(200);
          for (const item of answer.json.items as { id: string }[]) {
            ids.push(item.id);
          }
        }
        expect(ids).toEqual([5, 4, 3, 2, 1, 0].map(idOf));
      }
    });

    it("answers a repeated add with the app already added, never a second one", async () => {
      const { handle, ctx, handlers, owner } = await boot();
      const first = await add(handlers, owner, GEMINI);
      expect(first.status).toBe(201);
      const firstItem = first.json.item as { id: string; clientId: string };

      // The same request again, as one repeated after its answer was lost.
      const again = await add(handlers, owner, {
        ...GEMINI,
        redirectUris: [...GEMINI.redirectUris].reverse(),
      });
      expect(again.status, JSON.stringify(again.json)).toBe(200);
      expect(again.json.item).toMatchObject({
        id: firstItem.id,
        clientId: firstItem.clientId,
      });
      expect(await ctx.db.select(apps).all()).toHaveLength(1);
      expect(
        await auditRows(handle, "nextlyhq-plugin-mcp.ai-app.added-by-hand")
      ).toHaveLength(1);
    });

    it("refuses the same name with other addresses, in any letter case, until the app holding it is removed", async () => {
      const { ctx, handlers, owner } = await boot();
      const first = await add(handlers, owner, GEMINI);
      const firstItem = first.json.item as { id: string; clientId: string };
      const other = {
        name: "gemini cli",
        redirectUris: ["http://localhost:9999/elsewhere"],
      };

      const taken = await add(handlers, owner, other);
      expect(taken.status).toBe(409);
      expect(taken.json).toMatchObject({ error: { code: "CONFLICT" } });
      expect(await ctx.db.select(apps).all()).toHaveLength(1);

      // Removing the app frees its name.
      expect((await remove(handlers, owner, firstItem.id)).status).toBe(200);
      const freed = await add(handlers, owner, other);
      expect(freed.status, JSON.stringify(freed.json)).toBe(201);
      expect((freed.json.item as { clientId: string }).clientId).not.toBe(
        firstItem.clientId
      );
    });

    it("counts names that read the same as one name: letter case, a decomposed accent, runs of spaces and invisible characters", async () => {
      const { ctx, handlers, owner } = await boot();
      const addresses = ["http://localhost:7777/oauth/callback"];
      const first = await add(handlers, owner, {
        name: "Café CLI",
        redirectUris: addresses,
      });
      expect(first.status).toBe(201);
      const firstId = (first.json.item as { id: string }).id;
      // The key is made from the name by this plugin and stored as 64 hex
      // digits, so every database compares the same string, whatever its
      // collation would make of the name.
      const [row] = await ctx.db.select(apps).all();
      expect(row?.nameKey).toMatch(/^[0-9a-f]{64}$/);

      for (const name of [
        "CAFÉ cli",
        "Cafe\u0301 CLI",
        "Café   CLI",
        "Ca\u200bfé CLI",
        " café cli ",
        // A variation selector after the accent, and a zero-width space
        // between a letter and its accent.
        "Café\uFE0F CLI",
        "Cafe\u200b\u0301 CLI",
      ]) {
        const again = await add(handlers, owner, {
          name,
          redirectUris: addresses,
        });
        expect(again.status, JSON.stringify(name)).toBe(200);
        expect((again.json.item as { id: string }).id).toBe(firstId);
        const other = await add(handlers, owner, {
          name,
          redirectUris: ["http://localhost:9999/elsewhere"],
        });
        expect(other.status, JSON.stringify(name)).toBe(409);
      }
      expect(await ctx.db.select(apps).all()).toHaveLength(1);
    });

    it("counts an emoji shown as an emoji or as text as one name, and keeps it as given", async () => {
      const { handlers, owner } = await boot();
      const first = await add(handlers, owner, {
        name: "❤️ Notes",
        redirectUris: ["http://localhost:7777/oauth/callback"],
      });
      expect(first.status).toBe(201);
      expect((first.json.item as { name: string }).name).toBe("❤️ Notes");
      // The heart without its variation selector, which some systems draw
      // the same.
      const other = await add(handlers, owner, {
        name: "\u2764 notes",
        redirectUris: ["http://localhost:9999/elsewhere"],
      });
      expect(other.status, JSON.stringify(other.json)).toBe(409);
    });

    it("answers two adds of one name at the same moment with one app, never an error", async () => {
      const { handle, ctx, handlers, owner } = await boot();
      const statuses = (answers: { status: number }[]) =>
        answers.map(answer => answer.status).sort((a, b) => a - b);

      // The same request twice at once, as a double click sends it: one adds
      // the app, the other answers with it. No read comes before the insert,
      // so the loser always meets the unique name key, at any timing.
      const same = await Promise.all([
        add(handlers, owner, GEMINI),
        add(handlers, owner, GEMINI),
      ]);
      expect(statuses(same), JSON.stringify(same)).toEqual([200, 201]);
      const [a, b] = same.map(
        answer => (answer.json.item as { id: string }).id
      );
      expect(a).toBe(b);

      // One name with other addresses at once: the second is told it is taken.
      const other = await Promise.all([
        add(handlers, owner, {
          name: "Other CLI",
          redirectUris: ["http://localhost:7001/cb"],
        }),
        add(handlers, owner, {
          name: "other cli",
          redirectUris: ["http://localhost:7002/cb"],
        }),
      ]);
      expect(statuses(other), JSON.stringify(other)).toEqual([201, 409]);
      expect(await ctx.db.select(apps).all()).toHaveLength(2);
      expect(
        await auditRows(handle, "nextlyhq-plugin-mcp.ai-app.added-by-hand")
      ).toHaveLength(2);
    });

    it("refuses an app link, naming the address and why", async () => {
      const { ctx, handlers, owner } = await boot();
      const refused = await add(handlers, owner, {
        name: "Cursor",
        redirectUris: [
          "https://www.cursor.com/agents/mcp/oauth/callback",
          "cursor://anysphere.cursor-retrieval/callback",
        ],
      });
      expect(refused.status).toBe(400);
      expect(refused.json).toMatchObject({
        error: {
          code: "VALIDATION_ERROR",
          data: {
            errors: [
              {
                path: "redirectUris[1]",
                code: "APP_LINK",
                message: expect.stringContaining("cursor://"),
              },
            ],
          },
        },
      });
      expect(await ctx.db.select(apps).all()).toEqual([]);
    });

    /** An app the owner adds, for a case that tries to remove it. */
    async function anAppToRemove(handlers: Handlers, owner: Credential) {
      const made = await add(handlers, owner, {
        name: "App To Keep",
        redirectUris: ["http://localhost:7001/cb"],
      });
      expect(made.status).toBe(201);
      return (made.json.item as { id: string }).id;
    }

    /** Whether the app with `id` is still live: not removed. */
    async function stillLive(ctx: PluginContext, id: string) {
      const rows = await ctx.db.select(apps).all();
      return rows.some(row => row.id === id && row.removedAt === null);
    }

    it("refuses anyone not signed in", async () => {
      const { ctx, handlers, owner } = await boot();
      const id = await anAppToRemove(handlers, owner);
      expect((await list(handlers, {})).status).toBe(401);
      expect((await add(handlers, { origin: ORIGIN }, GEMINI)).status).toBe(
        401
      );
      expect((await remove(handlers, { origin: ORIGIN }, id)).status).toBe(401);
      expect(await stillLive(ctx, id)).toBe(true);
    });

    it("refuses a signed-in person without manage-ai-access", async () => {
      const { handle, ctx, handlers, owner } = await boot();
      const id = await anAppToRemove(handlers, owner);
      const user = await handle.nextly.users.create({
        email: "editor@example.com",
        password: "Password123!",
        data: { name: "Editor", isActive: true },
      });
      // A role holding one permission that is not manage-ai-access, made by
      // the helper the key suites make their roles with.
      const { roleId } = await keyGranting(handle, "editor", ["read-users"]);
      const assigned = await new ServiceContainer(
        handle.adapter
      ).userRoles.assignRoleToUser(user.item.id, roleId);
      expect(assigned.success).toBe(true);
      const editor = await sessionOf(user.item.id, "editor@example.com");

      expect((await list(handlers, editor)).status).toBe(403);
      expect((await add(handlers, editor, GEMINI)).status).toBe(403);
      expect((await remove(handlers, editor, id)).status).toBe(403);
      expect(await stillLive(ctx, id)).toBe(true);
      expect(await ctx.db.select(apps).all()).toHaveLength(1);
    });

    it("refuses an API key, even one holding manage-ai-access", async () => {
      const { ctx, handlers, owner } = await boot();
      const { key } = await keyGranting(current as TestNextly, "ai", [
        "manage-ai-access",
      ]);

      const asKey = await add(handlers, bearer(key), GEMINI);
      expect(asKey.status).toBe(403);
      expect(asKey.json).toMatchObject({
        error: { message: "Only a signed-in person can manage AI apps." },
      });
      expect((await list(handlers, bearer(key))).status).toBe(403);
      expect(await ctx.db.select(apps).all()).toEqual([]);

      // The control: the same request from a signed-in person is served.
      expect((await add(handlers, owner, GEMINI)).status).toBe(201);

      // Nor may the key remove an app.
      const id = await anAppToRemove(handlers, owner);
      const removing = await remove(handlers, bearer(key), id);
      expect(removing.status).toBe(403);
      expect(removing.json).toMatchObject({
        error: { message: "Only a signed-in person can manage AI apps." },
      });
      expect(await stillLive(ctx, id)).toBe(true);
    });

    it("refuses a write from a session that sent no CSRF token", async () => {
      const { ctx, handlers, owner } = await boot();
      const withoutToken = { cookie: owner.cookie ?? "", origin: ORIGIN };
      expect((await add(handlers, withoutToken, GEMINI)).status).toBe(403);
      expect(await ctx.db.select(apps).all()).toEqual([]);

      const id = await anAppToRemove(handlers, owner);
      expect((await remove(handlers, withoutToken, id)).status).toBe(403);
      expect(await stillLive(ctx, id)).toBe(true);
      // The control: with the token, the same removal is served.
      expect((await remove(handlers, owner, id)).status).toBe(200);
    });
  }
);
