/**
 * An approval request's hour, on a fake clock: it waits up to the last
 * millisecond before its end, and from its end on it reads as expired, is
 * written so on the next touch (its Inbox item taken away, its dedupe key
 * and inputs cleared), and can no longer be approved or withdrawn. Asking
 * again for the same plan after that makes a new request.
 *
 * The service runs over a small in-memory table (`helpers/memory-requests`),
 * so the expiry read and the compare-and-set that writes it are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApprovalRequests } from "../approval-requests";
import {
  APPROVAL_REQUEST_LIFETIME_MS,
  stateAt,
  waitIsOver,
} from "../request-states";

import { HOLD, memoryTable } from "./helpers/memory-requests";

describe("an approval request's hour, on a fake clock", () => {
  const removed: string[] = [];
  let table: ReturnType<typeof memoryTable>;
  let requests: ApprovalRequests;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T09:00:00.000Z"));
    removed.length = 0;
    table = memoryTable();
    requests = new ApprovalRequests({
      db: table,
      notices: () => ({
        record: () => Promise.resolve({ created: true, id: "n-1" }),
        remove: input => {
          removed.push(input.subjectId);
          return Promise.resolve(1);
        },
      }),
      credentials: {
        find: () => Promise.resolve([]),
        standingOf: () => Promise.resolve(null),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lasts one hour", () => {
    expect(APPROVAL_REQUEST_LIFETIME_MS).toBe(60 * 60 * 1000);
  });

  it("reads a waiting request as expired from its end on, and only a waiting one", () => {
    const endsAt = Date.now() + APPROVAL_REQUEST_LIFETIME_MS;
    expect(stateAt({ state: "waiting", endsAt }, endsAt - 1)).toBe("waiting");
    expect(stateAt({ state: "waiting", endsAt }, endsAt)).toBe("expired");
    expect(waitIsOver({ state: "approved", endsAt }, endsAt + 1)).toBe(false);
    expect(stateAt({ state: "ran", endsAt }, endsAt + 1)).toBe("ran");
  });

  it("waits through its hour, then expires on the next touch, leaving no Inbox item, key or inputs", async () => {
    const held = await requests.hold(HOLD);
    expect(held.endsAt).toBe(Date.now() + APPROVAL_REQUEST_LIFETIME_MS);

    vi.advanceTimersByTime(APPROVAL_REQUEST_LIFETIME_MS - 1);
    expect((await requests.get(held.id))?.state).toBe("waiting");
    expect(removed).toEqual([]);

    vi.advanceTimersByTime(1);
    const expired = await requests.get(held.id);
    expect(expired).toMatchObject({ state: "expired", dedupeKey: null });
    expect(expired?.items[0]).toMatchObject({ input: null, steps: null });
    expect(expired?.summary.title).toBe("Purge 40 posts");
    expect(removed).toEqual([held.id]);
  });

  it("can't be approved or withdrawn once its hour is over, even before the expiry is written", async () => {
    const held = await requests.hold(HOLD);
    vi.advanceTimersByTime(APPROVAL_REQUEST_LIFETIME_MS);
    // Nothing was written yet: the stored row still says waiting.
    expect(table.rows[0]?.state).toBe("waiting");

    const decided = await requests.decide(held.id, {
      approve: true,
      by: "ada",
      via: "browser",
    });
    expect(decided).toMatchObject({
      decided: false,
      request: { state: "expired" },
    });
    await expect(
      requests.withdraw(held.id, { familyId: "sign-in-1" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("finds the waiting request when asked again within the hour, and makes a new one after it", async () => {
    const first = await requests.hold(HOLD);
    vi.advanceTimersByTime(APPROVAL_REQUEST_LIFETIME_MS - 1);
    expect((await requests.hold(HOLD)).id).toBe(first.id);

    vi.advanceTimersByTime(1);
    const second = await requests.hold(HOLD);
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe("waiting");
    expect((await requests.get(first.id))?.state).toBe("expired");
  });

  it("asks before it makes a new request, never for one that waits, and holds nothing where that refuses", async () => {
    const asked = vi.fn(() => Promise.resolve(undefined));
    const first = await requests.hold(HOLD, asked);
    await requests.hold(HOLD, asked);
    expect(asked).toHaveBeenCalledTimes(1);

    // Decided meanwhile, so asking again makes a new one: asked again.
    await requests.withdraw(first.id, { familyId: "sign-in-1" });
    const refusal = new Error("no room");
    await expect(
      requests.hold(HOLD, () => Promise.reject(refusal))
    ).rejects.toBe(refusal);
    expect(table.rows).toHaveLength(1);
    expect((await requests.hold(HOLD, asked)).id).not.toBe(first.id);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
