/**
 * What an agent's change limit counts for runs held for a person, where the
 * same request is asked for more than once: once for each request made, and
 * nothing for a call answered with another's.
 *
 * The door's own count and hold (`changesTakenFor`, `holdCounted`) run over the
 * memory limit store and an in-memory requests table, on a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandDoorCaller } from "../../../../api/command-door/authenticate";
import { changesTakenFor } from "../../../../api/command-door/count-changes";
import { holdCounted } from "../../../../api/command-door/run";
import {
  limitStoreUnavailable,
  type LimitStore,
} from "../../../limits/limit-store";
import { createMemoryLimitStore } from "../../../limits/memory-limit-store";
import { memoryChangeLimit } from "../../limits/__tests__/helpers/memory-change-limit";
import type { AgentChangeLimit } from "../../limits/agent-changes";
import { ApprovalRequests } from "../approval-requests";
import type { ApprovalRequestsDatabase } from "../requests-repository";
import { APPROVAL_REQUEST_LIFETIME_MS } from "../request-states";

import { HOLD, memoryTable } from "./helpers/memory-requests";

const AGENT = { credentialId: HOLD.caller.credentialId };

/** The agent's marked key: only its id is read, to count by. */
const CALLER: CommandDoorCaller = {
  kind: "api-key",
  key: {
    userId: "ada",
    permissions: [],
    grants: [],
    roles: [],
    keyHoldsSuperAdmin: false,
    apiKeyId: AGENT.credentialId,
    forAgent: true,
  },
};

/** The run `HOLD` holds, as the limit counts it: 40 items. */
const RUNS = [
  {
    operation: { id: "posts.purge", source: { kind: "core" } },
    level: "critical",
    items: 40,
  },
] as const;

describe("what a held request counts", () => {
  let table: ReturnType<typeof memoryTable>;
  let changes: AgentChangeLimit;
  const warned = vi.fn();

  const requestsOn = (db: ApprovalRequestsDatabase) =>
    new ApprovalRequests({
      db,
      notices: () => ({
        record: () => Promise.resolve({ created: true, id: "n-1" }),
        remove: () => Promise.resolve(1),
      }),
      credentials: {
        find: () => Promise.resolve([]),
        standingOf: () => Promise.resolve(null),
      },
      logger: { warn: warned },
    });

  /** Hold the 40 items as the door does, on `db`, and answer the request. */
  async function holdForty(db: ApprovalRequestsDatabase = table) {
    const held = await holdCounted(
      requestsOn(db),
      HOLD,
      changesTakenFor({
        caller: CALLER,
        credential: "agent-key",
        environment: "production",
        changes,
      }),
      RUNS
    );
    if ("uncounted" in held) throw held.uncounted;
    return held.request;
  }

  /** How many of the 100 the agent has left, by asking for all of them. */
  async function left(): Promise<number> {
    const all = await changes.take(AGENT, 100, "once-approved");
    return all.status === "refused" ? all.left : 100;
  }

  /**
   * `table` as a call finds it whose first look came just before an identical
   * request was made: that look finds none, and the insert is then refused.
   * `meanwhile` runs between that refusal and the next look.
   */
  function lookedTooEarly(
    meanwhile: () => void = () => undefined
  ): ApprovalRequestsDatabase {
    let looked = false;
    return {
      ...table,
      select: (name, options) => {
        if (looked) return table.select(name, options);
        looked = true;
        return Promise.resolve([]);
      },
      insert: async (name, data, options) => {
        try {
          return await table.insert(name, data, options);
        } catch (error) {
          meanwhile();
          throw error;
        }
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T09:00:00.000Z"));
    warned.mockClear();
    table = memoryTable();
    changes = memoryChangeLimit();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is counted once where two identical ones are made at the same moment", async () => {
    const insert = vi.spyOn(table, "insert");
    const [one, other] = await Promise.all([holdForty(), holdForty()]);
    // Both went as far as making a request, so both had been counted.
    expect(insert).toHaveBeenCalledTimes(2);
    expect(table.rows).toHaveLength(1);
    expect(other.id).toBe(one.id);
    expect(await left()).toBe(60);
  });

  it("is counted once for the new request where the one in its way expires before it is read", async () => {
    const first = await holdForty();
    vi.advanceTimersByTime(APPROVAL_REQUEST_LIFETIME_MS - 1);
    const second = await holdForty(
      lookedTooEarly(() => vi.advanceTimersByTime(1))
    );
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe("waiting");
    // The second's 40 alone: the first's left the ten minutes long ago.
    expect(await left()).toBe(60);
  });

  it("stays counted, and the request is answered, where the store is away when it is given back", async () => {
    const memory = createMemoryLimitStore();
    let away = false;
    const refusedAway = vi.fn(() =>
      Promise.reject(limitStoreUnavailable("unreachable"))
    );
    const store: LimitStore = {
      shared: memory.shared,
      read: keys => memory.read(keys),
      sweep: (...args) => memory.sweep(...args),
      update: (keys, decide) =>
        away ? refusedAway() : memory.update(keys, decide),
    };
    changes = memoryChangeLimit(store);
    const first = await holdForty();
    const again = await holdForty(
      lookedTooEarly(() => {
        away = true;
      })
    );
    away = false;
    expect(again.id).toBe(first.id);
    // Giving back was tried, once.
    expect(refusedAway).toHaveBeenCalledTimes(1);
    expect(await left()).toBe(20);
  });

  it("answers the request where what was done before it can't be undone, and says so in the log", async () => {
    const first = await holdForty();
    const undo = vi.fn(() => Promise.reject(new Error("can't be undone")));
    const again = await requestsOn(lookedTooEarly()).hold(HOLD, () =>
      Promise.resolve(undo)
    );
    expect(again.id).toBe(first.id);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it("gives back where no request is made at all, and not where one may have been", async () => {
    const undo = vi.fn(() => Promise.resolve());
    const before = vi.fn(() => Promise.resolve(undo));
    const failing = (error: Error) =>
      requestsOn({ ...table, insert: () => Promise.reject(error) }).hold(
        HOLD,
        before
      );

    // The connection broke: the row may be stored.
    const broke = new Error("connection reset");
    await expect(failing(broke)).rejects.toBe(broke);
    expect(before).toHaveBeenCalledTimes(1);
    expect(undo).not.toHaveBeenCalled();

    // Others' requests took the key twice, and ended before they were read.
    const taken = Object.assign(new Error("duplicate"), { code: "23505" });
    await expect(failing(taken)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(before).toHaveBeenCalledTimes(2);
    expect(undo).toHaveBeenCalledTimes(1);
  });
});
