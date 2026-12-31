/**
 * What a proxy handler does in the database is held to the site's transaction
 * bounds (`db.transactionBounds`), as a route's request is, and so is what it
 * leaves running after its answer: a serverless host may suspend the server
 * there, and only the database can then end the transaction and free its rows.
 * A plugin that names bounds of its own keeps them.
 *
 * Read from the transaction itself, on PostgreSQL, which keeps both bounds.
 * Self-skips without TEST_POSTGRES_URL.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import { withTransactionBounds } from "../../../database/transaction-bounds";
import { createNextlyProxy } from "../../../runtime/proxy";
import { definePlugin } from "../../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../test-nextly";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** What the handler does with the next request. */
let work: () => Promise<void> = () => Promise.resolve();

const handlerPlugin = definePlugin({
  name: "@test/proxy-bounds",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    proxy: [
      {
        name: "works",
        async handle() {
          await work();
          return { headers: { "x-worked": "1" } };
        },
      },
    ],
  },
});

/** The bounds a transaction opened now has, as PostgreSQL says them. */
async function boundsNow(): Promise<unknown> {
  if (!current) throw new Error("no site");
  return current.adapter.transaction(async tx => {
    const [row] = await tx.execute<Record<string, unknown>>(
      `SELECT current_setting('idle_in_transaction_session_timeout') AS idle, current_setting('lock_timeout') AS wait`
    );
    return { idle: row?.idle, wait: row?.wait };
  });
}

/** One request through the site's Proxy, on the Nextly the test started. */
async function request(): Promise<void> {
  const proxy = createNextlyProxy({} as SanitizedNextlyConfig, {
    start: async () => undefined,
    next: () => () => new Response(null),
  });
  const answer = await proxy(new Request("https://example.com/page"));
  expect(answer?.headers.get("x-worked")).toBe("1");
}

describe.runIf(getConfiguredTestDialects().includes("postgresql"))(
  "a proxy handler's transactions (postgresql)",
  () => {
    it("have the default bounds, and outside a request none", async () => {
      current = await createTestNextly({
        dialect: "postgresql",
        plugins: [handlerPlugin],
      });
      let seen: unknown;
      work = async () => {
        seen = await boundsNow();
      };

      await request();

      expect(seen).toEqual({ idle: "30s", wait: "40s" });
      // The control: the bounds come with the request, not with the server.
      expect(await boundsNow()).toEqual({ idle: "0", wait: "0" });
    }, 60_000);

    it("have the site's own, in what it leaves running after its answer too", async () => {
      current = await createTestNextly({
        dialect: "postgresql",
        plugins: [handlerPlugin],
        db: { transactionBounds: { idleMs: 2_000, lockWaitMs: 4_000 } },
      });
      let answered: () => void = () => {};
      const afterAnswer = new Promise<void>(resolve => (answered = resolve));
      let left: Promise<unknown> = Promise.resolve();
      work = async () => {
        left = afterAnswer.then(boundsNow);
      };

      await request();
      answered();

      expect(await left).toEqual({ idle: "2s", wait: "4s" });
    }, 60_000);

    it("keep the bounds a plugin names for itself", async () => {
      current = await createTestNextly({
        dialect: "postgresql",
        plugins: [handlerPlugin],
      });
      let seen: unknown;
      work = () =>
        withTransactionBounds({ idleMs: 0 }, async () => {
          seen = await boundsNow();
        });

      await request();

      expect(seen).toEqual({ idle: "0", wait: "40s" });
    }, 60_000);
  }
);
