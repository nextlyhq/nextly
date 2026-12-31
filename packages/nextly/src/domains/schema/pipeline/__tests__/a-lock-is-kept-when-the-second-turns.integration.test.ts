/**
 * A lock just taken is not given back because a second turned while it was being taken.
 *
 * SQLite and MySQL date the lock's row by a clock that counts whole seconds. The row is written
 * and read back in one transaction, and where the second turns between the two, a two-second
 * lease reads as having one second left: less than a run needs in hand to start. The run then
 * gave its own claim back and was refused, naming itself as the holder.
 */
import { randomBytes } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { withSchemaLock } from "../schema-lock";

import {
  LOCK_DIALECTS,
  lockWorld,
  sleep,
  tablesWithPrefix,
  type LockWorld,
} from "./helpers/schema-lock-world";

const PREFIX = `sts_${randomBytes(4).toString("hex")}`;
const WORK = `${PREFIX}_work`;
/** The dialects whose clock counts whole seconds. */
const WHOLE_SECONDS = LOCK_DIALECTS.filter(name => name !== "postgresql");

describe.each(WHOLE_SECONDS)("a second that turns on %s", dialect => {
  let world: LockWorld;
  let adapter: DrizzleAdapter;

  beforeEach(async () => {
    world = await lockWorld(dialect);
    adapter = await world.connect();
    await world.reset(adapter, [WORK]);
  });

  afterEach(async () => {
    await world.reset(adapter, [WORK]);
    await adapter.disconnect();
    await world.dispose();
  });

  const lockAndWork = (work: () => Promise<unknown>) =>
    withSchemaLock(
      {
        adapter,
        command: "nextly migrate",
        whenHeld: "refuse",
        leaseSeconds: 2,
      },
      work
    );

  /** Makes the next statement a transaction runs answer only once a second has turned. */
  function delayTheNextStatement(): () => number {
    const begin = adapter.transaction.bind(adapter);
    let delayed = 0;
    adapter.transaction = ((work, ...rest) =>
      begin(
        ctx =>
          work(
            new Proxy(ctx, {
              get(target, key) {
                if (key === "runStatement") {
                  return async (
                    ...args: Parameters<TransactionContext["runStatement"]>
                  ) => {
                    const answer = await target.runStatement(...args);
                    if (delayed === 0) {
                      delayed += 1;
                      await sleep(1_050);
                    }
                    return answer;
                  };
                }
                const value: unknown = Reflect.get(target, key);
                return typeof value === "function"
                  ? (value.bind(target) as unknown)
                  : value;
              },
            })
          ),
        ...rest
      )) as DrizzleAdapter["transaction"];
    return () => delayed;
  }

  it("leaves the lock with the run that is taking it", async () => {
    // The row is there first, so the next statement is the claim itself.
    await lockAndWork(() => Promise.resolve());
    const delayed = delayTheNextStatement();

    const outcome = await lockAndWork(() =>
      adapter.executeQuery(`CREATE TABLE ${WORK} (id integer)`)
    );

    expect(delayed()).toBe(1);
    expect(outcome.ran).toBe(true);
    expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([WORK]);
  });
});
