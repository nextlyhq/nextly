/**
 * A site that has every part sign-in needs in the package and doesn't list the
 * plugin (`auth.aiAppPassPlugins`), on every configured dialect: it starts, no
 * table of sign-in's is made, none of its addresses is served, core's list of
 * what is connected names no AI apps, and the one page that is there is told so.
 *
 * The same holds for a site that was listed and has an app connected: what it
 * keeps stays, unused, and is there again when the plugin is listed again.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createAdapter } from "nextly/database";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildMcpPlugin } from "../../plugin";
import { MCP_TABLES, SCHEMA_PREFIX } from "../../schema/tables";
import { bearer, ownerOf } from "../helpers";
import { scratchDatabase } from "../scratch-database";

import { EVERY_PART } from "./every-part";
import {
  bootSignIn,
  call,
  CLIENT_ID,
  connected,
  CONTENT,
  endInstall,
  HOST,
  ISSUER,
  refresh,
  sessionOf,
  standing,
  type Credential,
  type KeptSite,
  type SignInInstall,
} from "./sign-in-install";

type Served = Pick<SignInInstall, "handlers">;

/** The plugin as a site that serves sign-in configures it. */
const plugin = () =>
  buildMcpPlugin({ enabled: true, allowedHosts: [HOST] }, EVERY_PART);

/** The plugin's sources on core's list of what is connected. */
async function sourcesOf(
  { handlers }: Served,
  credential: Credential
): Promise<string[]> {
  const parts = ["ai-access", "connected"];
  const list = await handlers.GET(
    new Request(`${ISSUER}/admin/api/${parts.join("/")}`, {
      headers: { host: HOST, ...credential },
    }),
    { params: Promise.resolve({ params: parts }) }
  );
  expect(list.status).toBe(200);
  const { sources } = (await list.json()) as { sources: { source: string }[] };
  // Core's own are there, so the list was read.
  expect(sources.length).toBeGreaterThan(0);
  return sources
    .map(({ source }) => source)
    .filter(source => source.startsWith("@nextlyhq/plugin-mcp"));
}

/** None of sign-in is served, and the consent page is told so. */
async function servesNoSignIn(
  install: Served,
  credential: Credential
): Promise<void> {
  const asked = await call(install, "GET", "/oauth/request", {
    credential,
    search: "request=any",
  });
  expect(asked.status).toBe(403);
  expect(await asked.json()).toMatchObject({
    error: {
      code: "MCP_SIGN_IN_OFF",
      message: "No AI app can connect to this site yet.",
    },
  });
  for (const [method, path] of [
    ["GET", "/oauth/metadata/server"],
    ["GET", "/oauth/authorize"],
    ["POST", "/oauth/token"],
  ] as const) {
    const answer = await call(install, method, path);
    // An address the site knows nothing of, as on a site without the plugin.
    expect(await answer.text(), path).toContain("Invalid REST route");
  }
  // Left out of the list, rather than on it as one that can't be read.
  expect(await sourcesOf(install, credential)).toEqual([]);
}

describe.each(getConfiguredTestDialects())(
  "a site that doesn't list the plugin (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    const after: (() => Promise<void> | void)[] = [];

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await endInstall();
      vi.unstubAllEnvs();
      for (const undo of after.splice(0).reverse()) await undo();
    });

    it("starts without sign-in, and tells the consent page so", async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ISSUER);
      current = await createTestNextly({ dialect, plugins: [plugin()] });
      for (const { name } of MCP_TABLES) {
        const table = `${SCHEMA_PREFIX}__${name}`;
        expect(await current.adapter.tableExists(table), table).toBe(false);
      }
      await servesNoSignIn(
        { handlers: createDynamicHandlers() },
        await sessionOf(await ownerOf(current), "owner@example.com")
      );
    });

    it("keeps the connections of a site that listed it, refuses their apps, and has them again once it is listed again", async () => {
      const basePath = mkdtempSync(join(tmpdir(), "mcp-line-"));
      after.push(() => rmSync(basePath, { recursive: true, force: true }));
      const database = await scratchDatabase(dialect, basePath);
      after.push(database.drop);
      /** The site's database, for one more start: a start closes its adapter. */
      const site = async (): Promise<KeptSite> => {
        // A start on an adapter it is given reads the dialect from the
        // environment, which is kept from the first time it is read: a start
        // on a database of its own puts that back.
        await (await createTestNextly()).destroy();
        vi.stubEnv("DB_DIALECT", dialect);
        vi.stubEnv("DATABASE_URL", database.url);
        const adapter = await createAdapter({
          type: dialect,
          url: database.url,
        });
        return { adapter: adapter as KeptSite["adapter"], basePath };
      };
      const connections = (adapter: KeptSite["adapter"]) =>
        // In plain SQL: a start without the line doesn't know the table.
        adapter.executeQuery<Record<string, unknown>>(
          `SELECT * FROM ${SCHEMA_PREFIX}__connections`
        );

      const listed = await bootSignIn(dialect, {}, ISSUER, {
        kept: await site(),
      });
      const { ownerId, owner } = listed;
      const app = await connected(listed);
      expect(await standing(listed, app.accessToken)).toBe("stands");
      expect(await sourcesOf(listed, owner)).toHaveLength(1);
      const before = await connections(listed.handle.adapter);
      expect(before).toHaveLength(1);
      await endInstall();

      // The line is taken out: the site starts, and drops and changes nothing.
      const kept = await site();
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ISSUER);
      current = await createTestNextly({
        dialect,
        ...kept,
        ...CONTENT,
        plugins: [plugin()],
      });
      const unlisted = { handlers: createDynamicHandlers() };
      await servesNoSignIn(unlisted, owner);
      const called = await call(unlisted, "POST", "", {
        credential: bearer(app.accessToken),
        type: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(called.status).toBe(401);
      // As a site that never signed an app in: it says of nowhere to sign in.
      expect(called.headers.get("www-authenticate")).toBeNull();
      const renewed = await call(unlisted, "POST", "/oauth/token", {
        type: "application/x-www-form-urlencoded",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: app.refreshToken,
          client_id: CLIENT_ID,
        }).toString(),
      });
      expect(await renewed.text()).toContain("Invalid REST route");
      expect(await connections(current.adapter)).toEqual(before);
      await current.destroy();
      current = undefined;

      // The line is back: what the app was refused was never spent.
      const again = await bootSignIn(dialect, {}, ISSUER, {
        kept: await site(),
        ownerId,
      });
      expect(await standing(again, app.accessToken)).toBe("stands");
      expect(await sourcesOf(again, again.owner)).toHaveLength(1);
      expect((await refresh(again, app.refreshToken)).status).toBe(200);
    }, 120_000);
  }
);
