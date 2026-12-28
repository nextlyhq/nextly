/**
 * A person connecting an AI app, from the address the app sends them to, to
 * the one-use code it is given, through the dispatcher that serves the
 * routes, on every configured dialect; and what is there on an install that
 * doesn't serve sign-in.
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

import { mcpPlugin } from "../../plugin";

import {
  allow,
  appAnswer,
  authorizeParams,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  decide,
  endInstall,
  HOST,
  ISSUER,
  look,
  LOOPBACK,
  REDIRECT,
  RESOURCE,
  type SignInInstall,
  VERIFIER,
} from "./sign-in-install";

/** The access token core gives for the code of an app just allowed. */
async function passFor(
  install: SignInInstall,
  app: { clientId: string; redirectUri: string } = {
    clientId: CLIENT_ID,
    redirectUri: REDIRECT,
  }
): Promise<string> {
  const handle = await begin(install, {
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
  });
  const { code } = appAnswer(await allow(install, handle));
  const issued = await install.passes.issue(code ?? "", {
    ...app,
    codeVerifier: VERIFIER,
  });
  if (!issued.ok) throw new Error(`core gave no pass: ${issued.reason}`);
  return issued.accessToken;
}

/** Whether the door would take `accessToken`, and if not, why core refuses it. */
async function standing(
  install: SignInInstall,
  accessToken: string
): Promise<string> {
  const checked = await install.passes.check(accessToken, {
    audience: RESOURCE,
  });
  return checked.ok ? "stands" : checked.reason;
}

describe.each(getConfiguredTestDialects())(
  "an AI app signing in (%s)",
  dialect => {
    afterEach(endInstall);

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

    it("goes from consent to a code, recorded with exactly what the person allowed", async () => {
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
    });

    it("may return to this computer on any port, and only the port", async () => {
      const install = await bootSignIn(dialect);
      const elsewhere = LOOPBACK.replace("33418", "52011");
      const handle = await begin(install, { redirect_uri: elsewhere });
      const shown = await look(install, handle);
      expect(shown.json).toMatchObject({
        app: { returnsToThisComputer: true, returnsToSiteDomain: false },
      });
      expect(appAnswer(await allow(install, handle)).code).toBeTruthy();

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
      expect(codeOf(await look(install, handle))).toBe("MCP_SIGN_IN_EXPIRED");
    });

    it("added by hand signs in with its client ID, and stops at once when it is removed", async () => {
      const install = await bootSignIn(dialect);
      const added = await call(install, "POST", "/apps", {
        credential: install.owner,
        type: "application/json",
        body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK] }),
      });
      const { item } = (await added.json()) as {
        item: { id: string; clientId: string };
      };
      const accessToken = await passFor(install, {
        clientId: item.clientId,
        redirectUri: LOOPBACK,
      });
      expect(install.fetchDocument).not.toHaveBeenCalled();
      expect(await standing(install, accessToken)).toBe("stands");

      const removed = await call(install, "DELETE", `/apps/${item.id}`, {
        credential: install.owner,
      });
      expect(removed.status).toBe(200);
      expect(await standing(install, accessToken)).toBe("revoked");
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
      const accessToken = await passFor(install, {
        clientId: item.clientId,
        redirectUri: LOOPBACK,
      });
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

      vi.spyOn(install.recorder, "connectionsOf").mockRejectedValueOnce(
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

    it("connecting again ends the connection it replaces, once the new one stands", async () => {
      const install = await bootSignIn(dialect);
      const first = await passFor(install);
      const second = await passFor(install);
      expect(await standing(install, first)).toBe("revoked");
      expect(await standing(install, second)).toBe("stands");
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
      for (const path of ["/oauth/authorize", "/oauth/request", "/apps"]) {
        const answer = await call(install, "GET", path);
        expect(answer.status, path).toBe(unserved.status);
        expect(await answer.text(), path).toBe(expected);
      }
      const answer = await call(install, "POST", "/oauth/grant");
      expect(answer.status).toBe(unserved.status);
    });

    it.each([
      ["with no address configured", undefined],
      ["configured over http", "http://cms.example.com"],
    ])("%s: starts, and answers not found", async (_what, address) => {
      const install = await bootSignIn(dialect, {}, address ?? null);
      for (const [method, path] of [
        ["GET", "/oauth/authorize"],
        ["GET", "/oauth/request"],
        ["POST", "/oauth/grant"],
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
