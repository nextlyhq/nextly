/**
 * What agents may change, counted in the database limit store by two instances
 * of a site on one database, on every dialect: together they admit no more than
 * one would, however the changes are spread over them, and none while the store
 * is away. Two identical requests for a person's approval made at once, one on
 * each, are one request and count once.
 *
 * And on a pool of one connection, the usual serverless setting, where a count
 * made inside the change's transaction, or beside it, would wait for the
 * connection that transaction holds: the count is over before the change
 * begins, and what the change does afterwards takes none of it back.
 */
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { z } from "zod";

import type { CommandDoorCaller } from "../../../../api/command-door/authenticate";
import {
  changesTakenFor,
  countingRuns,
} from "../../../../api/command-door/count-changes";
import { holdCounted } from "../../../../api/command-door/run";
import { createAdapter } from "../../../../database/factory";
import { getDialectTables } from "../../../../database/index";
import { SchemaRegistry } from "../../../../database/schema-registry";
import { setNextlyLogger } from "../../../../observability/logger";
import { writeOperation } from "../../../../operations/__tests__/fixtures";
import { NO_ROWS } from "../../../../operations/__tests__/run-fixtures";
import { assembleOperationList } from "../../../../operations/list";
import type { ApprovalDecider } from "../../../../operations/run/approval";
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
import { HOLD } from "../../approvals/__tests__/helpers/memory-requests";
import { ApprovalRequests } from "../../approvals/approval-requests";
import type { ApprovalRequestsDatabase } from "../../approvals/requests-repository";
import {
  createAgentChangeLimit,
  type AgentChangeLimit,
} from "../agent-changes";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

afterEach(() => {
  setNextlyLogger(undefined);
});

/** How long a flow waits for the pool's one connection before it is refused. */
const POOL_WAIT_MS = 2_000;

/** An agent's marked key, as the command door knows its caller. */
const markedKey = (apiKeyId: string): CommandDoorCaller => ({
  kind: "api-key",
  key: {
    userId: "u1",
    permissions: [],
    grants: [],
    roles: [],
    keyHoldsSuperAdmin: false,
    apiKeyId,
    forAgent: true,
  },
});

/** Rules that let every run go ahead, so the count alone decides. */
const EVERY_RUN: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

describeEachDialect(
  "what agents may change, on a pool of one connection",
  dialect => {
    let current: TestNextly;
    let one: TestAdapter;
    let store: DatabaseLimitStore;
    let changes: AgentChangeLimit;

    beforeAll(async () => {
      current = await createTestNextly({ dialect });
      // SQLite has one connection as it is; a server's pool is held to one.
      one =
        dialect === "sqlite"
          ? current.adapter
          : await createAdapter({
              type: dialect,
              url: process.env.DATABASE_URL,
              pool: { max: 1, connectionTimeoutMs: POOL_WAIT_MS },
            } as Parameters<typeof createAdapter>[0]);
      store = createDatabaseLimitStore({
        adapter: one,
        generation: "gen-pool-of-one",
        sweepIntervalMs: false,
      });
      changes = createAgentChangeLimit({
        store,
        secret: "install secret",
        singleInstance: false,
        transactions: one,
        clientAddress: () => null,
        clientOf: address => address,
      });
    });

    afterAll(async () => {
      await store?.close();
      if (one !== current.adapter) await one?.disconnect();
      await current.destroy();
    });

    /**
     * A run, through the run path, of an operation whose change is made in a
     * transaction, counted as the door counts it.
     */
    async function runAs(agent: string, change: () => Promise<void>) {
      const op = writeOperation({
        id: "fixture.change",
        command: ["fixture", "change"],
        input: z.object({}),
        output: z.object({}),
        examples: [{ summary: "Change", input: {} }],
        run: async () => {
          await one.transaction(async tx => {
            await tx.execute("SELECT 1");
            await change();
          });
          return {};
        },
      });
      const list = await assembleOperationList({ core: [op] });
      return list.run(
        {
          operation: op.id,
          input: {},
          door: "site",
          caller: {
            kind: "person",
            person: { id: "u1", name: "Uma" },
            holds: () => Promise.resolve(true),
            isSuperAdmin: () => Promise.resolve(false),
          },
        },
        {
          activity: NO_ROWS,
          approval: countingRuns(
            EVERY_RUN,
            op,
            changesTakenFor({
              caller: markedKey(agent),
              credential: "agent-key",
              environment: "production",
              changes,
            })
          ),
        }
      );
    }

    /** How many changes `agent` has left, by asking for more than there are. */
    async function leftFor(agent: string): Promise<number> {
      const asked = await changes.take(
        { credentialId: agent },
        100,
        "once-approved"
      );
      if (asked.status !== "refused") throw new Error(asked.status);
      return asked.left;
    }

    it("is over before the change opens its transaction, and stays counted when the change rolls back", async () => {
      const agent = randomUUID();
      const done = await runAs(agent, () => Promise.resolve());
      expect(done).toMatchObject({ status: "done" });
      expect(await leftFor(agent)).toBe(99);

      const failed = await runAs(agent, () =>
        Promise.reject(new Error("the change failed"))
      );
      expect(failed).toMatchObject({ status: "failed" });
      expect(await leftFor(agent)).toBe(98);
    }, 60_000);

    it("is refused inside an open transaction at once, which goes on and commits by itself", async () => {
      const agent = randomUUID();
      const committed = await one.transaction(async tx => {
        const startedAt = Date.now();
        await expect(
          changes.take({ credentialId: agent }, 1)
        ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
        // Refused, not waited for: the pool's one connection is held here.
        expect(Date.now() - startedAt).toBeLessThan(POOL_WAIT_MS);
        await tx.execute("SELECT 1");
        return "committed";
      });
      expect(committed).toBe("committed");
      expect(await changes.take({ credentialId: agent }, 100)).toMatchObject({
        status: "admitted",
      });
    }, 60_000);

    it.skipIf(dialect === "sqlite")(
      "admits no change while another request holds the one connection, and counts none for it",
      async () => {
        setNextlyLogger({
          error: () => undefined,
          warn: () => undefined,
          info: () => undefined,
          debug: () => undefined,
        });
        const agent = { credentialId: randomUUID() };
        let release: () => void = () => undefined;
        const held = new Promise<void>(resolve => {
          release = resolve;
        });
        let begun: () => void = () => undefined;
        const holds = new Promise<void>(resolve => {
          begun = resolve;
        });
        const other = one.transaction(async () => {
          begun();
          await held;
        });
        await holds;
        try {
          expect(await changes.take(agent, 1)).toEqual({
            status: "unavailable",
          });
        } finally {
          release();
          await other;
        }
        expect(await changes.take(agent, 100)).toMatchObject({
          status: "admitted",
        });
      },
      60_000
    );
  }
);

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
        // The tables by name, as a booted instance's adapter has them.
        const registry = new SchemaRegistry(dialect);
        registry.registerStaticSchemas(getDialectTables(dialect));
        other.setTableResolver(registry);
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

    it("counts two identical requests of 40 items made at once over two instances as one, which leaves 60", async () => {
      const agent = randomUUID();
      const asked = {
        ...HOLD,
        caller: { ...HOLD.caller, credentialId: agent },
      };
      // Each instance's first look waits for the other's, so both find no
      // request, both are counted, and the table's own unique key refuses one.
      let looks = 0;
      let bothLooked: () => void = () => undefined;
      const looked = new Promise<void>(resolve => {
        bothLooked = resolve;
      });
      let inserts = 0;
      const databaseOn = (adapter: TestAdapter): ApprovalRequestsDatabase => {
        let first = true;
        return {
          insert: (table, data, options) => {
            inserts += 1;
            return adapter.insert(table, data, options);
          },
          select: async <T>(
            table: string,
            options?: Parameters<ApprovalRequestsDatabase["select"]>[1]
          ) => {
            const rows = await adapter.select<T>(table, options);
            if (first) {
              first = false;
              looks += 1;
              if (looks === 2) bothLooked();
              await looked;
            }
            return rows;
          },
          count: (table, options) => adapter.count(table, options),
          updateCount: (table, data, where) =>
            adapter.updateCount(table, data, where),
        };
      };
      const holdOn = (adapter: TestAdapter) =>
        holdCounted(
          new ApprovalRequests({
            db: databaseOn(adapter),
            notices: () => ({
              record: () => Promise.resolve({ created: true, id: "n-1" }),
              remove: () => Promise.resolve(1),
            }),
            credentials: {
              find: () => Promise.resolve([]),
              standingOf: () => Promise.resolve(null),
            },
          }),
          asked,
          changesTakenFor({
            caller: markedKey(agent),
            credential: "agent-key",
            environment: "production",
            changes: instanceOn(adapter),
          }),
          [
            {
              operation: { id: "posts.purge", source: { kind: "core" } },
              level: "critical",
              items: 40,
            },
          ]
        );

      const [one, two] = await Promise.all([
        holdOn(current.adapter),
        holdOn(other),
      ]);
      if ("uncounted" in one) throw one.uncounted;
      if ("uncounted" in two) throw two.uncounted;
      expect(inserts).toBe(2);
      expect(two.request.id).toBe(one.request.id);
      expect(
        await instanceOn(other).take(
          { credentialId: agent },
          100,
          "once-approved"
        )
      ).toMatchObject({ status: "refused", left: 60 });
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
      expect(await changes.take(agent, 99)).toMatchObject({
        status: "admitted",
      });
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

      expect(await changes.take(agent, 1)).toMatchObject({
        status: "admitted",
      });
      expect(await changes.take(agent, 1)).toMatchObject({ status: "refused" });
    }, 120_000);
  }
);
