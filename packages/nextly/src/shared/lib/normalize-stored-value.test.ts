/**
 * How a stored checkbox is read for comparing and showing it: every encoding
 * of true the dialects store reads as true, absence as nothing, and anything
 * else as false. The diff engine and the admin rely on this table, so a change
 * to how a stored boolean is read must leave it exactly as it is.
 *
 * @module shared/lib/normalize-stored-value.test
 */
import { describe, expect, it } from "vitest";

import {
  normalizeStoredValue,
  readStoredBoolean,
} from "./normalize-stored-value";

const CHECKBOX = { type: "checkbox" };

describe("a stored checkbox, read for comparing", () => {
  it.each([
    [true, true],
    ["true", true],
    [1, true],
    ["1", true],
    [false, false],
    ["false", false],
    [0, false],
    ["0", false],
    // Not an encoding any dialect stores: read as false, never as true.
    ["yes", false],
    [2, false],
    ["TRUE", false],
    [{}, false],
    // Absent.
    [null, null],
    [undefined, null],
    ["", null],
  ])("%j reads as %j", (stored, read) => {
    expect(normalizeStoredValue(CHECKBOX, stored)).toBe(read);
  });

  it("reads the runtime alias `boolean` the same way", () => {
    expect(normalizeStoredValue({ type: "boolean" }, 1)).toBe(true);
    expect(normalizeStoredValue({ type: "boolean" }, "no")).toBe(false);
  });
});

describe("a stored boolean, read as one", () => {
  it.each([
    [true, true],
    ["true", true],
    [1, true],
    ["1", true],
    [false, false],
    ["false", false],
    [0, false],
    ["0", false],
  ])("%j reads as %j", (stored, read) => {
    expect(readStoredBoolean(stored)).toBe(read);
  });

  // Not an encoding any dialect stores: no boolean, left for validation.
  it.each([["yes"], [2], ["TRUE"], [{}], [null], [undefined], [""]])(
    "%j reads as no boolean",
    stored => {
      expect(readStoredBoolean(stored)).toBeUndefined();
    }
  );
});
