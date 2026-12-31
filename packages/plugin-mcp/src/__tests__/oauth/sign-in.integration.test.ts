/**
 * An AI app signing in, from finding out how to renewing its tokens, through
 * the dispatcher that serves the routes, on every configured dialect; and
 * what is there on an install that doesn't serve sign-in.
 *
 * The passes are core's own, checked as the door would check them.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  authorizationServerRoute,
  protectedResourceRoute,
} from "../../next/index";
import { mcpPlugin } from "../../plugin";
import { apps } from "../../schema/tables";
import {
  bearer,
  callTool,
  dataOf,
  initialize,
  keyGranting,
  params,
} from "../helpers";

import {
  allow,
  appAnswer,
  authorizeParams,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  connected,
  decide,
  endInstall,
  exchange,
  HOST,
  ISSUER,
  look,
  LOOPBACK,
  READ_POSTS,
  REDIRECT,
  refresh,
  RESOURCE,
  standing,
  VERIFIER,
} from "./sign-in-install";

const wellKnown = (path: string) => new Request(`${ISSUER}/.well-known${path}`);

describe.each(getConfiguredTestDialects())(
  "an AI app signing in (%s)",
  dialect => {
    afterEach(endInstall);

    it("finds both documents at the site's root, and no way to register", async () => {
      const install = await bootSignIn(dialect);
      const server = await authorizationServerRoute(install.handlers).GET(
        wellKnown("/oauth-authorization-server")
      );
      expect(server.status).toBe(200);
      expect(server.headers.get("access-control-allow-origin")).toBe("*");
      expect(server.headers.get("cache-control")).toBe("public, max-age=300");
      const document = (await server.json()) as Record<string, unknown>;
      expect(document).toMatchObject({
        issuer: ISSUER,
        authorization_endpoint: `${RESOURCE}/oauth/authorize`,
        token_endpoint: `${RESOURCE}/oauth/token`,
      });
      expect(document).not.toHaveProperty("registration_endpoint");

      const { GET } = protectedResourceRoute(install.handlers);
      const resource = await GET(
        wellKnown("/oauth-protected-resource/admin/api/mcp")
      );
      expect(resource.status).toBe(200);
      expect(await resource.json()).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
      });
      // A document for any other path would name a resource it isn't about.
      for (const other of ["", "/admin/api", "/admin/api/mcp/x"]) {
        const answer = await GET(
          wellKnown(`/oauth-protected-resource${other}`)
        );
        expect(answer.status, other).toBe(404);
      }

      // Nothing answers where a registration would go: the same answer as an
      // address nobody serves.
      const unserved = await call(install, "POST", "/oauth/nothing-here");
      const register = await call(install, "POST", "/oauth/register", {
        type: "application/json",
        body: "{}",
      });
      expect(register.status).toBe(unserved.status);
      expect(await register.text()).toBe(await unserved.text());
    });

    it("sends a person who isn't signed in to sign in, and back to the same request", async () => {
      const install = await bootSignIn(dialect);
      const answer = await call(install, "GET", "/oauth/authorize", {
        search: authorizeParams(),
      });
      expect(answer.status).toBe(302);
      const to = new URL(answer.headers.get("location") ?? "", ISSUER);
      expect(to.origin).toBe(ISSUER);
      expect(to.pathname).toBe("/admin/login");
      expect(to.searchParams.get("next")).toBe(
        `/admin/api/mcp/oauth/authorize?${authorizeParams()}`
      );
      // Nobody may make the site fetch an address without signing in.
      expect(install.fetchDocument).not.toHaveBeenCalled();
    });

    it("is given a one-use code, which core takes from that app alone", async () => {
      const install = await bootSignIn(dialect);
      const { code } = appAnswer(await allow(install, await begin(install)));
      const proof = {
        codeVerifier: VERIFIER,
        clientId: CLIENT_ID,
        redirectUri: REDIRECT,
      };
      const issued = await install.passes.issue(code ?? "", proof);
      expect(issued).toMatchObject({ ok: true, scope: "read" });
      expect(await install.passes.issue(code ?? "", proof)).toMatchObject({
        ok: false,
      });
    });

    it("goes from consent to tokens the door takes, holding what the person allowed", async () => {
      const install = await bootSignIn(dialect);
      const handle = await begin(install);
      // Nothing is fetched until the consent page asks who the app is.
      expect(install.fetchDocument).not.toHaveBeenCalled();

      const shown = await look(install, handle);
      expect(shown.status, JSON.stringify(shown.json)).toBe(200);
      expect(shown.json).toMatchObject({
        status: "ask",
        app: {
          kind: "metadata-document",
          name: "Chat Helper",
          clientId: CLIENT_ID,
          publishedBy: { domain: "example.net", host: "chat.example.net" },
          returnsTo: { domain: "example.net", host: "chat.example.net" },
          domainsDiffer: false,
          returnsToThisComputer: false,
          publishedOnSiteDomain: false,
          returnsToSiteDomain: false,
        },
        asked: { level: "draft" },
        levels: ["read", "draft"],
      });
      expect(shown.json.details).toMatch(/^[0-9a-f]{64}$/);

      const ceiling = { level: "draft", collections: ["posts", "pages"] };
      const allowed = await decide(install, {
        request: handle,
        decision: "allow",
        ceiling,
        details: shown.json.details,
      });
      const back = appAnswer(allowed);
      expect(String(allowed.json.redirectTo).startsWith(`${REDIRECT}?`)).toBe(
        true
      );
      expect(back).toEqual({
        code: expect.any(String),
        state: "state-1",
        iss: ISSUER,
      });

      // Recorded with exactly what was chosen, and the details agreed to.
      const [connection] = [...install.recorder.connections.values()];
      expect(connection).toMatchObject({
        userId: install.ownerId,
        app: { clientId: CLIENT_ID, detailsHash: shown.json.details },
        ceiling,
        resource: RESOURCE,
      });

      const tokens = await exchange(install, back.code ?? "");
      expect(tokens.status, String(tokens.json.error)).toBe(200);
      expect(tokens.json).toMatchObject({
        token_type: "Bearer",
        scope: "read drafts",
      });
      expect(tokens.json.expires_in).toBeGreaterThan(14 * 60);
      expect(tokens.json.expires_in).toBeLessThanOrEqual(15 * 60);

      const checked = await install.passes.check(
        String(tokens.json.access_token),
        { audience: RESOURCE }
      );
      expect(checked).toMatchObject({
        ok: true,
        pass: {
          connectionId: connection?.connectionId,
          userId: install.ownerId,
          appName: "Chat Helper",
          audience: RESOURCE,
          clientId: CLIENT_ID,
          scope: "read drafts",
          // Core's own order: the level and the two collections, no third.
          ceiling: { level: "draft", collections: ["pages", "posts"] },
        },
      });
    });

    it("is let in at the endpoint by its token, and told of what the person allowed alone", async () => {
      // What it may then do is `ai-app-calls.integration.test.ts`.
      const install = await bootSignIn(dialect);
      const atTheDoor = (credential: Record<string, string>) =>
        install.handlers.POST(initialize(credential), params("mcp"));
      for (const ceiling of [READ_POSTS, { ...READ_POSTS, level: "draft" }]) {
        const { accessToken } = await connected(install, ceiling);
        // The token is good: core takes it, with exactly that ceiling.
        expect(
          await install.passes.check(accessToken, { audience: RESOURCE })
        ).toMatchObject({ ok: true, pass: { ceiling } });
        expect((await atTheDoor(bearer(accessToken))).status).toBe(200);
        // The owner reads the pages and the home page too.
        const told = await callTool<{ entities: unknown }>(
          install.handlers,
          bearer(accessToken),
          "get_initial_context",
          {}
        );
        expect(dataOf(told).entities).toEqual([
          { slug: "posts", kind: "collection" },
        ]);
      }
      // The control: the same request with a key is served.
      const { key } = await keyGranting(install.handle, "door", ["read-posts"]);
      expect((await atTheDoor(bearer(key))).status).toBe(200);
    });

    it("renews its tokens, and the one replaced ends the connection if it comes back", async () => {
      const install = await bootSignIn(dialect);
      const first = await connected(install);
      const renewed = await refresh(install, first.refreshToken);
      expect(renewed.status, String(renewed.json.error)).toBe(200);
      expect(renewed.json.scope).toBe("read");
      expect(renewed.json.refresh_token === first.refreshToken).toBe(false);
      expect(await standing(install, String(renewed.json.access_token))).toBe(
        "stands"
      );

      const again = await refresh(install, first.refreshToken);
      expect(again).toMatchObject({
        status: 400,
        json: { error: "invalid_grant" },
      });
      expect(await standing(install, String(renewed.json.access_token))).toBe(
        "revoked"
      );
    });

    it("may return to this computer on any port, and only the port", async () => {
      const install = await bootSignIn(dialect);
      const elsewhere = LOOPBACK.replace("33418", "52011");
      const handle = await begin(install, { redirect_uri: elsewhere });
      const shown = await look(install, handle);
      expect(shown.json).toMatchObject({
        app: { returnsToThisComputer: true, returnsToSiteDomain: false },
      });
      const { code } = appAnswer(await allow(install, handle));
      const tokens = await exchange(install, code ?? "", {
        redirect_uri: elsewhere,
      });
      expect(tokens.status, String(tokens.json.error)).toBe(200);

      const otherPath = await begin(install, {
        redirect_uri: `${elsewhere}/x`,
      });
      expect(codeOf(await look(install, otherPath))).toBe(
        "MCP_SIGN_IN_RETURN_REFUSED"
      );
    });

    it("is told when the person doesn't allow it, and nothing is made", async () => {
      const install = await bootSignIn(dialect);
      const handle = await begin(install);
      const denied = await decide(install, {
        request: handle,
        decision: "deny",
      });
      expect(appAnswer(denied)).toEqual({
        error: "access_denied",
        state: "state-1",
        iss: ISSUER,
      });
      expect(install.recorder.connections.size).toBe(0);
      // Answered once: it can't be allowed after.
      expect(codeOf(await look(install, handle))).toBe("MCP_SIGN_IN_USED");
    });

    it("added by hand signs in with its client ID", async () => {
      const install = await bootSignIn(dialect);
      const added = await call(install, "POST", "/apps", {
        credential: install.owner,
        type: "application/json",
        body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK] }),
      });
      const { item } = (await added.json()) as {
        item: { id: string; clientId: string };
      };
      const handle = await begin(install, {
        client_id: item.clientId,
        redirect_uri: LOOPBACK,
      });
      expect((await look(install, handle)).json).toMatchObject({
        app: { kind: "by-hand", publishedBy: null },
        details: null,
      });
      const { code } = appAnswer(await allow(install, handle));
      const app = { client_id: item.clientId, redirect_uri: LOOPBACK };
      const tokens = await exchange(install, code ?? "", app);
      expect(tokens.status, String(tokens.json.error)).toBe(200);
      expect(install.fetchDocument).not.toHaveBeenCalled();

      // Removed, it stops at once: its token is refused, and so is a renewal.
      const removed = await call(install, "DELETE", `/apps/${item.id}`, {
        credential: install.owner,
      });
      expect(removed.status).toBe(200);
      expect(await standing(install, String(tokens.json.access_token))).toBe(
        "revoked"
      );
      expect(
        await refresh(install, String(tokens.json.refresh_token), app)
      ).toMatchObject({ status: 401, json: { error: "invalid_client" } });
    });

    it("whose removal fails part way is on the audit log once, and asking again finishes it", async () => {
      const install = await bootSignIn(dialect);
      const added = await call(install, "POST", "/apps", {
        credential: install.owner,
        type: "application/json",
        body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK] }),
      });
      const { item } = (await added.json()) as {
        item: { id: string; clientId: string };
      };
      const app = { client_id: item.clientId, redirect_uri: LOOPBACK };
      const { code } = appAnswer(
        await allow(install, await begin(install, app))
      );
      const tokens = await exchange(install, code ?? "", app);
      const accessToken = String(tokens.json.access_token);
      const remove = async () =>
        (
          await call(install, "DELETE", `/apps/${item.id}`, {
            credential: install.owner,
          })
        ).status;
      const removals = async () =>
        (
          await install.handle.adapter.select("audit_log", {
            where: {
              and: [
                {
                  column: "kind",
                  op: "=",
                  value: "nextlyhq-plugin-mcp.ai-app.removed",
                },
              ],
            },
          })
        ).length;

      vi.spyOn(install.recorder, "endAll").mockRejectedValueOnce(
        new Error("the database went away")
      );
      expect(await remove()).toBe(500);
      expect(await removals()).toBe(1);
      expect(await standing(install, accessToken)).toBe("stands");

      // Removed already, and its connections end now.
      expect(await remove()).toBe(404);
      expect(await standing(install, accessToken)).toBe("revoked");
      expect(await removals()).toBe(1);
    });

    it.each([
      ["a page of the site", `${ISSUER}/callback`],
      ["the host its media is on", "https://media.example.org/callback"],
    ])(
      "added by hand can't return to %s, and is refused when it is added",
      async (_what, uri) => {
        const install = await bootSignIn(dialect);
        const added = await call(install, "POST", "/apps", {
          credential: install.owner,
          type: "application/json",
          body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK, uri] }),
        });
        expect(added.status).toBe(400);
        expect(await added.json()).toMatchObject({
          error: {
            code: "VALIDATION_ERROR",
            data: {
              errors: [{ path: "redirectUris[1]", code: "ON_THIS_SITE" }],
            },
          },
        });
        expect(await install.ctx.db.select(apps).count()).toBe(0);
      }
    );

    it("connected again keeps the connection it had: the two may be two computers", async () => {
      const install = await bootSignIn(dialect);
      const first = await connected(install);
      const second = await connected(install);
      expect(await standing(install, first.accessToken)).toBe("stands");
      expect(await standing(install, second.accessToken)).toBe("stands");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "an install that serves no sign-in (%s)",
  dialect => {
    let handle: TestNextly | undefined;

    afterEach(async () => {
      await handle?.destroy();
      handle = undefined;
      await endInstall();
    });

    it("as shipped: starts without being listed, and has no sign-in address", async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ISSUER);
      // No `pluginConsent`: a site isn't asked to list the plugin for
      // something it doesn't serve.
      handle = await createTestNextly({
        dialect,
        plugins: [mcpPlugin({ enabled: true, allowedHosts: [HOST] })],
      });
      const install = { handlers: createDynamicHandlers() };
      const unserved = await call(install, "GET", "/oauth/nothing-here");
      const expected = await unserved.text();
      for (const path of [
        "/oauth/metadata/server",
        "/oauth/metadata/resource",
        "/oauth/authorize",
        "/oauth/request",
        "/apps",
      ]) {
        const answer = await call(install, "GET", path);
        expect(answer.status, path).toBe(unserved.status);
        expect(await answer.text(), path).toBe(expected);
      }
      for (const path of ["/oauth/grant", "/oauth/token"]) {
        const answer = await call(install, "POST", path);
        expect(answer.status, path).toBe(unserved.status);
      }
      expect(
        (
          await authorizationServerRoute(install.handlers).GET(
            wellKnown("/oauth-authorization-server")
          )
        ).status
      ).toBe(404);
      expect(
        (
          await protectedResourceRoute(install.handlers).GET(
            wellKnown("/oauth-protected-resource/admin/api/mcp")
          )
        ).status
      ).toBe(404);
    });

    it.each([
      ["with no address configured", undefined],
      ["configured over http", "http://cms.example.com"],
    ])("%s: starts, and answers not found", async (_what, address) => {
      const install = await bootSignIn(dialect, {}, address ?? null);
      for (const [method, path] of [
        ["GET", "/oauth/metadata/server"],
        ["GET", "/oauth/authorize"],
        ["GET", "/oauth/request"],
        ["POST", "/oauth/grant"],
        ["POST", "/oauth/token"],
      ] as const) {
        const answer = await call(install, method, path, {
          credential: install.owner,
          search: authorizeParams(),
        });
        expect(answer.status, path).toBe(404);
      }
    });
  }
);
