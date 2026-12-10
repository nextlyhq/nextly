/**
 * What a start does about held work, by what the gate answers and whether a
 * held copy marked the database: a known copy is marked and holds; a copy
 * that can't be told apart holds but leaves no mark; the stamped database
 * itself is left alone; a site that is not held holds what a marked database
 * left waiting, through a drain that holds, and removes the mark only once
 * every event was fanned out.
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

import { holdWaitingAtStart } from "../held/at-start";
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
  now: async () => mode,
  known: () => mode,
});

const NOT_HELD = gateOf({ held: false, holdsWaiting: false, knownCopy: false });
const KNOWN_COPY = gateOf({ held: true, holdsWaiting: true, knownCopy: true });
const UNKNOWN_COPY = gateOf({
  held: true,
  holdsWaiting: true,
  knownCopy: false,
});
const STAMPED = gateOf({ held: true, holdsWaiting: false, knownCopy: false });

const NOW = new Date("2026-12-10T00:00:00.000Z");

/** Runs the start's hold, its drain fanning out `passes` in turn. */
async function start(
  gate: HeldGate,
  meta: ReturnType<typeof metaStore>,
  passes: number[] = [0]
) {
  const asked: HeldMode[] = [];
  const fannedOut = [...passes];
  await holdWaitingAtStart({
    gate,
    adapter: {} as DrizzleAdapter,
    meta,
    deliveries: { update: vi.fn() } as never,
    drainHeld: async drainGate => {
      asked.push(await drainGate.now());
      return fannedOut.shift() ?? 0;
    },
    logger: { warn: vi.fn() },
    now: NOW,
  });
  return asked;
}

beforeEach(() => {
  held.emails = 0;
  held.deliveries = 0;
});

describe("holding at start", () => {
  it("marks a known copy and holds what waits in it", async () => {
    const meta = metaStore();
    const asked = await start(KNOWN_COPY, meta);
    expect(meta.value).toEqual({ since: NOW.toISOString() });
    expect(held).toEqual({ emails: 1, deliveries: 1 });
    expect(asked).toEqual([
      { held: true, holdsWaiting: true, knownCopy: true },
    ]);
  });

  it("holds on a database it can't tell from a copy, but leaves no mark there", async () => {
    const meta = metaStore();
    await start(UNKNOWN_COPY, meta);
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
    expect(held).toEqual({ emails: 1, deliveries: 1 });
  });

  it("leaves the stamped database alone", async () => {
    const meta = metaStore();
    expect(await start(STAMPED, meta)).toEqual([]);
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
    expect(held).toEqual({ emails: 0, deliveries: 0 });
  });

  it("does nothing on a site that is not held, on a database with no mark", async () => {
    const meta = metaStore();
    expect(await start(NOT_HELD, meta)).toEqual([]);
    expect(held).toEqual({ emails: 0, deliveries: 0 });
  });

  it("holds what a marked database left waiting on a site that is not held, through a drain that holds, then removes the mark", async () => {
    const meta = metaStore({ since: "2026-12-09T00:00:00.000Z" });
    const asked = await start(NOT_HELD, meta, [3, 0]);
    expect(held).toEqual({ emails: 1, deliveries: 1 });
    expect(asked).toEqual([
      { held: true, holdsWaiting: true, knownCopy: true },
      { held: true, holdsWaiting: true, knownCopy: true },
    ]);
    expect(meta.value).toBeNull();
  });

  it("keeps the mark while events are still left to fan out", async () => {
    const mark = { since: "2026-12-09T00:00:00.000Z" };
    const meta = metaStore(mark);
    await start(
      NOT_HELD,
      meta,
      Array.from({ length: 20 }, () => 1)
    );
    expect(meta.value).toEqual(mark);
  });
});
