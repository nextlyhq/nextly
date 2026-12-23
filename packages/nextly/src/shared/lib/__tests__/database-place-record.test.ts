/**
 * Where a database is, once what it holds has been read: its environment
 * stamp and its development mark.
 *
 * - A database stamped `production` or `staging` is live wherever it is, its
 *   address on this machine included, and a development mark beside such a
 *   stamp is ignored.
 * - A stamp that couldn't be read may be production's, so it is live.
 * - Otherwise a development mark makes the database local wherever it is.
 * - Otherwise the address decides, as it does with nothing read: a `local`
 *   stamp never makes a remote address local, only the mark does.
 *
 * What would separate the rule from a plausible broken one:
 * - the mark read before the stamp, so a marked copy of production's
 *   database counts as local;
 * - an unreadable stamp taken for none;
 * - a `local` stamp taken to make a remote database local;
 * - a database that wasn't reached judged as anything but its address.
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import type { SiteEnvironment } from "../../../domains/environments/environments";
import {
  settledPlace,
  type DatabasePlace,
  type DatabaseRecord,
  type StampedEnvironment,
} from "../database-place";

const PLACES: readonly DatabasePlace[] = ["local", "live"];

/** Every record the rule can be handed, named. */
const RECORDS: ReadonlyArray<[string, DatabaseRecord]> = [
  ["not reached", { kind: "not-reached" }],
  ["unreadable", { kind: "unreadable" }],
  ["no stamp, no mark", { kind: "read", stamp: null, marked: false }],
  ["no stamp, marked", { kind: "read", stamp: null, marked: true }],
  ["stamped local, no mark", { kind: "read", stamp: "local", marked: false }],
  ["stamped local, marked", { kind: "read", stamp: "local", marked: true }],
  [
    "stamped staging, no mark",
    { kind: "read", stamp: "staging", marked: false },
  ],
  ["stamped staging, marked", { kind: "read", stamp: "staging", marked: true }],
  [
    "stamped production, no mark",
    { kind: "read", stamp: "production", marked: false },
  ],
  [
    "stamped production, marked",
    { kind: "read", stamp: "production", marked: true },
  ],
];

/** The answer for each record, at a local address and at a live one. */
const EXPECTED: Record<string, Record<DatabasePlace, DatabasePlace>> = {
  "not reached": { local: "local", live: "live" },
  unreadable: { local: "live", live: "live" },
  "no stamp, no mark": { local: "local", live: "live" },
  "no stamp, marked": { local: "local", live: "local" },
  "stamped local, no mark": { local: "local", live: "live" },
  "stamped local, marked": { local: "local", live: "local" },
  "stamped staging, no mark": { local: "live", live: "live" },
  "stamped staging, marked": { local: "live", live: "live" },
  "stamped production, no mark": { local: "live", live: "live" },
  "stamped production, marked": { local: "live", live: "live" },
};

describe("where a database is, once its record is read", () => {
  it("names every record the rule can be handed, each with its answers", () => {
    // Named one by one, so a table that lost a row fails here rather than
    // passing the loop below with one case fewer.
    expect(RECORDS.map(([name]) => name).sort()).toEqual(
      Object.keys(EXPECTED).sort()
    );
  });

  describe.each(PLACES)("at an address that is %s", address => {
    it.each(RECORDS)("%s", (name, record) => {
      expect(settledPlace(address, record)).toBe(EXPECTED[name][address]);
    });
  });

  it.each(["staging", "production"] as const)(
    "never counts a database stamped %s as local, marked or not, wherever it is",
    stamp => {
      for (const address of PLACES) {
        for (const marked of [false, true]) {
          expect(
            settledPlace(address, { kind: "read", stamp, marked }),
            `${address} address, ${marked ? "marked" : "unmarked"}`
          ).toBe("live");
        }
      }
    }
  );

  it("counts a marked database later stamped production as live", () => {
    const marked: DatabaseRecord = { kind: "read", stamp: null, marked: true };
    expect(settledPlace("live", marked)).toBe("local");
    // The same database, after a start under `next start` stamped it: the
    // mark is still in the row, and ignored.
    expect(settledPlace("live", { ...marked, stamp: "production" })).toBe(
      "live"
    );
    expect(settledPlace("local", { ...marked, stamp: "production" })).toBe(
      "live"
    );
  });

  it("reads every environment a stamp can hold", () => {
    expectTypeOf<StampedEnvironment>().toEqualTypeOf<SiteEnvironment>();
  });
});
