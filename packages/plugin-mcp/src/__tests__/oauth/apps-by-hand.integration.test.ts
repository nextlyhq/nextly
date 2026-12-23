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
import { resolveClient } from "../../oauth/registry";
import { mcpPlugin } from "../../plugin";
import { apps } from "../../schema/tables";
import {
  ALLOWED,
  bearer,
  keyGranting,
  ownerOf,
  type Handlers,
} from "../helpers";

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
      const plugin = mcpPlugin({ enabled: true, allowedHosts: [ALLOWED] });
      let captured: PluginContext | undefined;
      const handle = await createTestNextly({
        dialect,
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

    /** One call to the routes: its status and its JSON. */
    async function call(
      handlers: Handlers,
      method: "GET" | "POST" | "DELETE",
      segments: string[],
      credential: Credential,
      body?: unknown
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const headers: Record<string, string> = { host: ALLOWED, ...credential };
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await handlers[method](
        new Request(`${ORIGIN}/api/${segments.join("/")}`, {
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

    const list = (h: Handlers, c: Credential) =>
      call(h, "GET", ["mcp", "apps"], c);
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

      // Each change is in the audit log, with the person who made it and the
      // app's id, and nothing else.
      const [addedRow] = await auditRows(
        handle,
        "nextlyhq-plugin-mcp.ai-app.added-by-hand"
      );
      const [removedRow] = await auditRows(
        handle,
        "nextlyhq-plugin-mcp.ai-app.removed"
      );
      expect(addedRow?.actorUserId).toBe(ownerId);
      expect(metadataOf(addedRow?.metadata)).toEqual({ appId: item.id });
      expect(removedRow?.actorUserId).toBe(ownerId);
      expect(metadataOf(removedRow?.metadata)).toEqual({ appId: item.id });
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

    it("refuses anyone not signed in", async () => {
      const { handlers } = await boot();
      expect((await list(handlers, {})).status).toBe(401);
      expect((await add(handlers, { origin: ORIGIN }, GEMINI)).status).toBe(
        401
      );
    });

    it("refuses a signed-in person without manage-ai-access", async () => {
      const { handle, ctx, handlers } = await boot();
      const user = await handle.nextly.users.create({
        email: "editor@example.com",
        password: "Password123!",
        data: { name: "Editor", isActive: true },
      });
      const readUsers = (
        await handle.nextly.permissions.find({ limit: 1000 })
      ).items.find(permission => permission.slug === "read-users");
      const role = await handle.nextly.roles.create({
        data: {
          name: "Reader",
          slug: "reader",
          permissionIds: [String(readUsers?.id)],
        },
      });
      await new ServiceContainer(handle.adapter).userRoles.assignRoleToUser(
        user.item.id,
        role.item.id
      );
      const editor = await sessionOf(user.item.id, "editor@example.com");

      expect((await list(handlers, editor)).status).toBe(403);
      expect((await add(handlers, editor, GEMINI)).status).toBe(403);
      expect(await ctx.db.select(apps).all()).toEqual([]);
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
    });

    it("refuses a write from a session that sent no CSRF token", async () => {
      const { ctx, handlers, owner } = await boot();
      const withoutToken = { cookie: owner.cookie ?? "", origin: ORIGIN };
      expect((await add(handlers, withoutToken, GEMINI)).status).toBe(403);
      expect(await ctx.db.select(apps).all()).toEqual([]);
    });
  }
);
