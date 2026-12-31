/**
 * Holding at start, and settling a database a held copy marked. A held copy
 * holds what waits in it, through a drain asking its own gate; the stamped
 * database itself is left alone. On a site that is not held, a marked
 * database's waiting work is held through a drain that holds, and the mark is
 * removed only once the database has no event left to fan out: a pass that
 * fanned out nothing is not taken for that.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ emails: 0, deliveries: 0 }));

vi.mock("../../email/queued-send", () => ({
  holdWaitingQueuedEmails: async () => {
    held.emails += 1;
    return 0;
  },
}));
vi.mock("../../webhooks/deliver", () => ({
  holdWaitingDeliveries: async () => {
    held.deliveries += 1;
  },
}));

import {
  holdWaitingAtStart,
  settleHeldCopy,
  type HeldWork,
} from "../held/at-start";
import type { HeldGate, HeldMode } from "../held/gate";

/** A meta store holding at most the one key the mark uses. */
function metaStore(initial: unknown = null) {
  let value: unknown = initial;
  return {
    get value() {
      return value;
    },
    get: vi.fn(async () => value as never),
    insertIfAbsent: vi.fn(async (_key: string, next: unknown) => {
      if (value === null) value = next;
    }),
    deleteIfEquals: vi.fn(async (_key: string, expected: unknown) => {
      if (JSON.stringify(value) !== JSON.stringify(expected)) return false;
      value = null;
      return true;
    }),
  };
}

const gateOf = (mode: HeldMode): HeldGate => ({
  now: () => Promise.resolve(mode),
  known: () => mode,
});

const KNOWN_COPY = gateOf({ held: true, holdsWaiting: true, knownCopy: true });
const STAMPED = gateOf({ held: true, holdsWaiting: false, knownCopy: false });
const NOT_HELD = gateOf({ held: false, holdsWaiting: false, knownCopy: false });

const NOW = new Date("2026-12-10T00:00:00.000Z");
const MARK = { since: "2026-12-09T00:00:00.000Z" };

/** The database work, its drain fanning out `passes` in turn. */
function work(
  meta: ReturnType<typeof metaStore>,
  passes: number[] = [0],
  eventsLeft = false
): { work: HeldWork; asked: HeldMode[] } {
  const asked: HeldMode[] = [];
  const fannedOut = [...passes];
  return {
    asked,
    work: {
      adapter: {} as DrizzleAdapter,
      meta,
      deliveries: { update: vi.fn() } as never,
      drainHeld: async (gate: HeldGate) => {
        asked.push(await gate.now());
        return fannedOut.shift() ?? 0;
      },
      eventsLeft: () => Promise.resolve(eventsLeft),
      logger: { warn: vi.fn() },
      now: NOW,
    },
  };
}

beforeEach(() => {
  held.emails = 0;
  held.deliveries = 0;
});

describe("holding at start", () => {
  it("holds what waits on a held copy, through a drain asking its gate", async () => {
    const { work: w, asked } = work(metaStore(), [2, 0]);
    await holdWaitingAtStart(KNOWN_COPY, w);
    expect(held).toEqual({ emails: 1, deliveries: 1 });
    expect(asked).toHaveLength(2);
  });

  it("leaves the stamped database alone, and does nothing on a site that is not held", async () => {
    for (const gate of [STAMPED, NOT_HELD]) {
      const { work: w, asked } = work(metaStore());
      await holdWaitingAtStart(gate, w);
      expect(asked).toEqual([]);
    }
    expect(held).toEqual({ emails: 0, deliveries: 0 });
  });
});

describe("settling a database a held copy marked", () => {
  it("does nothing where there is no mark", async () => {
    const meta = metaStore();
    const { work: w, asked } = work(meta);
    await settleHeldCopy(w);
    expect(asked).toEqual([]);
    expect(held).toEqual({ emails: 0, deliveries: 0 });
  });

  it("holds what the copy left through a drain that holds, then removes the mark", async () => {
    const meta = metaStore(MARK);
    const { work: w, asked } = work(meta, [3, 0]);
    await settleHeldCopy(w);
    expect(held).toEqual({ emails: 1, deliveries: 1 });
    expect(asked).toEqual([
      { held: true, holdsWaiting: true, knownCopy: true },
      { held: true, holdsWaiting: true, knownCopy: true },
    ]);
    expect(meta.value).toBeNull();
  });

  it("keeps the mark and refuses while the database still has events to fan out, though a pass fanned out none", async () => {
    const meta = metaStore(MARK);
    const { work: w } = work(meta, [0], true);
    await expect(settleHeldCopy(w)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    expect(meta.value).toEqual(MARK);
  });
});
