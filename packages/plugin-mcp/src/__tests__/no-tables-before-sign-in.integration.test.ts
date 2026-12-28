/**
 * A site that serves the endpoint to API keys has none of the tables AI apps
 * signing in will need, and needs none: its database is asked for nothing on
 * the plugin's behalf, and a key's call is answered. On every configured
 * dialect.
 *
 * What separates it from a plugin that declares its tables early: the tables
 * are there, so a production start would wait for their migrations.
 */
import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { MCP_TABLES, SCHEMA_PREFIX } from "../schema/tables";

import {
  bearer,
  bootReview,
  keyGranting,
  listTools,
  type ListedTool,
} from "./helpers";

describe.each(getConfiguredTestDialects())(
  "the endpoint for API keys (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    it("answers a key on a site without any table of the plugin's", async () => {
      const { handle, handlers } = await bootReview(dialect);
      current = handle;
      for (const { name } of MCP_TABLES) {
        const table = `${SCHEMA_PREFIX}__${name}`;
        expect(await handle.adapter.tableExists(table), table).toBe(false);
      }
      const { key } = await keyGranting(handle, "reader", ["read-posts"]);
      const listed: ListedTool[] = await listTools(handlers, bearer(key));
      expect(listed.map(tool => tool.name)).toContain("get_initial_context");
    });
  }
);
