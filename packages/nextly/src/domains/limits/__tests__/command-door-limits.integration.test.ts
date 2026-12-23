/**
 * The command door's limits on the database limit store, on every dialect,
 * with two instances on one database: each limit holds across them, for
 * calls made at once on both.
 *
 * - An address's 300 calls a minute, before authentication.
 * - The failed-authentication wait: refusals counted on one instance make the
 *   address wait on the other, and another address does not wait.
 * - A credential's 120 calls a minute, and a person's 600 across all their
 *   credentials.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { rateLimitClient } from "../../../plugins/routes/route-options";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  createCommandDoorLimits,
  type CommandDoorLimits,
} from "../command-door-limits";
import {
  createDatabaseLimitStore,
  type DatabaseLimitStore,
} from "../database-limit-store";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

describeEachDialect(
  "the command door's limits on the database store",
  dialect => {
    let current: TestNextly;
    let other: TestAdapter;
    const opened: DatabaseLimitStore[] = [];

    beforeAll(async () => {
      current = await createTestNextly({ dialect });
      if (dialect === "sqlite") {
        // Both instances share the one connection; the store's own suite says
        // why two connections in one process cannot stand in for two.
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

    /** The door's limits as one instance on `adapter` builds them. */
    function instanceOn(adapter: TestAdapter): CommandDoorLimits {
      const store = createDatabaseLimitStore({
        adapter,
        generation: "gen-door",
        sweepIntervalMs: false,
      });
      opened.push(store);
      return createCommandDoorLimits({
        store,
        secret: "install secret",
        singleInstance: false,
        transactions: adapter,
        clientAddress: request => request.headers.get("x-test-address"),
        clientOf: rateLimitClient,
      });
    }

    const from = (address: string) =>
      new Request("https://site.example/api/command", {
        method: "POST",
        headers: { "x-test-address": address },
      });

    /** Run `count` calls at once, alternating between the two instances. */
    function onBoth<T>(
      instances: [CommandDoorLimits, CommandDoorLimits],
      count: number,
      call: (limits: CommandDoorLimits, index: number) => Promise<T>
    ): Promise<T[]> {
      return Promise.all(
        Array.from({ length: count }, (_, index) =>
          call(instances[index % 2], index)
        )
      );
    }

    it("admits exactly an address's 300 calls of 320 made at once over two instances", async () => {
      const both: [CommandDoorLimits, CommandDoorLimits] = [
        instanceOn(current.adapter),
        instanceOn(other),
      ];
      const address = `203.0.113.${Math.floor(Math.random() * 200)}`;
      const verdicts = await onBoth(both, 320, limits =>
        limits.beforeAuthentication(from(address))
      );
      const admitted = verdicts.filter(v => v.status === "admitted");
      const refused = verdicts.filter(v => v.status === "refused");
      expect(admitted).toHaveLength(300);
      expect(refused).toHaveLength(20);
      expect(verdicts.every(v => v.client === address)).toBe(true);
    }, 120_000);

    it("makes an address wait on one instance after 10 refusals counted on the other", async () => {
      const [first, second] = [instanceOn(current.adapter), instanceOn(other)];
      const address = "198.51.100.77";
      for (let i = 0; i < 9; i++) await first.authenticationFailed(address);
      expect((await second.beforeAuthentication(from(address))).status).toBe(
        "admitted"
      );
      await first.authenticationFailed(address);
      const waiting = await second.beforeAuthentication(from(address));
      expect(waiting.status).toBe("refused");
      expect(
        waiting.status === "refused" ? waiting.retryAfterMs : 0
      ).toBeGreaterThan(0);
      expect(
        (await second.beforeAuthentication(from("198.51.100.78"))).status
      ).toBe("admitted");
    }, 120_000);

    it("admits a credential's 120 calls and a person's 600 across credentials, over two instances", async () => {
      const both: [CommandDoorLimits, CommandDoorLimits] = [
        instanceOn(current.adapter),
        instanceOn(other),
      ];
      const userId = randomUUID();
      const credential = `ncc_${randomUUID()}`;
      const one = await onBoth(both, 130, limits =>
        limits.forCaller({ credentialId: credential, userId })
      );
      expect(one.filter(v => v.status === "admitted")).toHaveLength(120);

      // Four more credentials of the same person spend 480 more; the fifth
      // finds the person's 600 spent while its own 120 are untouched.
      const more = Array.from({ length: 4 }, () => `ncc_${randomUUID()}`);
      const spent = await onBoth(both, 480, (limits, index) =>
        limits.forCaller({ credentialId: more[index % 4], userId })
      );
      expect(spent.every(v => v.status === "admitted")).toBe(true);
      const fresh = await both[1].forCaller({
        credentialId: `ncc_${randomUUID()}`,
        userId,
      });
      expect(fresh.status).toBe("refused");
      const someoneElse = await both[0].forCaller({
        credentialId: `ncc_${randomUUID()}`,
        userId: randomUUID(),
      });
      expect(someoneElse.status).toBe("admitted");
    }, 120_000);
  }
);
