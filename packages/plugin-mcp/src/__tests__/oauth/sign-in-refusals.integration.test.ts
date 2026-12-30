/**
 * What sign-in refuses, through the dispatcher that serves the routes, on
 * every configured dialect: requests that are used, expired or another
 * person's; callers who may not answer; apps that can't be checked or may not
 * return where they ask; and codes and tokens presented wrongly or twice.
 *
 * Tokens are compared inside a case and asserted on by the answer, so none is
 * printed by a failure.
 */
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clientKeyOf } from "../../oauth/registry";
import { MAX_TOKEN_REQUEST_BYTES } from "../../oauth/sign-in/token-request";
import { apps } from "../../schema/tables";
import { bearer, keyGranting } from "../helpers";

import {
  addedByHand,
  allow,
  anotherPerson,
  APP_DOCUMENT,
  appAnswer,
  auditRows,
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
  ISSUER,
  look,
  REDIRECT,
  refresh,
  siteLetsConnect,
  siteOpens,
  standing,
  tellAddresses,
  tokenRequest,
  type SignInInstall,
  VERIFIER,
  READ_POSTS,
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
      call: "beginConsent" | "issue" | "rotate",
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

    /** A code an app was given, not yet exchanged. */
    async function codeFor(install: SignInInstall): Promise<string> {
      return appAnswer(await allow(install, await begin(install))).code ?? "";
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
            ceiling: READ_POSTS,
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
          ceiling: { ...READ_POSTS, level: "draft" },
          details: await detailsOf(install),
        });
        expect(again.status).toBe(410);
        expect(codeOf(again)).toBe("MCP_SIGN_IN_USED");
        expect(codeOf(await look(install, handle))).toBe("MCP_SIGN_IN_USED");
        // Said to nobody else, who learns no more than of one that ran out.
        const { credential: second } = await anotherPerson(install);
        expect(codeOf(await look(install, handle, second))).toBe(
          "MCP_SIGN_IN_EXPIRED"
        );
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
          .update(apps, {
            metadataExpiresAt: new Date(Date.now() - 60 * 60_000),
          })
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
          ceiling: READ_POSTS,
          details,
        };
        const answers = await Promise.all([
          decide(install, body),
          decide(install, body),
        ]);
        expect(arrived).toBe(2);
        expect(answers.map(answer => answer.status).sort()).toEqual([200, 410]);
        expect(answers.map(codeOf)).toContain("MCP_SIGN_IN_USED");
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
          ceiling: READ_POSTS,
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
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_NOT_ALLOWED");
        const allowed = await decide(
          install,
          {
            request: handle,
            decision: "allow",
            ceiling: READ_POSTS,
            details: null,
          },
          second
        );
        expect(codeOf(allowed)).toBe("MCP_SIGN_IN_NOT_ALLOWED");
        expect(install.fetchDocument).not.toHaveBeenCalled();
        // The control: the same person and request, once they may.
        install.site.mayNotConnect.delete(id);
        expect((await look(install, handle, second)).status).toBe(200);
      });

      it.each(["mayConnect", "aiAccess"] as const)(
        "from anyone, while the site can't read %s: they are told to try again, and no reason nobody gave",
        async setting => {
          let readable = true;
          const read = async () => {
            if (!readable) throw new Error("the setting can't be read");
          };
          const install = await bootSignIn(
            dialect,
            setting === "mayConnect"
              ? { mayConnect: async () => (await read(), true) }
              : {
                  aiAccess: async () => {
                    await read();
                    return { level: "drafts", paused: false };
                  },
                }
          );
          const handle = await begin(install);
          readable = false;
          for (const answer of [
            await look(install, handle),
            await decide(install, { request: handle, decision: "deny" }),
          ]) {
            expect(answer.status).toBe(503);
            expect(codeOf(answer)).toBe("MCP_SIGN_IN_TRY_AGAIN");
          }
          expect(install.fetchDocument).not.toHaveBeenCalled();
          readable = true;
          expect((await look(install, handle)).status).toBe(200);
        }
      );

      it.each(["ai-access-off", "person-not-allowed"])(
        "core holds back as %s, where neither setting says so: told to try again, and the record goes",
        async reason => {
          const install = await bootSignIn(dialect);
          const coreAgain = coreAnswers(install, "beginConsent", reason);
          const answer = await allow(install, await begin(install));
          expect(answer.status).toBe(503);
          expect(codeOf(answer)).toBe("MCP_SIGN_IN_TRY_AGAIN");
          expect(install.recorder.connections.size).toBe(0);
          coreAgain();
        }
      );

      // The site's own settings, changed once sign-in has asked its part.
      it.each<
        [
          string,
          (install: SignInInstall, personId: string) => Promise<void>,
          object,
        ]
      >([
        [
          "who may connect apps is changed",
          async (install, personId) => {
            install.site.mayNotConnect.add(personId);
            await siteLetsConnect(install, () => ({ who: "super-admins" }));
          },
          { code: "MCP_SIGN_IN_NOT_ALLOWED" },
        ],
        [
          "AI access is turned off",
          async install => {
            install.site.aiAccess = { level: "off", paused: false };
            await siteOpens(install, "drafts", "off");
          },
          { code: "MCP_SIGN_IN_CLOSED", data: { reason: "off" } },
        ],
      ])(
        "core refuses once %s meanwhile, whose record goes too",
        async (_what, change, error) => {
          const install = await bootSignIn(dialect);
          const { id, credential } = await anotherPerson(install);
          const waiting = await begin(install, {}, credential);
          whilePassIsMade(install, () => change(install, id));
          const answer = await allow(install, waiting, READ_POSTS, credential);
          expect(answer.status).toBe(403);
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

      it("whose pass core can't end again: its record is gone, so the pass is worth nothing", async () => {
        const install = await bootSignIn(dialect);
        const table = install.ctx.db.table(apps);
        const made = whilePassIsMade(
          install,
          async () => {
            await install.ctx.db
              .update(apps, { removedAt: new Date() })
              .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
          },
          {
            end: async () => {
              throw new Error("the database went away");
            },
          }
        );
        const answer = await allow(install, await begin(install));
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_UNKNOWN");
        expect(install.recorder.discarded).toHaveLength(1);
        await install.ctx.db
          .update(apps, { removedAt: null })
          .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
        expect(await exchange(install, made.code())).toMatchObject({
          status: 400,
          json: { error: "invalid_grant" },
        });
      });

      it("above the level offered, and the page is told what is", async () => {
        const install = await bootSignIn(dialect);
        install.site.aiAccess = { level: "read-only", paused: false };
        const handle = await begin(install);
        expect((await look(install, handle)).json).toMatchObject({
          asked: { level: "draft" },
          levels: ["read"],
        });
        const tooMuch = await allow(install, handle, {
          ...READ_POSTS,
          level: "draft",
        });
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
          ceiling: READ_POSTS,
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
          { ...READ_POSTS, level: "full" },
          { level: "read", collections: [] },
          // All of them is said by naming each.
          { level: "read" },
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
          ceiling: READ_POSTS,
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
        ["doesn't answer", { outcome: "timed-out" }],
      ] as const)(
        "whose details can't be read because it %s, without saying which",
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

      it.each([
        ["is too large", { outcome: "too-large" }],
        [
          "names no return address this site can use",
          {
            outcome: "answered",
            status: 200,
            contentType: "application/json",
            cacheControl: null,
            body: JSON.stringify({
              ...APP_DOCUMENT,
              redirect_uris: ["cursor://callback"],
            }),
          },
        ],
      ] as const)(
        "whose document %s, and isn't told to try again",
        async (_what, fetched) => {
          const install = await bootSignIn(dialect);
          install.fetchDocument.mockImplementation(async () => fetched);
          const answer = await look(install, await begin(install));
          expect(answer.status).toBe(400);
          expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_UNUSABLE");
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

    describe("while AI apps can't connect", () => {
      it("nothing begins, nothing is allowed, and a code or token waits unspent", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        const code = await codeFor(install);
        const waiting = await begin(install);

        // As core answers it while agents are paused.
        install.site.aiAccess = { level: "off", paused: true };
        // Nobody signs in only to be told so; whoever is signed in is told on
        // the consent page.
        const page = await call(install, "GET", "/oauth/authorize", {
          search: authorizeParams(),
        });
        expect(page.status).toBe(403);
        expect(page.headers.get("location")).toBeNull();
        expect(codeOf(await look(install, await begin(install)))).toBe(
          "MCP_SIGN_IN_CLOSED"
        );
        const shown = await look(install, waiting);
        expect(shown.json.error).toMatchObject({
          code: "MCP_SIGN_IN_CLOSED",
          data: { reason: "paused", mayChange: true },
        });
        for (const answer of [
          await exchange(install, code),
          await refresh(install, refreshToken),
        ]) {
          expect(answer).toMatchObject({
            status: 503,
            json: { error: "temporarily_unavailable" },
          });
          expect(answer.headers.get("retry-after")).toBe("60");
        }

        install.site.aiAccess = { level: "drafts", paused: false };
        expect((await exchange(install, code)).status).toBe(200);
      });
    });

    // Core refuses both for now alone, and spends nothing.
    it.each(["ai-access-off", "person-not-allowed"])(
      "refused by core as %s, a code or token is told to wait, not that it is over",
      async reason => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        /** `attempt` while core refuses `call`, then once it doesn't. */
        const refusedThenTaken = async (
          call: "issue" | "rotate",
          attempt: () => ReturnType<typeof exchange>
        ) => {
          const coreAgain = coreAnswers(install, call, reason);
          const answer = await attempt();
          expect(answer).toMatchObject({
            status: 503,
            json: { error: "temporarily_unavailable" },
          });
          expect(answer.headers.get("retry-after")).toBe("60");
          coreAgain();
          expect((await attempt()).status).toBe(200);
        };
        await refusedThenTaken("rotate", () => refresh(install, refreshToken));
        const code = await codeFor(install);
        await refusedThenTaken("issue", () => exchange(install, code));
      }
    );

    describe("a code", () => {
      it("without its verifier or return address, which leaves it to be used", async () => {
        const install = await bootSignIn(dialect);
        const code = await codeFor(install);
        for (const missing of ["code_verifier", "redirect_uri"]) {
          expect(
            await exchange(install, code, { [missing]: undefined })
          ).toMatchObject({ status: 400, json: { error: "invalid_request" } });
        }
        expect((await exchange(install, code)).status).toBe(200);
      });

      it.each([
        ["a wrong verifier", { code_verifier: "w".repeat(43) }],
        ["another return address", { redirect_uri: `${REDIRECT}/` }],
      ])("with %s, which ends it", async (_what, changes) => {
        const install = await bootSignIn(dialect);
        const code = await codeFor(install);
        expect(await exchange(install, code, changes)).toMatchObject({
          status: 400,
          json: { error: "invalid_grant" },
        });
        // The right holder can't use it either: it was in the wrong hands.
        expect(await exchange(install, code)).toMatchObject({
          json: { error: "invalid_grant" },
        });
      });

      it("for another resource, which ends it", async () => {
        const install = await bootSignIn(dialect);
        const code = await codeFor(install);
        expect(
          await exchange(install, code, {
            resource: "https://other.example.com/admin/api/mcp",
          })
        ).toMatchObject({ status: 400, json: { error: "invalid_target" } });
        expect(await exchange(install, code)).toMatchObject({
          json: { error: "invalid_grant" },
        });
      });

      it("used twice, which ends the connection and is recorded without the code", async () => {
        const install = await bootSignIn(dialect);
        const code = await codeFor(install);
        const first = await exchange(install, code);
        const accessToken = String(first.json.access_token);
        expect(await standing(install, accessToken)).toBe("stands");

        expect(await exchange(install, code)).toMatchObject({
          status: 400,
          json: { error: "invalid_grant" },
        });
        expect(await standing(install, accessToken)).toBe("revoked");
        const rows = await auditRows(
          install,
          "nextlyhq-plugin-mcp.ai-app.code-replayed"
        );
        expect(rows).toEqual([
          {
            appId: expect.any(String),
            appName: "Chat Helper",
            appNameSha256: expect.any(String),
          },
        ]);
      });

      it("presented again and again is recorded once, as the app it was given to, and who presented it", async () => {
        const install = await bootSignIn(dialect);
        const code = await codeFor(install);
        await exchange(install, code);
        const other = await addedByHand(install);
        const as = { client_id: other.clientId };
        for (let again = 0; again < 3; again += 1) {
          expect((await exchange(install, code, as)).status).toBe(400);
        }
        expect(
          await auditRows(install, "nextlyhq-plugin-mcp.ai-app.code-replayed")
        ).toEqual([
          {
            appId: expect.any(String),
            appName: "Chat Helper",
            appNameSha256: expect.any(String),
            presentedAs: other.clientId,
          },
        ]);
      });
    });

    describe("a refresh token", () => {
      it("of another client, which ends the connection", async () => {
        const install = await bootSignIn(dialect);
        const { accessToken, refreshToken } = await connected(install);
        const added = await call(install, "POST", "/apps", {
          credential: install.owner,
          type: "application/json",
          body: JSON.stringify({ name: "Other", redirectUris: [REDIRECT] }),
        });
        const { item } = (await added.json()) as { item: { clientId: string } };
        expect(
          await refresh(install, refreshToken, { client_id: item.clientId })
        ).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
        expect(await standing(install, accessToken)).toBe("revoked");
      });

      it("used twice at once, which gives tokens at most once and ends the connection", async () => {
        const install = await bootSignIn(dialect);
        const { accessToken, refreshToken } = await connected(install);
        const answers = await Promise.all([
          refresh(install, refreshToken),
          refresh(install, refreshToken),
        ]);
        const given = answers.filter(answer => answer.status === 200);
        expect(given.length).toBeLessThanOrEqual(1);
        expect(await standing(install, accessToken)).toBe("revoked");
        const rows = await auditRows(
          install,
          "nextlyhq-plugin-mcp.ai-app.refresh-token-reused"
        );
        expect(rows).toHaveLength(1);
      });

      it("asking for a scope there is none of, which leaves it to be used; and never gets more than was allowed", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install, READ_POSTS);
        expect(
          await refresh(install, refreshToken, { scope: "read publish" })
        ).toMatchObject({ status: 400, json: { error: "invalid_scope" } });
        expect(
          await refresh(install, refreshToken, { scope: "read drafts" })
        ).toMatchObject({ status: 200, json: { scope: "read" } });
      });
    });

    describe("a token request", () => {
      it("that isn't a form, is too long, or names no client", async () => {
        const install = await bootSignIn(dialect);
        const form = "application/x-www-form-urlencoded";
        for (const [type, body] of [
          ["application/json", JSON.stringify({ grant_type: "refresh_token" })],
          [form, `grant_type=${"x".repeat(MAX_TOKEN_REQUEST_BYTES)}`],
          [form, "grant_type=refresh_token"],
          [form, `grant_type=a&grant_type=b&client_id=${CLIENT_ID}`],
        ] as const) {
          const answer = await call(install, "POST", "/oauth/token", {
            type,
            body,
          });
          expect(answer.status).toBe(400);
          expect(await answer.json()).toMatchObject({
            error: "invalid_request",
          });
          expect(answer.headers.get("cache-control")).toBe("no-store");
          expect(answer.headers.get("pragma")).toBe("no-cache");
          expect(answer.headers.get("access-control-allow-origin")).toBe("*");
        }
      });

      it("from a client this site doesn't know, or one that sends a secret", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        for (const changes of [
          { client_id: "https://unseen.example.net/client.json" },
          { client_secret: "not-one-of-ours" },
          { client_assertion: "a.signed.token" },
        ]) {
          expect(await refresh(install, refreshToken, changes)).toMatchObject({
            status: 401,
            json: { error: "invalid_client" },
          });
        }
        const basic = await call(install, "POST", "/oauth/token", {
          credential: { authorization: "Basic YTpi" },
          type: "application/x-www-form-urlencoded",
          body: "grant_type=refresh_token",
        });
        expect(basic.status).toBe(401);
        // Told the scheme it used, as RFC 6749 §5.2 asks.
        expect(basic.headers.get("www-authenticate")).toMatch(/^Basic /);
        // None reached the token, which still works; and a secret sent
        // without a value is none.
        expect(
          (
            await refresh(install, refreshToken, {
              client_secret: "",
              client_assertion: "",
            })
          ).status
        ).toBe(200);
      });

      it("that proves itself another way, which is refused and said in the log, and never the proof", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        const warned = vi.spyOn(install.ctx.logger, "warn");
        const assertion = {
          client_assertion: "a.signed.token",
          client_assertion_type:
            "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        };
        expect(await refresh(install, refreshToken, assertion)).toMatchObject({
          status: 401,
          json: { error: "invalid_client" },
        });
        const lines = warned.mock.calls.filter(
          ([, facts]) =>
            (facts as { reason?: string } | undefined)?.reason ===
            "mcp-sign-in-client-assertion"
        );
        expect(lines).toHaveLength(1);
        expect(lines[0]?.[1]).toMatchObject({
          clientId: CLIENT_ID,
          app: APP_DOCUMENT.client_name,
          method: "jwt-bearer",
        });
        expect(JSON.stringify(lines)).not.toContain(assertion.client_assertion);
        // An app the site doesn't know writes no line.
        await refresh(install, refreshToken, {
          ...assertion,
          client_id: "https://unseen.example.net/client.json",
        });
        expect(
          warned.mock.calls.some(([, facts]) =>
            JSON.stringify(facts ?? null).includes("unseen.example.net")
          )
        ).toBe(false);
      });

      it("for a grant there is none of", async () => {
        const install = await bootSignIn(dialect);
        expect(
          await tokenRequest(install, {
            grant_type: "password",
            client_id: CLIENT_ID,
          })
        ).toMatchObject({
          status: 400,
          json: { error: "unsupported_grant_type" },
        });
      });
    });

    it("never writes a code or token to a log line or an error", async () => {
      const install = await bootSignIn(dialect);
      const written: unknown[] = [];
      const keep = (...line: unknown[]) => void written.push(line);
      const { logger } = install.ctx;
      for (const method of ["debug", "info", "warn", "error"] as const) {
        vi.spyOn(logger, method).mockImplementation(keep);
        vi.spyOn(console, method).mockImplementation(keep);
      }
      // The control: a line written by the plugin is one this sees.
      logger.warn("a line of the plugin's own");
      expect(JSON.stringify(written)).toContain("a line of the plugin's own");

      const code = await codeFor(install);
      const first = await exchange(install, code);
      const refreshToken = String(first.json.refresh_token);
      const answers = [
        await exchange(install, code),
        await refresh(install, refreshToken),
        await refresh(install, refreshToken, { client_id: "nobody" }),
        await refresh(install, refreshToken, { scope: "publish" }),
      ];
      for (let index = 0; index < 5; index += 1) {
        answers.push(await refresh(install, refreshToken));
      }
      expect(answers.at(-1)?.status).toBe(429);
      install.site.aiAccess = { level: "off", paused: false };
      answers.push(await refresh(install, refreshToken));

      const seen = JSON.stringify([written, answers.map(({ json }) => json)]);
      // Compared here, so a failure prints none of them.
      for (const secret of [
        code,
        refreshToken,
        String(first.json.access_token),
      ]) {
        expect(secret.length).toBeGreaterThan(20);
        expect(seen.includes(secret)).toBe(false);
      }
    });

    describe("too many attempts", () => {
      /**
       * Exchanges that fail, from `address`, each with a code of its own; two
       * calls for two clients name codes of their own too.
       */
      async function junk(
        install: SignInInstall,
        count: number,
        address: string,
        changes: Record<string, string> = {}
      ): Promise<Awaited<ReturnType<typeof exchange>>[]> {
        const answers = [];
        for (let index = 0; index < count; index += 1) {
          answers.push(
            await exchange(
              install,
              `nxapp_junk-${index}-${changes.client_id ?? ""}`,
              changes,
              address
            )
          );
        }
        return answers;
      }

      it("with one credential are refused, and stop no other", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        for (let index = 0; index < 5; index += 1) {
          expect((await refresh(install, "nxapp_same")).json.error).toBe(
            "invalid_grant"
          );
        }
        const sixth = await refresh(install, "nxapp_same");
        expect(sixth).toMatchObject({
          status: 429,
          json: { error: "too_many_requests" },
        });
        expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
        expect((await refresh(install, refreshToken)).status).toBe(200);
      });

      it("failing as one client from one address are told to wait, and nobody's valid app is stopped", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        tellAddresses(install);

        const failures = await junk(install, 31, "192.0.2.1");
        expect(
          failures.slice(0, 30).every(a => a.json.error === "invalid_grant")
        ).toBe(true);
        expect(failures[30]).toMatchObject({
          status: 429,
          json: { error: "too_many_requests" },
        });
        // The same client from elsewhere is told what is wrong.
        const [elsewhere] = await junk(install, 1, "192.0.2.2");
        expect(elsewhere?.json.error).toBe("invalid_grant");
        // And the app itself works, even from the address the junk came from,
        // as when both people use one hosted app.
        expect(
          (await refresh(install, refreshToken, {}, "192.0.2.1")).status
        ).toBe(200);
      });

      it("with a token that is over are told so, however many failures came before", async () => {
        const install = await bootSignIn(dialect);
        const { refreshToken } = await connected(install);
        const second = await anotherPerson(install);
        const { refreshToken: other } = await connected(
          install,
          READ_POSTS,
          second.credential
        );
        // Used once more, so the first token is one core replaced.
        await refresh(install, refreshToken);
        tellAddresses(install);
        const failures = await junk(install, 31, "192.0.2.1");
        expect(failures[30]?.json.error).toBe("too_many_requests");
        for (const spent of [refreshToken, refreshToken]) {
          expect(await refresh(install, spent, {}, "192.0.2.1")).toMatchObject({
            status: 400,
            json: { error: "invalid_grant" },
          });
        }
        expect((await refresh(install, other, {}, "192.0.2.1")).status).toBe(
          200
        );
      });

      it("failing as many clients from one address are told to wait too", async () => {
        const install = await bootSignIn(dialect);
        await connected(install);
        tellAddresses(install);
        const answers: string[] = [];
        for (let client = 0; client < 61; client += 1) {
          const [answer] = await junk(install, 1, "192.0.2.1", {
            client_id: `https://c${client}.example.net/client.json`,
          });
          answers.push(String(answer?.json.error));
        }
        // A client this site doesn't know is always told that.
        expect(new Set(answers)).toEqual(new Set(["invalid_client"]));
        // One it knows, with a code nobody was given, is told to wait.
        const [known] = await junk(install, 1, "192.0.2.1");
        expect(known?.json.error).toBe("too_many_requests");
      });

      it("that work count for nothing", async () => {
        const install = await bootSignIn(dialect);
        let { refreshToken } = await connected(install);
        tellAddresses(install);
        // More than the failures one client is allowed at an address.
        for (let index = 0; index < 31; index += 1) {
          const renewed = await refresh(install, refreshToken, {}, "192.0.2.1");
          expect(renewed.status).toBe(200);
          refreshToken = String(renewed.json.refresh_token);
        }
        const [failure] = await junk(install, 1, "192.0.2.1");
        expect(failure?.json.error).toBe("invalid_grant");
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
