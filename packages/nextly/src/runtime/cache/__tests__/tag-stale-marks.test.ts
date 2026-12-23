/**
 * The stale marks' two rules, on their own: how a new mark joins a tag's row
 * (the rule the SQL upsert applies on every dialect, held to it by the
 * integration tests), and what a row makes of an entry.
 */
import { describe, expect, it } from "vitest";

import {
  mergeStaleMark,
  STALE_WINDOW_CAP_MS,
  staleVerdict,
  staleWindowMs,
  type StaleMark,
} from "../tag-stale-marks";

const mark = (
  staleAt: number,
  staleExpiresAt: number,
  goneBefore = 0
): StaleMark => ({ staleAt, staleExpiresAt, goneBefore });

describe("a new stale mark joining a tag's row", () => {
  it("starts a row with its own window and nothing gone", () => {
    expect(mergeStaleMark(undefined, 100, 50)).toEqual(mark(100, 150));
  });

  it("folds a window that has ended into what is gone, and starts afresh", () => {
    expect(mergeStaleMark(mark(100, 200), 300, 50)).toEqual(
      mark(300, 350, 100)
    );
    // An earlier fold is kept when it is later.
    expect(mergeStaleMark(mark(100, 200, 150), 300, 50)).toEqual(
      mark(300, 350, 150)
    );
  });

  it("counts a window ending at the new mark's instant as ended", () => {
    expect(mergeStaleMark(mark(100, 300), 300, 50)).toEqual(
      mark(300, 350, 100)
    );
  });

  it("moves the stale point on within an open window, and keeps the earlier end", () => {
    expect(mergeStaleMark(mark(100, 1000), 200, 5000)).toEqual(mark(200, 1000));
  });

  it("shortens an open window to a later mark's shorter one", () => {
    expect(mergeStaleMark(mark(100, 1000), 200, 100)).toEqual(mark(200, 300));
  });

  it("never moves the stale point back, on a clock that stepped back", () => {
    expect(mergeStaleMark(mark(500, 1000), 400, 100)).toEqual(mark(500, 500));
  });
});

describe("what a stale mark makes of an entry", () => {
  const row = mark(1000, 2000, 500);

  it("is gone when an ended window covers it", () => {
    expect(staleVerdict(row, 400, 1500, true)).toBe("gone");
  });

  it("is stale when the mark came after it and the window is open", () => {
    expect(staleVerdict(row, 900, 1500, true)).toBe("stale");
  });

  it("is gone when the mark came after it and the window has ended", () => {
    expect(staleVerdict(row, 900, 2000, true)).toBe("gone");
  });

  it("is fresh when it began after the mark, even once the window has ended", () => {
    expect(staleVerdict(row, 1001, 1500, true)).toBe("fresh");
    expect(staleVerdict(row, 1001, 5000, true)).toBe("fresh");
  });

  it("counts a mark in the instant the entry began as after it only on another clock", () => {
    expect(staleVerdict(row, 1000, 1500, true)).toBe("stale");
    expect(staleVerdict(row, 1000, 1500, false)).toBe("fresh");
  });

  it("reads a zero as nothing gone", () => {
    expect(staleVerdict(mark(1000, 2000, 0), 0, 1500, true)).toBe("stale");
  });
});

describe("a profile's window", () => {
  it("is its expire in milliseconds, capped at seven days", () => {
    expect(staleWindowMs(60)).toBe(60_000);
    expect(staleWindowMs(31_536_000)).toBe(STALE_WINDOW_CAP_MS);
    expect(staleWindowMs(Infinity)).toBe(STALE_WINDOW_CAP_MS);
    expect(STALE_WINDOW_CAP_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});
