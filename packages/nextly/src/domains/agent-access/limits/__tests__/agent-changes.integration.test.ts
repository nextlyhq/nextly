/**
 * What agents may change, counted in the database limit store by two instances
 * of a site on one database, on every dialect: together they admit no more than
 * one would, however the changes are spread over them, and none while the store
 * is away.
 */
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { createAdapter } from "../../../../database/factory";
import { setNextlyLogger } from "../../../../observability/logger";
import { describeEachDialect } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { LIMIT_STORE_TABLE } from "../../../../schemas/limit-store";
import {
  createDatabaseLimitStore,
  type DatabaseLimitStore,
} from "../../../limits/database-limit-store";
import {
  createAgentChangeLimit,
  type AgentChangeLimit,
} from "../agent-changes";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

afterEach(() => {
  setNextlyLogger(undefined);
});

describeEachDialect(
  "what agents may change, on the database store",
  dialect => {
    let current: TestNextly;
    let other: TestAdapter;
    const opened: DatabaseLimitStore[] = [];

    beforeAll(async () => {
      current = await createTestNextly({ dialect });
      if (dialect === "sqlite") {
        // Both instances share the one connection: two connections in one
        // process cannot stand in for two there.
        other = current.adapter;
      } else {
        const url = process.env.DATABASE_URL;
        if (url === undefined)
          throw new Error("no database for a second instance");
        other = await createAdapter({ type: dialect, url });
      }
    });

    afterAll(async () => {
      for (const store of opened) await store.close();
      if (other !== current.adapter) await other.disconnect();
      await current.destroy();
    });

    function instanceOn(adapter: TestAdapter): AgentChangeLimit {
      const store = createDatabaseLimitStore({
        adapter,
        generation: "gen-changes",
        sweepIntervalMs: false,
      });
      opened.push(store);
      return createAgentChangeLimit({
        store,
        secret: "install secret",
        singleInstance: false,
        transactions: adapter,
        clientAddress: () => null,
        clientOf: address => address,
      });
    }

    /** Ask for `changes` `times` over at once, by turns on two instances. */
    const askBoth = (agent: string, changes: number, times: number) => {
      const both = [instanceOn(current.adapter), instanceOn(other)] as const;
      return Promise.all(
        Array.from({ length: times }, (_, index) =>
          both[index % 2 === 0 ? 0 : 1].take({ credentialId: agent }, changes)
        )
      );
    };

    it("admits exactly 100 of 110 changes made at once over two instances, and refuses the 101st on either", async () => {
      const agent = randomUUID();
      const verdicts = await askBoth(agent, 1, 110);
      expect(verdicts.filter(v => v.status === "admitted")).toHaveLength(100);
      expect(verdicts.filter(v => v.status === "refused")).toHaveLength(10);
      for (const adapter of [current.adapter, other]) {
        expect(
          await instanceOn(adapter).take({ credentialId: agent }, 1)
        ).toMatchObject({ status: "refused", left: 0 });
      }
    }, 120_000);

    it("takes runs of several items whole over two instances, and says the same is left on both", async () => {
      const agent = randomUUID();
      // Fourteen runs of seven fit in a hundred, with two left.
      const verdicts = await askBoth(agent, 7, 20);
      expect(verdicts.filter(v => v.status === "admitted")).toHaveLength(14);
      for (const adapter of [current.adapter, other]) {
        expect(
          await instanceOn(adapter).take({ credentialId: agent }, 7)
        ).toMatchObject({ status: "refused", left: 2 });
      }
    }, 120_000);

    it("admits no change while the store is taken away, and goes on counting from what it held once it is back", async () => {
      setNextlyLogger({
        error: () => undefined,
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      });
      const agent = { credentialId: randomUUID() };
      const changes = instanceOn(current.adapter);
      expect(await changes.take(agent, 99)).toEqual({ status: "admitted" });
      const rename = (from: string, to: string) =>
        current.adapter.executeQuery(
          dialect === "mysql"
            ? `RENAME TABLE ${from} TO ${to}`
            : `ALTER TABLE ${from} RENAME TO ${to}`
        );
      const away = `${LIMIT_STORE_TABLE}_away`;

      await rename(LIMIT_STORE_TABLE, away);
      try {
        expect(await changes.take(agent, 1)).toEqual({ status: "unavailable" });
      } finally {
        await rename(away, LIMIT_STORE_TABLE);
      }

      expect(await changes.take(agent, 1)).toEqual({ status: "admitted" });
      expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
    }, 120_000);
  }
);
