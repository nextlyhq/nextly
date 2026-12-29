/**
 * A site that has every part sign-in needs in the package and doesn't list the
 * plugin (`auth.aiAppPassPlugins`), on every configured dialect: it starts, no
 * table of sign-in's is made, none of its addresses is served, core's list of
 * what is connected names no AI apps, and the one page that is there is told so.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildMcpPlugin } from "../../plugin";
import { ownerOf } from "../helpers";

import { EVERY_PART } from "./every-part";
import { call, HOST, ISSUER, sessionOf } from "./sign-in-install";

describe.each(getConfiguredTestDialects())(
  "a site that doesn't list the plugin (%s)",
  dialect => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      vi.unstubAllEnvs();
    });

    it("starts without sign-in, and tells the consent page so", async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ISSUER);
      current = await createTestNextly({
        dialect,
        plugins: [
          buildMcpPlugin({ enabled: true, allowedHosts: [HOST] }, EVERY_PART),
        ],
      });
      expect(await current.adapter.tableExists("mcp__apps")).toBe(false);

      const install = { handlers: createDynamicHandlers() };
      const credential = await sessionOf(
        await ownerOf(current),
        "owner@example.com"
      );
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
      const parts = ["ai-access", "connected"];
      const list = await install.handlers.GET(
        new Request(`${ISSUER}/admin/api/${parts.join("/")}`, {
          headers: { host: HOST, ...credential },
        }),
        { params: Promise.resolve({ params: parts }) }
      );
      expect(list.status).toBe(200);
      const { sources } = (await list.json()) as {
        sources: { source: string }[];
      };
      expect(sources.length).toBeGreaterThan(0);
      expect(
        sources.filter(({ source }) =>
          source.startsWith("@nextlyhq/plugin-mcp")
        )
      ).toEqual([]);
    });
  }
);
