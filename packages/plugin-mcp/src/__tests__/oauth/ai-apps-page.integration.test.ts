/**
 * What Settings › AI › AI apps is told, and what may be done from it, on every
 * configured dialect: for an owner and for an editor, who learns of their own
 * connections alone and may add no app; the site's level as it is now; and a
 * site without sign-in, which is told the address a key works at and reads no
 * table it doesn't have.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_APPS_ROUTE } from "../../admin/contract";
import { buildMcpPlugin } from "../../plugin";
import { MCP_TABLES, SCHEMA_PREFIX } from "../../schema/tables";
import { bearer, keyGranting, ownerOf } from "../helpers";

import { EVERY_PART } from "./every-part";
import {
  anotherPerson,
  bootSignIn,
  call,
  connected,
  endInstall,
  HOST,
  ISSUER,
  READ_POSTS,
  RESOURCE,
  sessionOf,
  type Credential,
  type SignInInstall,
} from "./sign-in-install";

/** The page's route, in the plugin's namespace. */
const PATH = ["plugins", "@nextlyhq", "plugin-mcp", AI_APPS_ROUTE.slice(1)];

/** What the page's route answers `credential`. */
async function told(
  { handlers }: Pick<SignInInstall, "handlers">,
  credential?: Credential
): Promise<{ status: number; json: Record<string, unknown> }> {
  const answer = await handlers.GET(
    new Request(`${ISSUER}/admin/api/${PATH.join("/")}`, {
      headers: { host: HOST, ...credential },
    }),
    { params: Promise.resolve({ params: PATH }) }
  );
  return {
    status: answer.status,
    json: (await answer.json()) as Record<string, unknown>,
  };
}

/** The Direct API's people, as called here. */
interface PeopleApi {
  users: {
    create(a: { data: Record<string, unknown> }): Promise<{
      item: { id: string };
    }>;
  };
}

/** Somebody with an account and no role on the site. */
async function customerOf(handle: TestNextly): Promise<Credential> {
  const { item } = await (
    handle.nextly as unknown as PeopleApi
  ).users.create({
    data: {
      email: "customer@example.com",
      password: "Password123!",
      name: "customer",
      isActive: true,
    },
  });
  return sessionOf(item.id, "customer@example.com");
}

afterEach(endInstall);

describe.each(getConfiguredTestDialects())(
  "the AI apps page of a site with sign-in (%s)",
  (dialect: TestDialect) => {
    it("tells an owner of everybody's connections, and an editor of their own", async () => {
      const install = await bootSignIn(dialect);
      expect(await told(install, install.owner)).toEqual({
        status: 200,
        json: {
          signIn: "on",
          manages: true,
          address: RESOURCE,
          may: "draft",
          mayConnect: true,
          connected: 0,
        },
      });

      const editor = await anotherPerson(install);
      await connected(install, READ_POSTS);
      await connected(install, READ_POSTS);
      await connected(install, READ_POSTS, editor.credential);
      expect((await told(install, install.owner)).json.connected).toBe(3);
      expect((await told(install, editor.credential)).json).toEqual({
        signIn: "on",
        manages: false,
        address: RESOURCE,
        may: "draft",
        mayConnect: true,
        connected: 1,
      });
    });

    it("counts no connection that is ended", async () => {
      const install = await bootSignIn(dialect);
      await connected(install, READ_POSTS);
      const [connectionId = ""] = install.recorder.connections.keys();
      await install.recorder.ended(install.ctx, connectionId, "revoked");
      expect((await told(install, install.owner)).json.connected).toBe(0);
    });

    it.each([
      [{ level: "read-only", paused: false }, "read"],
      [{ level: "drafts", paused: false }, "draft"],
      [{ level: "full", paused: false }, "draft"],
      [{ level: "off", paused: false }, "nothing"],
      [{ level: "off", paused: true }, "paused"],
    ])("says what AI apps may do as the site is now: %j", async (now, may) => {
      const install = await bootSignIn(dialect);
      install.site.aiAccess = now;
      expect((await told(install, install.owner)).json.may).toBe(may);
    });

    it("says what can't be read, rather than guess it or fail", async () => {
      const unreachable = async () => {
        throw new Error("unreachable");
      };
      const install = await bootSignIn(dialect, {
        aiAccess: unreachable,
        mayConnect: unreachable,
      });
      expect(await told(install, install.owner)).toMatchObject({
        status: 200,
        json: { may: "unread", mayConnect: null },
      });
    });

    it("tells a person whose role can't connect an app so", async () => {
      const install = await bootSignIn(dialect);
      const { id, credential } = await anotherPerson(install);
      install.site.mayNotConnect.add(id);
      expect((await told(install, credential)).json.mayConnect).toBe(false);
    });

    it("gives no address on a site that has none configured", async () => {
      const install = await bootSignIn(dialect, {}, null);
      expect((await told(install, install.owner)).json).toMatchObject({
        signIn: "on",
        address: null,
      });
    });

    it("gives an app added from it to an owner, and refuses an editor", async () => {
      const install = await bootSignIn(dialect);
      const { credential } = await anotherPerson(install);
      const add = (as: Credential) =>
        call(install, "POST", "/apps", {
          credential: as,
          type: "application/json",
          body: JSON.stringify({
            name: "Desk",
            redirectUris: ["http://localhost:8787/callback"],
          }),
        });
      expect((await add(credential)).status).toBe(403);
      const added = await add(install.owner);
      expect(added.status).toBe(201);
      expect(await added.json()).toMatchObject({
        item: {
          name: "Desk",
          clientId: expect.stringMatching(/^nextly-app-[A-Za-z0-9]{22}$/),
        },
      });
    });

    it("is refused to a person with no role, to an API key and to nobody", async () => {
      const install = await bootSignIn(dialect);
      const refused = await told(install, await customerOf(install.handle));
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.json)).not.toContain(RESOURCE);
      const { key } = await keyGranting(install.handle, "reader", [
        "read-posts",
      ]);
      expect((await told(install, bearer(key))).status).toBe(403);
      expect((await told(install)).status).toBe(401);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "the AI apps page of a site without sign-in (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      vi.unstubAllEnvs();
    });

    /** A site that doesn't list the plugin, at `address`. */
    async function boot(
      address: string,
      allowedHosts: string[] = [HOST]
    ): Promise<{
      handle: TestNextly;
      handlers: SignInInstall["handlers"];
      owner: Credential;
    }> {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", address);
      const handle = await createTestNextly({
        dialect,
        plugins: [
          buildMcpPlugin(
            { enabled: true, allowedHosts },
            {
              ...EVERY_PART,
              aiAccess: async () => ({ level: "read-only", paused: false }),
            }
          ),
        ],
      });
      current = handle;
      return {
        handle,
        handlers: createDynamicHandlers(),
        owner: await sessionOf(await ownerOf(handle), "owner@example.com"),
      };
    }

    it("says so, with the address a key works at, and without a table of the plugin's", async () => {
      const site = await boot(ISSUER);
      for (const { name } of MCP_TABLES) {
        const table = `${SCHEMA_PREFIX}__${name}`;
        expect(await site.handle.adapter.tableExists(table), table).toBe(false);
      }
      expect(await told(site, site.owner)).toEqual({
        status: 200,
        json: { signIn: "off", manages: true, address: RESOURCE, may: "read" },
      });
      expect(
        (await told(site, await customerOf(site.handle))).status
      ).toBe(403);
    });

    it.each([
      // The endpoint answers on another host than the site's own.
      [ISSUER, ["api.example.com"]],
      // A key would cross the network in clear.
      [`http://${HOST}`, [HOST]],
    ])("gives no address at %s, answered on %j", async (address, hosts) => {
      const site = await boot(address, hosts);
      expect((await told(site, site.owner)).json).toMatchObject({
        signIn: "off",
        address: null,
      });
    });
  }
);
