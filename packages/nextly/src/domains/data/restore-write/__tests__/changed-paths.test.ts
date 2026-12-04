/**
 * The paths at which a pass over a restored value changed it: what the
 * restore write names when field access would drop a value or a password
 * would be hashed, rather than storing the entry changed without a word.
 */
import { describe, expect, it } from "vitest";

import { changedPaths } from "../changed-paths";

describe("the paths a pass changed", () => {
  it("names nothing where the value came through whole", () => {
    const value = { title: "a", seo: { meta: "b" }, rows: [{ x: 1 }] };
    expect(changedPaths(value, structuredClone(value))).toEqual([]);
  });

  it("names a top-level key the pass removed", () => {
    expect(changedPaths({ title: "a", secret: "b" }, { title: "a" })).toEqual([
      "secret",
    ]);
  });

  it("names a key removed inside a group, by its full path", () => {
    expect(
      changedPaths({ seo: { meta: "a", hidden: "b" } }, { seo: { meta: "a" } })
    ).toEqual(["seo.hidden"]);
  });

  it("names a key removed inside a repeater row, by its row's place", () => {
    expect(
      changedPaths(
        { rows: [{ x: 1 }, { x: 2, y: 3 }] },
        { rows: [{ x: 1 }, { x: 2 }] }
      )
    ).toEqual(["rows.1.y"]);
  });

  it("names a value the pass replaced", () => {
    expect(
      changedPaths({ password: "hash-a" }, { password: "hash-b" })
    ).toEqual(["password"]);
  });

  it("names a row the pass removed from a list", () => {
    expect(changedPaths({ rows: [1, 2] }, { rows: [1] })).toEqual(["rows.1"]);
  });

  it("names nothing for a key the pass only added, such as a row id", () => {
    expect(
      changedPaths({ rows: [{ x: 1 }] }, { rows: [{ x: 1, id: "r1" }] })
    ).toEqual([]);
  });

  it("compares dates by the moment they hold", () => {
    expect(
      changedPaths(
        { at: new Date("2024-01-01T00:00:00.000Z") },
        { at: new Date("2024-01-01T00:00:00.000Z") }
      )
    ).toEqual([]);
    expect(
      changedPaths(
        { at: new Date("2024-01-01T00:00:00.000Z") },
        { at: new Date("2024-01-02T00:00:00.000Z") }
      )
    ).toEqual(["at"]);
  });
});
