/**
 * The development warning for an outbound call from an in-transaction
 * handler, on every dialect, when the call is made after the commit.
 *
 * A handler that writes another collection on its transaction
 * (`createEntryInTransaction`) runs that write inside the transaction, and an
 * after hook of that write can hold work until the transaction commits
 * (`afterCommit`), as a hook sending an email does. That work runs once, after
 * the commit, so a request it sends is not the handler's to be warned about,
 * though the handler's write is what registered it. The control: a handler
 * that sends the same request itself, inside the transaction, is still warned
 * about, naming its plugin.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../config";
import { stopWatchingOutboundCalls } from "../../hooks/in-transaction-outbound";
import { getNextlyLogger } from "../../observability/logger";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

import { describeEachDialect } from "./helpers/dialect-matrix";

const PLUGIN = "@test/outbound-after-commit";

let current: TestNextly | undefined;
let server: http.Server;
let url: string;
/** Requests the local server has answered. */
let served = 0;

beforeAll(async () => {
  server = http.createServer((_request, response) => {
    served += 1;
    response.end("ok");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
});

afterAll(async () => {
  // `fetch` keeps its connection alive, which would hold `close` open.
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

afterEach(async () => {
  stopWatchingOutboundCalls();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/** The collection the handler runs for. */
const orders = defineCollection({
  slug: "obac_orders",
  fields: [text({ name: "title" })],
});

/** The collection the handler writes, whose after hook calls out. */
const receipts = defineCollection({
  slug: "obac_receipts",
  fields: [text({ name: "title" })],
});

/** Boot the plugin on `dialect` and hand back its context. */
async function boot(dialect: TestDialect): Promise<PluginContext> {
  let captured: PluginContext | undefined;
  current = await createTestNextly({
    dialect,
    collections: [orders, receipts],
    plugins: [
      definePlugin({
        name: PLUGIN,
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          captured = ctx;
        },
      }),
    ],
  });
  if (!captured) throw new Error("the plugin's init did not run");
  return captured;
}

function nextly(): TestNextly["nextly"] {
  if (!current) throw new Error("not booted");
  return current.nextly;
}

/** A request to the local server, read to the end. */
async function callOut(): Promise<void> {
  await (await fetch(url)).text();
}

/** The outbound-call warnings written through the core logger. */
function outboundWarnings(warn: { mock: { calls: unknown[][] } }): unknown[] {
  return warn.mock.calls
    .map(([payload]) => payload)
    .filter(
      payload =>
        (payload as { kind?: unknown } | undefined)?.kind ===
        "in-transaction-outbound-call"
    );
}

describeEachDialect(
  "the outbound-call warning and after-commit work",
  dialect => {
    it("does not warn for a call a nested write's after hook holds until the transaction commits", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const ctx = await boot(dialect);
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      // The nested write's after hook runs inside the transaction, and holds
      // its request for after the commit, as a hook sending an email does.
      ctx.hooks.on("afterCreate", receipts.slug, async hook => {
        if (!hook.afterCommit) throw new Error("the hook has no afterCommit");
        await hook.afterCommit(() => callOut());
      });
      ctx.hooks.onInTransaction(orders.slug, async write => {
        if (write.operation !== "create") return;
        await ctx.services.collections.createEntryInTransaction(
          write.transaction,
          receipts.slug,
          { title: "receipt" },
          // The plugin's own write, as itself: a call naming nobody is a
          // visitor's, who may not write here.
          { as: "system" }
        );
      });
      const before = served;

      await nextly().create({
        collection: orders.slug,
        data: { title: "order" },
      });

      // The after hook did call out, so its call was there to be seen.
      await vi.waitFor(() => expect(served).toBe(before + 1));
      expect(outboundWarnings(warn)).toEqual([]);
    });

    it("still warns, naming the plugin, for a handler that calls out inside the transaction", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const ctx = await boot(dialect);
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      ctx.hooks.onInTransaction(orders.slug, async ({ operation }) => {
        if (operation !== "create") return;
        await callOut();
      });

      await nextly().create({
        collection: orders.slug,
        data: { title: "order" },
      });

      const warnings = outboundWarnings(warn);
      expect(warnings).toHaveLength(1);
      expect(JSON.stringify(warnings[0])).toContain(PLUGIN);
    });
  }
);
