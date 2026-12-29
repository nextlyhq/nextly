/**
 * Which months the ledger keeps row by row: the current UTC month and the
 * 13 full months before it. Older months are rolled into monthly totals.
 */
import { describe, expect, it } from "vitest";

import { secondsUntilNextMonth, startsAgainOn } from "./month";
import { KEEP_MONTHS, oldestKeptMonth } from "./rollup";

describe("the months the ledger keeps", () => {
  it("keeps the current UTC month and the 13 full months before it", () => {
    expect(KEEP_MONTHS).toBe(13);
    expect(oldestKeptMonth(new Date("2026-12-15T12:00:00.000Z"))).toBe(
      "2025-11"
    );
    // The month is UTC's: the last second of a year is still that year's.
    expect(oldestKeptMonth(new Date("2026-12-31T23:59:59.000Z"))).toBe(
      "2025-11"
    );
    expect(oldestKeptMonth(new Date("2027-01-01T00:00:00.000Z"))).toBe(
      "2025-12"
    );
  });

  it("says a month's budgets start again on the first of the next, across a year's end", () => {
    expect(startsAgainOn("2026-12")).toBe("1 January 2027");
    expect(startsAgainOn("2027-01")).toBe("1 February 2027");
  });

  it("asks a refused caller to wait until the first of the next UTC month", () => {
    expect(secondsUntilNextMonth(new Date("2026-12-31T23:59:00.000Z"))).toBe(
      60
    );
    expect(secondsUntilNextMonth(new Date("2026-12-01T00:00:00.000Z"))).toBe(
      31 * 86_400
    );
  });
});
