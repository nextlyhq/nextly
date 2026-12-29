/**
 * What the consent page is told, on every configured dialect: what the person
 * asking may allow, whether the app's details changed since they last
 * connected it, and how someone else begins again; and that the person's
 * answer is held to exactly that.
 */
import { readableContent } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clientKeyOf } from "../../oauth/registry";
import { apps } from "../../schema/tables";

import {
  allow,
  anotherPerson,
  appAnswer,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  connected,
  decide,
  endInstall,
  ISSUER,
  look,
  READ_POSTS,
  type Answer,
  type Credential,
  type SignInInstall,
} from "./sign-in-install";

vi.mock(import("@nextlyhq/plugin-sdk"), async original => {
  const sdk = await original();
  return { ...sdk, readableContent: vi.fn(sdk.readableContent) };
});

/** What the page is shown for a request begun by `credential`, asking `scope`. */
async function shownTo(
  install: SignInInstall,
  credential: Credential,
  scope = "read drafts"
): Promise<Answer> {
  const handle = await begin(install, { scope }, credential);
  const shown = await look(install, handle, credential);
  expect(shown.status, JSON.stringify(shown.json)).toBe(200);
  return shown;
}

describe.each(getConfiguredTestDialects())(
  "what the consent page is told (%s)",
  dialect => {
    afterEach(async () => {
      vi.mocked(readableContent).mockClear();
      await endInstall();
    });

    it("names every collection and Single the person can read, as the site calls it", async () => {
      const install = await bootSignIn(dialect);
      const { json } = await shownTo(install, install.owner);
      expect(json).toMatchObject({
        levels: ["read", "draft"],
        aboveAsked: [],
        draftsWithheld: null,
        mostContent: 500,
      });
      expect(json.content).toEqual(
        expect.arrayContaining([
          { slug: "posts", kind: "collection", label: "All posts" },
          { slug: "pages", kind: "collection", label: "All pages" },
          { slug: "homepage", kind: "single", label: "Home page" },
        ])
      );
      expect(json.content).toHaveLength(3);

      const { credential } = await anotherPerson(install);
      expect((await shownTo(install, credential)).json.content).toEqual([
        { slug: "posts", kind: "collection", label: "All posts" },
      ]);
    });

    it.each([
      ["create-posts", ["read-posts", "create-posts"], null],
      ["update-posts", ["read-posts", "update-posts"], null],
      ["update-homepage", ["read-homepage", "update-homepage"], null],
      ["nothing", ["read-posts", "read-homepage"], "role"],
      // What they can't read isn't on offer, whatever they may write there.
      ["update-pages alone", ["read-posts", "update-pages"], "role"],
    ])(
      "offers drafts to a person by their own role: %s",
      async (_what, holding, draftsWithheld) => {
        const install = await bootSignIn(dialect);
        const { credential } = await anotherPerson(install, "x", holding);
        const levels = draftsWithheld === null ? ["read", "draft"] : ["read"];
        expect((await shownTo(install, credential)).json).toMatchObject({
          asked: { level: "draft" },
          levels,
          draftsWithheld,
        });
        // The answer is held to it, and the request can still be answered.
        const handle = await begin(install, {}, credential);
        const [content] = (await look(install, handle, credential)).json
          .content as { slug: string }[];
        const collections = [content?.slug];
        const drafts = await allow(
          install,
          handle,
          { level: "draft", collections },
          credential
        );
        if (draftsWithheld === null) {
          expect(appAnswer(drafts).code).toBeTruthy();
          return;
        }
        expect(codeOf(drafts)).toBe("MCP_SIGN_IN_LEVEL_NOT_OFFERED");
        const read = { level: "read", collections };
        expect(
          appAnswer(await allow(install, handle, read, credential)).code
        ).toBeTruthy();
      }
    );

    it("says that the site keeps drafts back, whatever the person's role", async () => {
      const install = await bootSignIn(dialect);
      install.site.aiAccess = { level: "read-only", paused: false };
      expect((await shownTo(install, install.owner)).json).toMatchObject({
        levels: ["read"],
        draftsWithheld: "site",
      });
    });

    it("says which levels go beyond what the app asked for", async () => {
      const install = await bootSignIn(dialect);
      expect(
        (await shownTo(install, install.owner, "read")).json
      ).toMatchObject({
        asked: { level: "read" },
        levels: ["read", "draft"],
        aboveAsked: ["draft"],
      });
    });

    it("holds the answer to what the person can read, by name", async () => {
      const install = await bootSignIn(dialect);
      const { credential } = await anotherPerson(install);
      const handle = await begin(install, {}, credential);
      for (const collections of [["posts", "pages"], ["no-such-thing"]]) {
        const answer = await allow(
          install,
          handle,
          { level: "read", collections },
          credential
        );
        expect(answer.status).toBe(409);
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_CONTENT_NOT_OFFERED");
      }
      expect(install.recorder.connections.size).toBe(0);
      expect(
        appAnswer(await allow(install, handle, READ_POSTS, credential)).code
      ).toBeTruthy();
    });

    it("offers a person who can read nothing nothing, and takes no answer but no", async () => {
      const install = await bootSignIn(dialect);
      const { credential } = await anotherPerson(install, "x", [
        "read-settings",
      ]);
      const handle = await begin(install, {}, credential);
      expect((await look(install, handle, credential)).json).toMatchObject({
        content: [],
        levels: ["read"],
      });
      expect(codeOf(await allow(install, handle, READ_POSTS, credential))).toBe(
        "MCP_SIGN_IN_CONTENT_NOT_OFFERED"
      );
      const denied = await decide(
        install,
        { request: handle, decision: "deny" },
        credential
      );
      expect(appAnswer(denied).error).toBe("access_denied");
    });

    it("shows no part as the whole: while the site can't list everything, it says to try again", async () => {
      const install = await bootSignIn(dialect);
      const handle = await begin(install);
      const { details } = (await look(install, handle)).json;
      const part = {
        entities: [{ slug: "posts", kind: "collection" as const }],
        complete: false,
      };
      vi.mocked(readableContent).mockResolvedValueOnce(part);
      expect(await look(install, handle)).toMatchObject({
        status: 503,
        json: { error: { code: "MCP_SIGN_IN_TRY_AGAIN" } },
      });
      vi.mocked(readableContent).mockResolvedValueOnce(part);
      const answer = {
        request: handle,
        decision: "allow",
        ceiling: READ_POSTS,
        details,
      };
      expect((await decide(install, answer)).status).toBe(503);
      expect(appAnswer(await decide(install, answer)).code).toBeTruthy();
    });

    it("says that the app's details changed since this person last connected it", async () => {
      const install = await bootSignIn(dialect);
      const { credential } = await anotherPerson(install);
      const changed = async (who: Credential) =>
        (await shownTo(install, who)).json.detailsChanged;
      expect(await changed(install.owner)).toBe(false);
      await connected(install);
      expect(await changed(install.owner)).toBe(false);
      const table = install.ctx.db.table(apps);
      await install.ctx.db
        .update(apps, { metadataHash: "f".repeat(64) })
        .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
      expect(await changed(install.owner)).toBe(true);
      // Someone who never connected it was shown no other details.
      expect(await changed(credential)).toBe(false);
      // Connected again, these are the ones they agreed to.
      await connected(install);
      expect(await changed(install.owner)).toBe(false);
    });

    it("gives the address by which someone else begins the same request as their own", async () => {
      const install = await bootSignIn(dialect);
      const { credential } = await anotherPerson(install);
      const first = await begin(install);
      const { startAgain } = (await look(install, first)).json;
      const at = new URL(String(startAgain), ISSUER);
      expect(at.origin).toBe(ISSUER);
      const begun = await call(install, "GET", "/oauth/authorize", {
        credential,
        search: at.search.slice(1),
      });
      expect(at.pathname).toBe("/admin/api/mcp/oauth/authorize");
      expect(begun.status).toBe(302);
      const handle =
        new URL(begun.headers.get("location") ?? "", ISSUER).searchParams.get(
          "request"
        ) ?? "";
      const shown = await look(install, handle, credential);
      expect(shown.json).toMatchObject({ asked: { level: "draft" } });
      const answer = await allow(install, handle, READ_POSTS, credential);
      expect(appAnswer(answer)).toMatchObject({ state: "state-1" });
      expect(install.recorder.connections.size).toBe(1);
    });
  }
);
