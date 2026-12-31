/**
 * Whether a Single's stored row is the defaults a read stored, saved by nobody.
 *
 * The separating property: only a row a read marked, and nothing has changed
 * since, answers yes. Every row that cannot say answers no, so a plugin is
 * never told of a first save that was not one.
 */
import { describe, expect, it } from "vitest";

import {
  neverSaved,
  savedColumns,
  storedByReadColumns,
} from "./single-first-save";

const AT = new Date("2027-01-02T03:04:05.678Z");

/** The row a read stores the defaults in, as each driver may hand it back. */
const byRead = {
  _revision: 1,
  _changed_by_kind: null,
  ...storedByReadColumns(AT),
};

describe("neverSaved", () => {
  it("is true of the defaults a read stored, however the driver gives the counter", () => {
    expect(neverSaved(byRead)).toBe(true);
    expect(neverSaved({ ...byRead, _revision: "1" })).toBe(true);
  });

  it("is false once a save has named its changer, or taken the read's mark off", () => {
    // Any save that moves the counter names one, the system included.
    for (const kind of ["person", "system"]) {
      expect(neverSaved({ ...byRead, _changed_by_kind: kind })).toBe(false);
    }
    // One of translated values alone moves no counter and names nobody.
    expect(neverSaved({ ...byRead, ...savedColumns() })).toBe(false);
  });

  it("is false of a row whose counter has moved, though nothing names its changer", () => {
    expect(neverSaved({ ...byRead, _revision: 2 })).toBe(false);
  });

  it("is false of a row that cannot say: stored before the columns existed, or absent", () => {
    // Its times are equal, as a database that keeps whole seconds gives a row
    // saved as it was created.
    expect(
      neverSaved({
        _revision: 1,
        _changed_by_kind: null,
        _changed_at: null,
        created_at: AT,
        updated_at: AT,
      })
    ).toBe(false);
    expect(neverSaved({ _revision: 1 })).toBe(false);
    expect(neverSaved(undefined)).toBe(false);
  });
});
