/**
 * A site code save answers the version it made, read from the Direct API's
 * own answer, so the next save can name it: through the route, against a
 * real database, as the Settings screen or any other caller saves twice.
 *
 * @module __tests__/site-code-save-version.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginRoute } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import {
  siteCodeRoutes,
  type SiteCodeDirectApi,
  type SiteCodeRouteContext,
} from "../site-code/route";

const SITE = "https://acme.example";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A person signed in, saving through the route. */
const PERSON = {
  user: { id: "user-1" },
  caller: { authMethod: "session" },
  self: { singles: {} },
} as unknown as SiteCodeRouteContext;

/** The save route over the booted site's own Direct API. */
function saveRoute(site: TestNextly): PluginRoute {
  const api = site.nextly as unknown as SiteCodeDirectApi;
  const route = siteCodeRoutes({
    nextly: async () => ({
      findSingle: args => api.findSingle(args),
      updateSingle: args => api.updateSingle(args),
    }),
    options: undefined,
    permission: "manage-page-builder-site",
  }).find(candidate => candidate.method === "POST");
  if (route === undefined) throw new Error("no save route");
  return route;
}

/** Save `head` naming `version`, and the version the save answered. */
async function save(
  route: PluginRoute,
  head: string,
  version?: string
): Promise<string | null> {
  const answer = await route.handler(
    new Request(`${SITE}/admin/api/plugins/page-builder/site/code`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE },
      body: JSON.stringify({
        head,
        body: "",
        ...(version === undefined ? {} : { version }),
      }),
    }),
    PERSON as never
  );
  const { item } = (await answer.json()) as {
    item: { version: string | null };
  };
  return item.version;
}

describe.each(getConfiguredTestDialects())(
  "a site code save (%s)",
  (dialect: TestDialect) => {
    it("answers the version it made, which the next save names", async () => {
      current = await createTestNextly({ dialect, plugins: [pageBuilder()] });
      const route = saveRoute(current);

      const first = await save(route, "<script>first()</script>");
      expect(first).toEqual(expect.any(String));

      // Named by the next save, the answer's version is the stored one:
      // the save is taken, and answers a newer version of its own.
      const second = await save(
        route,
        "<script>second()</script>",
        first ?? ""
      );
      expect(second).toEqual(expect.any(String));
      expect(second).not.toBe(first);

      // The version the first save answered is stale now: a save naming it
      // is refused, as a save made from an old read must be.
      await expect(
        save(route, "<script>third()</script>", first ?? "")
      ).rejects.toMatchObject({ code: "STALE_VERSION" });
    }, 120_000);
  }
);
