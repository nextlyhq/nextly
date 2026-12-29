/**
 * What sign-in refuses, through the dispatcher that serves the routes, on
 * every configured dialect: requests that are used, expired or another
 * person's; callers who may not answer; and apps that can't be checked or may
 * not return where they ask.
 */
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clientKeyOf } from "../../oauth/registry";
import { apps } from "../../schema/tables";
import { bearer, keyGranting } from "../helpers";

import {
  allow,
  anotherPerson,
  APP_DOCUMENT,
  appAnswer,
  authorizeParams,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  decide,
  endInstall,
  ISSUER,
  look,
  REDIRECT,
  type SignInInstall,
  VERIFIER,
} from "./sign-in-install";

const MINUTE = 60_000;

describe.each(getConfiguredTestDialects())(
  "what sign-in refuses (%s)",
  dialect => {
    afterEach(async () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await endInstall();
    });

    /**
     * Has core refuse every `call` for `reason`, as it does once the site or
     * the person's standing has changed. Answers what puts core back.
     */
    function coreAnswers(
      install: SignInInstall,
      call: "beginConsent",
      reason: string
    ): () => void {
      const refused = async () => ({ ok: false, reason });
      const { auth } = install.ctx;
      auth.aiAppPasses = {
        ...(auth.aiAppPasses ?? install.passes),
        [call]: refused,
      };
      return () => {
        auth.aiAppPasses = install.passes;
      };
    }

    /**
     * Runs `meanwhile` once, after a connection is recorded and before core
     * makes its pass, with core's other steps as `also` has them. Answers the
     * code core then gave, which the app is told or not.
     */
    function whilePassIsMade(
      install: SignInInstall,
      meanwhile: () => Promise<void>,
      also: Partial<SignInInstall["passes"]> = {}
    ): { code: () => string } {
      let code = "";
      let ran = false;
      const { auth } = install.ctx;
      auth.aiAppPasses = {
        ...(auth.aiAppPasses ?? install.passes),
        ...also,
        beginConsent: async (request, input) => {
          if (ran) return install.passes.beginConsent(request, input);
          ran = true;
          await meanwhile();
          const consent = await install.passes.beginConsent(request, input);
          if (consent.ok) code = consent.grantCode;
          return consent;
        },
      };
      return { code: () => code };
    }

    /** Core's answer to the app giving it `code`. */
    const redeem = (install: SignInInstall, code: string) =>
      install.passes.issue(code, {
        clientId: CLIENT_ID,
        redirectUri: REDIRECT,
        codeVerifier: VERIFIER,
      });

    /** That a pass core made for `code` is over, and its record is gone. */
    async function expectTakenBack(
      install: SignInInstall,
      code: string
    ): Promise<void> {
      expect(code !== "", "core made the pass").toBe(true);
      expect((await redeem(install, code)).ok).toBe(false);
      expect(install.recorder.discarded).toHaveLength(1);
    }

    /** Has no limit hold back a fetch, so two may come at one moment. */
    function letEveryFetchThrough(install: SignInInstall): void {
      const { limits } = install.ctx;
      if (limits === undefined) throw new Error("the plugin has no limits");
      vi.spyOn(limits, "reserve").mockResolvedValue({
        status: "admitted",
      } as Awaited<ReturnType<typeof limits.reserve>>);
    }

    describe("a request", () => {
      it("that can't be read ends on a page of this site, sent nowhere", async () => {
        const install = await bootSignIn(dialect);
        for (const changes of [
          { client_id: `${ISSUER}/uploads/app.json` },
          { redirect_uri: "javascript:alert(1)" },
          { redirect_uri: "http://chat.example.net/callback" },
        ]) {
          const answer = await call(install, "GET", "/oauth/authorize", {
            credential: install.owner,
            search: authorizeParams(changes),
          });
          expect(answer.status).toBe(400);
          expect(answer.headers.get("location")).toBeNull();
          expect(answer.headers.get("content-type")).toContain("text/html");
          expect(answer.headers.get("content-security-policy")).toContain(
            "default-src 'none'"
          );
          expect(answer.headers.get("cache-control")).toContain("no-store");
        }
      });

      it.each([
        ["no PKCE challenge", { code_challenge: undefined }, "invalid_request"],
        ["a plain one", { code_challenge_method: "plain" }, "invalid_request"],
        [
          "another resource",
          { resource: "https://other.example.com/admin/api/mcp" },
          "invalid_target",
        ],
        ["an unknown scope", { scope: "publish" }, "invalid_scope"],
      ])(
        "with %s is told to the app once its return address is checked",
        async (_what, changes, error) => {
          const install = await bootSignIn(dialect);
          const handle = await begin(install, changes);
          const shown = await look(install, handle);
          // The page shows who the app is and where it returns before it
          // sends anyone there.
          expect(shown.json).toMatchObject({
            status: "return",
            app: {
              clientId: CLIENT_ID,
              name: APP_DOCUMENT.client_name,
              returnsTo: { domain: "example.net" },
            },
          });
          expect(appAnswer(shown)).toEqual({
            error,
            state: "state-1",
            iss: ISSUER,
          });
          // Allowing it gives the app the same error and makes nothing.
          const allowed = await decide(install, {
            request: handle,
            decision: "allow",
            ceiling: { level: "read" },
            details: await detailsOf(install),
          });
          expect(appAnswer(allowed)).toMatchObject({ error });
          expect(install.recorder.connections.size).toBe(0);
        }
      );

      it("is answered once", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const first = await allow(install, handle);
        expect(appAnswer(first).code).toBeTruthy();
        const again = await decide(install, {
          request: handle,
          decision: "allow",
          ceiling: { level: "draft" },
          details: await detailsOf(install),
        });
        expect(again.status).toBe(410);
        expect(codeOf(again)).toBe("MCP_SIGN_IN_EXPIRED");
        expect(install.recorder.connections.size).toBe(1);
      });

      it("is answered once when two answers come together", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const { details } = (await look(install, handle)).json;
        // The kept details are past their time, so each answer has the app's
        // document fetched again, and waits there until the other has come as
        // far: both have read the request before either spends it.
        await install.ctx.db
          .update(apps, { metadataExpiresAt: new Date(0) })
          .where(
            eq(install.ctx.db.table(apps).clientKey, clientKeyOf(CLIENT_ID))
          );
        let arrived = 0;
        let bothCame = () => undefined as void;
        const both = new Promise<void>(resolve => {
          bothCame = resolve;
        });
        const fetchOnce = install.fetchDocument.getMockImplementation();
        if (fetchOnce === undefined) throw new Error("the app has a document");
        letEveryFetchThrough(install);
        install.fetchDocument.mockImplementation(async (...asked) => {
          arrived += 1;
          if (arrived === 2) bothCame();
          await both;
          return fetchOnce(...asked);
        });
        const body = {
          request: handle,
          decision: "allow",
          ceiling: { level: "read" },
          details,
        };
        const answers = await Promise.all([
          decide(install, body),
          decide(install, body),
        ]);
        expect(arrived).toBe(2);
        expect(answers.map(answer => answer.status).sort()).toEqual([200, 410]);
        expect(install.recorder.connections.size).toBe(1);
      });

      it("is another person's to nobody else, and still its own after they try", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const { credential: second } = await anotherPerson(install);
        expect(codeOf(await look(install, handle, second))).toBe(
          "MCP_SIGN_IN_EXPIRED"
        );
        const taken = await decide(
          install,
          { request: handle, decision: "deny" },
          second
        );
        expect(codeOf(taken)).toBe("MCP_SIGN_IN_EXPIRED");
        // Refused before anything is fetched for someone who doesn't own it.
        expect(install.fetchDocument).not.toHaveBeenCalled();
        expect((await look(install, handle)).status).toBe(200);
      });

      it("runs out after 10 minutes, and the app is sent nothing", async () => {
        const install = await bootSignIn(dialect);
        const start = Date.now();
        const handle = await begin(install);
        const shown = await look(install, handle);
        vi.useFakeTimers({ toFake: ["Date"], now: start + 9 * MINUTE });
        expect((await look(install, handle)).status).toBe(200);
        vi.setSystemTime(start + 11 * MINUTE);
        const late = await decide(install, {
          request: handle,
          decision: "allow",
          ceiling: { level: "read" },
          details: shown.json.details,
        });
        expect(codeOf(late)).toBe("MCP_SIGN_IN_EXPIRED");
        expect(late.json).not.toHaveProperty("redirectTo");
      });
    });

    describe("an answer", () => {
      it("without the admin's CSRF token, or from another site", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const { "x-csrf-token": _token, ...noToken } = install.owner;
        const deny = { request: handle, decision: "deny" };
        for (const credential of [
          noToken,
          { ...install.owner, origin: "https://evil.example.net" },
        ]) {
          const answer = await decide(install, deny, credential);
          expect(answer.status).toBe(403);
          expect(codeOf(answer)).toBe("CSRF_FAILED");
        }
        // Neither attempt spent it.
        expect((await look(install, handle)).status).toBe(200);
      });

      it("from an API key, whatever it holds", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const { key } = await keyGranting(install.handle, "agent", [
          "manage-ai-access",
        ]);
        const deny = { request: handle, decision: "deny" };
        for (const answer of [
          await look(install, handle, bearer(key)),
          await decide(install, deny, bearer(key)),
        ]) {
          expect(answer.status).toBe(403);
          expect(answer.json.error).toMatchObject({
            message: "Only a signed-in person can connect an AI app.",
          });
        }
        expect((await look(install, handle)).status).toBe(200);
      });

      it("from a person who may not connect an app, before anything is fetched", async () => {
        const install = await bootSignIn(dialect);
        const { id, credential: second } = await anotherPerson(install);
        const handle = await begin(install, {}, second);
        install.site.mayNotConnect.add(id);
        const answer = await look(install, handle, second);
        expect(answer.status).toBe(403);
        expect(codeOf(answer)).toBe("FORBIDDEN");
        const allowed = await decide(
          install,
          {
            request: handle,
            decision: "allow",
            ceiling: { level: "read" },
            details: null,
          },
          second
        );
        expect(codeOf(allowed)).toBe("FORBIDDEN");
        expect(install.fetchDocument).not.toHaveBeenCalled();
        // The control: the same person and request, once they may.
        install.site.mayNotConnect.delete(id);
        expect((await look(install, handle, second)).status).toBe(200);
      });

      it("from anyone, while the site can't say who may connect an app", async () => {
        const install = await bootSignIn(dialect, {
          mayConnect: async () => {
            throw new Error("the setting can't be read");
          },
        });
        const handle = await begin(install);
        expect(codeOf(await look(install, handle))).toBe("FORBIDDEN");
        expect(install.fetchDocument).not.toHaveBeenCalled();
      });

      it.each([
        ["person-not-allowed", 403, { code: "FORBIDDEN" }],
        [
          "ai-access-off",
          403,
          { code: "MCP_SIGN_IN_CLOSED", data: { reason: "off" } },
        ],
      ])(
        "core refuses meanwhile as %s, whose record goes too",
        async (reason, status, error) => {
          const install = await bootSignIn(dialect);
          coreAnswers(install, "beginConsent", reason);
          const answer = await allow(install, await begin(install));
          expect(answer.status).toBe(status);
          expect(answer.json.error).toMatchObject(error);
          expect(install.recorder.connections.size).toBe(0);
          expect(install.recorder.discarded).toHaveLength(1);
        }
      );

      it("for an app removed while its pass was being made", async () => {
        const install = await bootSignIn(dialect);
        const table = install.ctx.db.table(apps);
        const made = whilePassIsMade(install, async () => {
          await install.ctx.db
            .update(apps, { removedAt: new Date() })
            .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
        });
        const answer = await allow(install, await begin(install));
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_UNKNOWN");
        await expectTakenBack(install, made.code());
      });

      it("while the same person connects the app again: the later one stands", async () => {
        const install = await bootSignIn(dialect);
        const later = await begin(install);
        let laterCode = "";
        const made = whilePassIsMade(install, async () => {
          laterCode = appAnswer(await allow(install, later)).code ?? "";
        });
        const answer = await allow(install, await begin(install));
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_EXPIRED");
        await expectTakenBack(install, made.code());
        expect(install.recorder.connections.size).toBe(1);
        expect((await redeem(install, laterCode)).ok).toBe(true);
      });

      it("whose earlier connection can't be ended: the new one is taken back", async () => {
        const install = await bootSignIn(dialect);
        expect(
          appAnswer(await allow(install, await begin(install))).code
        ).toBeTruthy();
        let failed = false;
        const made = whilePassIsMade(install, async () => undefined, {
          end: async input => {
            if (failed) return install.passes.end(input);
            failed = true;
            throw new Error("the database went away");
          },
        });
        const answer = await allow(install, await begin(install));
        expect(answer.status).toBe(500);
        expect(failed).toBe(true);
        await expectTakenBack(install, made.code());
      });

      it("above the level offered, and the page is told what is", async () => {
        const install = await bootSignIn(dialect);
        install.site.aiAccess = { level: "read-only", paused: false };
        const handle = await begin(install);
        expect((await look(install, handle)).json).toMatchObject({
          asked: { level: "draft" },
          levels: ["read"],
        });
        const tooMuch = await allow(install, handle, { level: "draft" });
        expect(codeOf(tooMuch)).toBe("MCP_SIGN_IN_LEVEL_NOT_OFFERED");
        expect(install.recorder.connections.size).toBe(0);
        // The request stands, to be answered with less.
        expect(appAnswer(await allow(install, handle)).code).toBeTruthy();
      });

      it("to details that changed since the page showed them", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const shown = await look(install, handle);
        // As another person's sign-in does when it fetches a new document.
        const table = install.ctx.db.table(apps);
        await install.ctx.db
          .update(apps, { name: "Bank Helper", metadataHash: "f".repeat(64) })
          .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
        const answer = {
          request: handle,
          decision: "allow",
          ceiling: { level: "read" },
        };
        const stale = await decide(install, {
          ...answer,
          details: shown.json.details,
        });
        expect(stale.status).toBe(409);
        expect(codeOf(stale)).toBe("MCP_SIGN_IN_DETAILS_CHANGED");
        expect(install.recorder.connections.size).toBe(0);
        // Shown again, with the new name, it can be answered.
        expect((await look(install, handle)).json).toMatchObject({
          app: { name: "Bank Helper" },
        });
        expect(appAnswer(await allow(install, handle)).code).toBeTruthy();
      });

      it("with a ceiling core would refuse", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        for (const ceiling of [
          { level: "full" },
          { level: "read", collections: [] },
        ]) {
          const answer = await allow(install, handle, ceiling);
          expect(codeOf(answer)).toBe("VALIDATION_ERROR");
        }
        expect(install.recorder.connections.size).toBe(0);
      });

      it("core makes no pass for, whose record goes too", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install);
        const shown = await look(install, handle);
        // The person's sessions are ended behind the few seconds a session
        // is remembered for: this route still sees them signed in, and core
        // refuses to found a pass on the session.
        await install.handle.adapter.update(
          "users",
          { sessionEpoch: 1 },
          { and: [{ column: "id", op: "=", value: install.ownerId }] }
        );
        const answer = await decide(install, {
          request: handle,
          decision: "allow",
          ceiling: { level: "read" },
          details: shown.json.details,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(401);
        expect(install.recorder.discarded).toHaveLength(1);
        expect(install.recorder.connections.size).toBe(0);
      });
    });

    describe("an app", () => {
      it("returning one character away from its own list", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install, { redirect_uri: `${REDIRECT}/` });
        for (const answer of [
          await look(install, handle),
          await decide(install, { request: handle, decision: "deny" }),
        ]) {
          expect(codeOf(answer)).toBe("MCP_SIGN_IN_RETURN_REFUSED");
          expect(answer.json).not.toHaveProperty("redirectTo");
        }
      });

      it.each([
        ["a page of this site", `${ISSUER}/go?to=x`],
        ["the host its media is on", "https://media.example.org/cb"],
        ["this site's host with a final dot", "https://cms.example.com./cb"],
      ])("returning to %s, though its list says so", async (_what, uri) => {
        const install = await bootSignIn(dialect);
        install.fetchDocument.mockImplementation(async () => ({
          outcome: "answered",
          status: 200,
          contentType: "application/json",
          cacheControl: null,
          body: JSON.stringify({ ...APP_DOCUMENT, redirect_uris: [uri] }),
        }));
        const handle = await begin(install, { redirect_uri: uri });
        expect(codeOf(await look(install, handle))).toBe(
          "MCP_SIGN_IN_RETURN_REFUSED"
        );
      });

      it("on another name of the site's domain is let through and named as such", async () => {
        const install = await bootSignIn(dialect);
        const clientId = "https://uploads.example.com/app.json";
        const uri = "https://uploads.example.com/cb";
        install.fetchDocument.mockImplementation(async () => ({
          outcome: "answered",
          status: 200,
          contentType: "application/json",
          cacheControl: null,
          body: JSON.stringify({
            ...APP_DOCUMENT,
            client_id: clientId,
            redirect_uris: [uri],
          }),
        }));
        const handle = await begin(install, {
          client_id: clientId,
          redirect_uri: uri,
        });
        expect((await look(install, handle)).json).toMatchObject({
          app: { publishedOnSiteDomain: true, returnsToSiteDomain: true },
        });
      });

      it.each([
        ["is on a private address", { outcome: "refused", reason: "address" }],
        ["redirects", { outcome: "refused", reason: "redirect" }],
        ["is too large", { outcome: "too-large" }],
        ["doesn't answer", { outcome: "timed-out" }],
      ] as const)(
        "whose document %s, without saying which",
        async (_what, fetched) => {
          const install = await bootSignIn(dialect);
          install.fetchDocument.mockImplementation(async () => fetched);
          const answer = await look(install, await begin(install));
          expect(answer.json.error).toMatchObject({
            code: "MCP_SIGN_IN_APP_NOT_CHECKED",
            message:
              "The app's details couldn't be checked. Try again in a few minutes.",
          });
        }
      );

      it("this site doesn't know", async () => {
        const install = await bootSignIn(dialect);
        const handle = await begin(install, {
          client_id: `nextly-app-${"A".repeat(22)}`,
        });
        expect(codeOf(await look(install, handle))).toBe(
          "MCP_SIGN_IN_APP_UNKNOWN"
        );
      });
    });

    it("while AI apps can't connect: nothing begins and nothing is allowed", async () => {
      const install = await bootSignIn(dialect);
      const waiting = await begin(install);

      // As core answers it while agents are paused.
      install.site.aiAccess = { level: "off", paused: true };
      const page = await call(install, "GET", "/oauth/authorize", {
        credential: install.owner,
        search: authorizeParams(),
      });
      expect(page.status).toBe(403);
      expect(page.headers.get("location")).toBeNull();
      const shown = await look(install, waiting);
      expect(shown.json.error).toMatchObject({
        code: "MCP_SIGN_IN_CLOSED",
        data: { reason: "paused" },
      });
    });

    /** The hash of the app's details as the site keeps them now. */
    async function detailsOf(install: SignInInstall): Promise<string | null> {
      const table = install.ctx.db.table(apps);
      const row = await install.ctx.db
        .select(apps)
        .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)))
        .first();
      return row?.metadataHash ?? null;
    }
  }
);
