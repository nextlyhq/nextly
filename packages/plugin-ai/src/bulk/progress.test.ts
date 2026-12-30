/**
 * A job's arithmetic: what each entry's end does to its place and its counts.
 *
 * What separates a right count from a plausible wrong one: counts that stop
 * adding up to the job once an outage puts entries back, an outage that burns
 * its entries as failures, a row of failures broken by an entry the provider
 * was never asked about, and money a lost step spent left out.
 */
import { describe, expect, it } from "vitest";

import { firstPosition, type JobPosition } from "./job";
import {
  afterEntry,
  entryNow,
  failedCount,
  heldBack,
  heldPutBack,
  FAILURES_IN_A_ROW,
  type EntrySettled,
} from "./progress";
import { TOO_LONG } from "./words";

const TOTAL = 12;
const DONE: EntrySettled = { end: "done", cached: false };
const SAVED: EntrySettled = { end: "done", cached: true };
const DOWN: EntrySettled = {
  end: "failed",
  code: "AI_PROVIDER_FAILED",
  inARow: true,
  answered: false,
  unpriced: false,
};
const REFUSED: EntrySettled = {
  end: "failed",
  code: "FORBIDDEN",
  inARow: false,
  answered: false,
  unpriced: false,
};
const UNUSABLE: EntrySettled = {
  end: "failed",
  code: "AI_ANSWER_UNUSABLE",
  inARow: false,
  answered: true,
  unpriced: false,
};

const LONG: EntrySettled = { ...DOWN, code: TOO_LONG };

/** Takes `ends` one after another, each entry costing `each`, holding the sums to the job at every one. */
function take(
  ends: readonly EntrySettled[],
  { from = firstPosition(new Date(0)), each = 0 } = {}
): { position: JobPosition; outages: number; ran: number[] } {
  let position: JobPosition = from;
  let outages = 0;
  const ran: number[] = [];
  for (const end of ends) {
    const index = entryNow(position, TOTAL);
    if (index === null) throw new Error("no entry is left");
    ran.push(index);
    const after = afterEntry(position, index, end, {
      runs: position.runs + 1,
      costMicroUsd: position.costMicroUsd + each,
    });
    position = after.position;
    if (after.pause) outages += 1;
    const left =
      position.again.length + position.held.length + (TOTAL - position.next);
    expect(position.done + failedCount(position) + left).toBe(TOTAL);
  }
  return { position, outages, ran };
}

const times = (count: number, end: EntrySettled): EntrySettled[] =>
  Array.from({ length: count }, () => end);

describe("a job's progress", () => {
  it("goes on from entry to entry, a saved answer counted as done", () => {
    const { position, ran } = take([DONE, SAVED, REFUSED, DONE]);
    expect(ran).toEqual([0, 1, 2, 3]);
    expect(position).toMatchObject({
      next: 4,
      done: 3,
      cached: 1,
      failed: { FORBIDDEN: { entries: 1, costMicroUsd: 0, unpriced: 0 } },
    });
  });

  it("says what a failed entry cost, money an earlier try of it spent too", () => {
    const first = take([DONE], { each: 100 }).position;
    // Two runs in the ledger since the last save: one of a step never saved.
    const { position } = afterEntry(first, 1, UNUSABLE, {
      runs: 3,
      costMicroUsd: 350,
    });
    expect(position).toMatchObject({
      runs: 3,
      costMicroUsd: 350,
      failed: { AI_ANSWER_UNUSABLE: { entries: 1, costMicroUsd: 250, unpriced: 0 } },
    });
  });

  it("puts back the entries of an outage, which are run again before the rest", () => {
    const down = take([DONE, REFUSED, ...times(FAILURES_IN_A_ROW, DOWN)]);
    expect(down.outages).toBe(1);
    expect(down.position).toMatchObject({
      again: [2, 3, 4, 5, 6],
      next: 7,
      row: [],
      done: 1,
      failed: { FORBIDDEN: { entries: 1, costMicroUsd: 0, unpriced: 0 } },
    });
    const back = take(times(6, DONE), { from: down.position });
    expect(back.ran).toEqual([2, 3, 4, 5, 6, 7]);
    expect(back.position.done).toBe(7);
  });

  it("puts back the same entries when the outage goes on, each once", () => {
    const once = take(times(FAILURES_IN_A_ROW, DOWN));
    const twice = take(times(FAILURES_IN_A_ROW, DOWN), { from: once.position });
    expect(twice.outages).toBe(1);
    expect(twice.position.again).toEqual([0, 1, 2, 3, 4]);
    expect(twice.position.failed).toEqual({});
  });

  it("counts fewer failures in a row as failures, once the provider answers again", () => {
    const { position, outages } = take([
      ...times(FAILURES_IN_A_ROW - 1, DOWN),
      DONE,
      ...times(FAILURES_IN_A_ROW - 1, DOWN),
      // An answer that didn't fit is an answer: the provider is there.
      UNUSABLE,
      DOWN,
    ]);
    expect(outages).toBe(0);
    expect(position.failed["AI_PROVIDER_FAILED"]?.entries).toBe(
      2 * (FAILURES_IN_A_ROW - 1) + 1
    );
  });

  it("sees an outage through entries the provider was never asked about", () => {
    const { position, outages } = take([
      DOWN,
      SAVED,
      DOWN,
      REFUSED,
      DOWN,
      DOWN,
      DOWN,
    ]);
    expect(outages).toBe(1);
    expect(position.again).toEqual([0, 2, 4, 5, 6]);
    expect(position.done).toBe(1);
  });

  it("doesn't take entries too long for a budget for an outage, nor an outage for them", () => {
    const { position, outages } = take([
      ...times(FAILURES_IN_A_ROW - 1, DOWN),
      ...times(FAILURES_IN_A_ROW - 1, LONG),
    ]);
    expect(outages).toBe(0);
    expect(failedCount(position)).toBe(2 * (FAILURES_IN_A_ROW - 1));
    // One more alike is a budget near its end: those entries alone go back.
    const ended = take([LONG], { from: position });
    expect(ended.outages).toBe(1);
    expect(ended.position.again).toEqual([4, 5, 6, 7, 8]);
    expect(ended.position.failed).toMatchObject({
      AI_PROVIDER_FAILED: { entries: FAILURES_IN_A_ROW - 1 },
    });
  });

  it("passes over an entry a budget has no room for, which is still to do", () => {
    const { position } = take([DONE]);
    const held = heldBack(position, 1, "site", { runs: 1, costMicroUsd: 0 });
    expect(entryNow(held, TOTAL)).toBe(2);
    expect([held.done, failedCount(held)]).toEqual([1, 0]);
    const later = take([SAVED, SAVED], { from: held }).position;
    const back = heldPutBack(later);
    expect(entryNow(back, TOTAL)).toBe(1);
    expect(back).toMatchObject({ held: [], heldFor: null, done: 3, next: 4 });
  });

  it("counts apart the failures whose cost nobody knows", () => {
    const { position } = take([UNUSABLE, { ...UNUSABLE, unpriced: true }]);
    expect(position.failed["AI_ANSWER_UNUSABLE"]).toMatchObject({
      entries: 2,
      unpriced: 1,
    });
  });

  it("has no entry left at the end of the list", () => {
    expect(entryNow(take(times(TOTAL, DONE)).position, TOTAL)).toBeNull();
  });
});
