/**
 * A value resent as it is stored is the same value, however the dialect hands
 * the stored one back: the test of "a field sent as it stands is not among
 * the fields that moved".
 */
import { describe, expect, it } from "vitest";

import { sameStoredValue } from "./same-stored-value";

describe("sameStoredValue", () => {
  it("reads a date sent as a calendar day as the day stored", () => {
    // A date column hands back a Date; an API caller sends the day it set.
    expect(
      sameStoredValue(new Date("1990-04-01T00:00:00.000Z"), "1990-04-01")
    ).toBe(true);
    // The admin's own form sends the full instant.
    expect(
      sameStoredValue(
        new Date("1990-04-01T00:00:00.000Z"),
        "1990-04-01T00:00:00.000Z"
      )
    ).toBe(true);
    // The control: another day is a change.
    expect(
      sameStoredValue(new Date("1990-04-01T00:00:00.000Z"), "1990-04-02")
    ).toBe(false);
  });

  it("reads a flag stored as 0/1 as the boolean sent", () => {
    expect(sameStoredValue(1, true)).toBe(true);
    expect(sameStoredValue(0, true)).toBe(false);
  });

  it("reads a JSON value stored as text as the value sent", () => {
    expect(sameStoredValue('["a","b"]', ["a", "b"])).toBe(true);
    expect(sameStoredValue('["a","b"]', ["b", "a"])).toBe(false);
  });
});
