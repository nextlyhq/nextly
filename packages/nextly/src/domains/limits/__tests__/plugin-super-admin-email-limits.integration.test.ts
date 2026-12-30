/**
 * How often a plugin may email the site's owners, on the database limit
 * store, on each dialect: two instances sharing one database share one
 * budget, and an instance that starts again (a restart, a crash loop) finds
 * every count the last one made, so an email sent at each start goes once.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { rateLimitClient } from "../../../plugins/routes/route-options";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  createDatabaseLimitStore,
  type DatabaseLimitStore,
} from "../database-limit-store";
import {
  createPluginSuperAdminEmailLimits,
  type PluginSuperAdminEmailLimits,
} from "../plugin-super-admin-email-limits";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

describeEachDialect("owner-email limits on the database store", dialect => {
  let current: TestNextly;
  /** A second instance's connection to the same database. */
  let other: TestAdapter;
  const opened: DatabaseLimitStore[] = [];
  /** A generation of the install's secret no other run of this file shares. */
  const generation = `owner-email-${Date.now().toString(36)}`;

  beforeAll(async () => {
    current = await createTestNextly({ dialect });
    if (dialect === "sqlite") {
      // Two processes on one SQLite file are serialized by its lock; in one
      // process the instance's single connection stands in for both, as the
      // database store's own suite does.
      other = current.adapter;
    } else {
      const url = process.env.DATABASE_URL;
      if (url === undefined) {
        throw new Error("no database for a second instance");
      }
      other = await createAdapter({ type: dialect, url });
    }
  });

  afterAll(async () => {
    await Promise.all(opened.map(store => store.close()));
    if (other !== current.adapter) await other.disconnect();
    await current.destroy();
  });

  /** One instance's limits: its own store object on `adapter`. */
  function instance(adapter: TestAdapter): PluginSuperAdminEmailLimits {
    const store = createDatabaseLimitStore({
      adapter,
      generation,
      sweepIntervalMs: false,
    });
    opened.push(store);
    return createPluginSuperAdminEmailLimits({
      store,
      secret: "install secret",
      singleInstance: false,
      transactions: { transactionOpenInFlow: () => false },
      clientAddress: () => null,
      clientOf: rateLimitClient,
    });
  }

  it("shares one budget between two instances on one database", async () => {
    const a = instance(current.adapter);
    const b = instance(other);
    const plugin = `@acme/shared-${dialect}`;
    // perDay 2: one email from each instance, and the third from either is
    // refused.
    expect((await a.reserve(plugin, "changed", 2)).status).toBe("admitted");
    expect((await b.reserve(plugin, "changed", 2)).status).toBe("admitted");
    expect((await a.reserve(plugin, "changed", 2)).status).toBe("refused");
    expect((await b.reserve(plugin, "changed", 2)).status).toBe("refused");
  });

  it("keeps every count when an instance starts again", async () => {
    const plugin = `@acme/restarting-${dialect}`;
    // A plugin that emails at each start, with no dedupe key: the first
    // start sends, and every start after finds that count.
    expect(
      (await instance(current.adapter).reserve(plugin, "booted", 1)).status
    ).toBe("admitted");
    for (let start = 0; start < 3; start += 1) {
      expect(
        (await instance(current.adapter).reserve(plugin, "booted", 1)).status
      ).toBe("refused");
    }
  });

  it("claims a dedupe key once across instances", async () => {
    const plugin = `@acme/dedupe-${dialect}`;
    const results = await Promise.all([
      instance(current.adapter).reserve(plugin, "changed", 3, "generation-1"),
      instance(other).reserve(plugin, "changed", 3, "generation-1"),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([
      "admitted",
      "refused",
    ]);
  });

  it("tells every instance a key being sent from one that was sent", async () => {
    const plugin = `@acme/sent-${dialect}`;
    const refusal = async () => {
      const again = await instance(other).reserve(
        plugin,
        "changed",
        3,
        "generation-1"
      );
      return again.status === "refused" ? again.refusedBy : again.status;
    };
    await instance(current.adapter).reserve(
      plugin,
      "changed",
      3,
      "generation-1"
    );
    // The process that held it may have ended: nothing was sent yet.
    expect(await refusal()).toEqual(["sending"]);

    await instance(current.adapter).sent(plugin, "changed", "generation-1");
    expect(await refusal()).toEqual(["dedupe"]);
  });
});
