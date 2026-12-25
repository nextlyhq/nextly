/**
 * A notice to the owners that a provider changed is owed from the start that
 * recorded the change until core has answered it: queued, skipped or invalid.
 * "Unavailable" keeps it for a later start to try again, and "refused" until
 * the daily limit has room.
 *
 * What separates it from a plausible broken one: a notice dropped whatever
 * core answered (the owners never hear of the change), one kept after it was
 * queued (a second email), two starts at once both sending it, a process that
 * died while sending leaving it untried, and a site whose email never works
 * trying for ever.
 */
import type { SuperAdminEmailResult } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  MOST_TRIES,
  noticeKey,
  noticeOfKey,
  sendOwedNotices,
  type OwedNotice,
  type OwedNoticeStore,
} from "./owed-notices";
import type { ProviderChange } from "./provider-changes";

const CHANGE: ProviderChange = {
  added: [{ id: "mistral", kind: "mistral" }],
  readdressed: [],
  removed: [],
};
const NOW = { providers: [] };
/** A claim's id, as the store makes one. */
const CLAIM = "9f2c4e6a8b0d";
const START = Date.parse("2026-12-25T00:00:00Z");
const MINUTE = 60_000;

/** Notices kept in memory by key, each step taking a turn as a database's does. */
function memoryStore(): OwedNoticeStore & {
  keys: () => string[];
  owe: (notice: OwedNotice) => void;
} {
  const rows = new Map<string, OwedNotice>();
  const keyOf = (notice: OwedNotice) => noticeKey(notice);
  return {
    keys: () => [...rows.keys()].sort(),
    all: () => Promise.resolve([...rows.values()]),
    owe: notice => {
      rows.set(keyOf(notice), notice);
    },
    postpone: (notice, dueAt) => {
      if (rows.has(keyOf(notice)))
        rows.set(keyOf(notice), { ...notice, dueAt });
      return Promise.resolve();
    },
    take: async (notice, dueAt) => {
      await Promise.resolve();
      if (!rows.delete(keyOf(notice))) return null;
      const taken = { ...notice, tries: notice.tries + 1, dueAt };
      rows.set(keyOf(taken), taken);
      return taken;
    },
    settle: notice => Promise.resolve(rows.delete(keyOf(notice))),
  };
}

function owing(generation = 2) {
  const store = memoryStore();
  store.owe({
    generation,
    claim: CLAIM,
    tries: 0,
    dueAt: START,
    change: CHANGE,
    now: NOW,
  });
  return store;
}

/** A start `minutes` after the first, whose send answers `result`. */
function startAt(
  store: OwedNoticeStore,
  minutes: number,
  result: SuperAdminEmailResult
) {
  const send = vi.fn((_notice: OwedNotice) => Promise.resolve(result));
  const gaveUp = vi.fn();
  const done = sendOwedNotices(store, {
    send,
    gaveUp,
    clock: () => START + minutes * MINUTE,
  });
  return done.then(() => ({ send, gaveUp }));
}

const UNAVAILABLE = { status: "unavailable" } as const;
const QUEUED = { status: "queued", recipients: 1 } as const;

describe("a notice owed to the owners", () => {
  it.each([
    [QUEUED],
    [{ status: "skipped", reason: "not-production" }],
    [{ status: "skipped", reason: "duplicate" }],
    [{ status: "invalid", problem: "body-has-link" }],
  ] as const)("is settled by %o: no later start sends it", async result => {
    const store = owing();
    expect((await startAt(store, 0, result)).send).toHaveBeenCalledTimes(1);
    expect(store.keys()).toEqual([]);
    expect((await startAt(store, 600, QUEUED)).send).not.toHaveBeenCalled();
  });

  it("stays owed while the answer is unavailable, and a later start sends it with the change it is about", async () => {
    const store = owing();
    await startAt(store, 0, UNAVAILABLE);
    expect(store.keys()).toEqual([
      noticeKey({ generation: 2, claim: CLAIM, tries: 1 }),
    ]);

    const { send, gaveUp } = await startAt(store, 1, QUEUED);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      tries: 2,
      change: CHANGE,
      now: NOW,
    });
    expect(gaveUp).not.toHaveBeenCalled();
    expect(store.keys()).toEqual([]);
  });

  it("waits for the daily limit that refused it to have room, and is sent then", async () => {
    const store = owing();
    const hours = 23;
    await startAt(store, 0, {
      status: "refused",
      reason: "rate-limited",
      retryAfterMs: hours * 60 * MINUTE,
    });
    // Not after its own short wait: the limit would only refuse it again.
    expect((await startAt(store, 60, QUEUED)).send).not.toHaveBeenCalled();
    expect(
      (await startAt(store, hours * 60, QUEUED)).send
    ).toHaveBeenCalledTimes(1);
    expect(store.keys()).toEqual([]);
  });

  it("is sent by one start alone when several start at once", async () => {
    const store = owing();
    const starts = await Promise.all(
      [1, 2, 3, 4].map(() => startAt(store, 0, QUEUED))
    );
    expect(
      starts.reduce((sum, { send }) => sum + send.mock.calls.length, 0)
    ).toBe(1);
  });

  it("is left alone while another start may still be sending it, and tried again when that one never finished", async () => {
    const store = owing();
    // A start took it and its process ended before the answer came.
    const [notice] = await store.all();
    await store.take(notice, START + MINUTE);
    expect((await startAt(store, 0.5, QUEUED)).send).not.toHaveBeenCalled();
    expect((await startAt(store, 1, QUEUED)).send).toHaveBeenCalledTimes(1);
  });

  it("stays owed when the send throws, and the notices after it are still sent", async () => {
    const store = owing(2);
    store.owe({
      generation: 3,
      claim: CLAIM,
      tries: 0,
      dueAt: START,
      change: CHANGE,
      now: NOW,
    });
    const send = vi
      .fn<(notice: OwedNotice) => Promise<SuperAdminEmailResult>>()
      .mockRejectedValueOnce(new Error("The connection dropped."))
      .mockResolvedValue(QUEUED);
    await sendOwedNotices(store, {
      send,
      gaveUp: vi.fn(),
      clock: () => START,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.keys()).toEqual([
      noticeKey({ generation: 2, claim: CLAIM, tries: 1 }),
    ]);
  });

  it("waits longer before each try, and is given up after the last, said once", async () => {
    const store = owing();
    let minutes = 0;
    let tries = 0;
    let gaveUp = 0;
    // A start every minute, for a site whose email never works.
    for (; minutes < 3 * 24 * 60; minutes += 1) {
      const start = await startAt(store, minutes, UNAVAILABLE);
      tries += start.send.mock.calls.length;
      gaveUp += start.gaveUp.mock.calls.length;
    }
    expect(tries).toBe(MOST_TRIES);
    expect(gaveUp).toBe(1);
    expect(store.keys()).toEqual([]);
  });

  it("is given up, said once, where the process ended during the last try", async () => {
    const store = memoryStore();
    store.owe({
      generation: 2,
      claim: CLAIM,
      tries: MOST_TRIES,
      dueAt: START,
      change: CHANGE,
      now: NOW,
    });
    const starts = await Promise.all(
      [1, 2].map(() => startAt(store, 24 * 60, QUEUED))
    );
    for (const { send } of starts) expect(send).not.toHaveBeenCalled();
    expect(
      starts.reduce((sum, { gaveUp }) => sum + gaveUp.mock.calls.length, 0)
    ).toBe(1);
  });
});

describe("a notice's key", () => {
  it("names its change's generation, its claim and its tries, and reads back only its own shape", () => {
    const name = { generation: 42, claim: CLAIM, tries: 3 };
    expect(noticeOfKey(noticeKey(name))).toEqual(name);
    expect(noticeOfKey("provider-set:000000000042")).toBeNull();
    expect(noticeOfKey(`provider-notice:42:${CLAIM}:3`)).toBeNull();
  });
});
