import { describe, expect, it } from "vitest";

import { rowPairing } from "../denied-change";
import { pairRowsById, rowId, storedIndexOf } from "../row-pairing";

const a = { id: "a", v: 1 };
const b = { id: "b", v: 2 };
const c = { id: "c", v: 3 };

describe("pairRowsById", () => {
  it("pairs a row that only moved with itself", () => {
    expect(pairRowsById([a, b], [b, a])).toEqual({
      kept: [
        [1, 0],
        [0, 1],
      ],
      created: [],
      deleted: [],
    });
  });

  it("tells a row added at the front as new, and leaves the rest paired", () => {
    expect(pairRowsById([a, b], [{ v: 9 }, a, b])).toEqual({
      kept: [
        [0, 1],
        [1, 2],
      ],
      created: [0],
      deleted: [],
    });
  });

  it("tells a dropped row as removed, whatever its place", () => {
    expect(pairRowsById([a, b, c], [a, c])).toEqual({
      kept: [
        [0, 0],
        [2, 1],
      ],
      created: [],
      deleted: [1],
    });
  });

  it("tells every changed row sent without an id as new over stored rows with ids", () => {
    expect(pairRowsById([a, b], [{ v: 7 }, { v: 8 }])).toEqual({
      kept: [],
      created: [0, 1],
      deleted: [0, 1],
    });
  });

  it("tells a row naming an id the stored rows never carried as new", () => {
    expect(pairRowsById([a], [{ id: "z", v: 1 }])).toEqual({
      kept: [],
      created: [0],
      deleted: [0],
    });
  });

  it("gives a repeated id the stored rows carrying it in turn, and the extra repeat none", () => {
    const twice = { id: "a", v: 5 };
    expect(pairRowsById([a, b, twice], [twice, a, a])).toEqual({
      kept: [
        [0, 0],
        [2, 1],
      ],
      created: [2],
      deleted: [1],
    });
  });

  it("pairs by place only where the stored rows carry no id at all", () => {
    expect(pairRowsById([{ v: 1 }, { v: 2 }], [{ id: "x" }])).toEqual({
      kept: [[0, 0]],
      created: [],
      deleted: [1],
    });
    expect(pairRowsById([{ v: 1 }], [{ v: 1 }, { v: 2 }])).toEqual({
      kept: [[0, 0]],
      created: [1],
      deleted: [],
    });
  });

  it("pairs by the key a caller gives", () => {
    const keyOf = (row: unknown) => (row as { k?: string }).k;
    expect(pairRowsById([{ k: "x" }, { k: "y" }], [{ k: "y" }], keyOf)).toEqual(
      { kept: [[1, 0]], created: [], deleted: [0] }
    );
  });

  it("looks only at the stored rows it is given: an id another document's row carries is new here", () => {
    expect(pairRowsById([a], [{ id: "T" }])).toEqual({
      kept: [],
      created: [0],
      deleted: [0],
    });
  });

  it("tells one instance put in place of another, as a list of one, as created and deleted", () => {
    expect(pairRowsById([{ id: "S" }], [{ id: "N" }])).toEqual({
      kept: [],
      created: [0],
      deleted: [0],
    });
  });

  it("keeps an id a held change already holds, paired against that change", () => {
    const held = [{ id: "N", v: 1 }];
    expect(pairRowsById(held, [{ id: "N", v: 2 }])).toEqual({
      kept: [[0, 0]],
      created: [],
      deleted: [],
    });
  });

  it("tells a repeated id no stored row carries as new each time", () => {
    expect(pairRowsById([a], [{ id: "N" }, { id: "N" }])).toEqual({
      kept: [],
      created: [0, 1],
      deleted: [0],
    });
  });

  it("reads an empty id as none", () => {
    expect(rowId({ id: "" })).toBeUndefined();
    expect(pairRowsById([a], [{ id: "", v: 9 }]).created).toEqual([0]);
  });
});

describe("pairRowsById, a row sent without an id that is identical to a stored one", () => {
  it("keeps the ids of a list sent back unchanged without them", () => {
    expect(pairRowsById([a, b], [{ v: 1 }, { v: 2 }])).toEqual({
      kept: [
        [0, 0],
        [1, 1],
      ],
      created: [],
      deleted: [],
    });
  });

  it("tells a row added at the front as new, and gives the moved rows no other row's values", () => {
    // Each moved row is the stored row it is identical to, so no value slides by place.
    expect(pairRowsById([a, b], [{ v: 9 }, { v: 1 }, { v: 2 }])).toEqual({
      kept: [
        [0, 1],
        [1, 2],
      ],
      created: [0],
      deleted: [],
    });
  });

  it("tells a swap sent without ids as the same rows, moved", () => {
    expect(pairRowsById([a, b], [{ v: 2 }, { v: 1 }])).toEqual({
      kept: [
        [1, 0],
        [0, 1],
      ],
      created: [],
      deleted: [],
    });
  });

  it("tells an edited row as new, and its stored row as removed", () => {
    expect(pairRowsById([a, b], [{ v: 7 }, { v: 2 }])).toEqual({
      kept: [[1, 1]],
      created: [0],
      deleted: [0],
    });
  });

  it("removes a dropped front row and keeps the next, never doubling it", () => {
    expect(pairRowsById([a, b], [{ v: 2 }])).toEqual({
      kept: [[1, 0]],
      created: [],
      deleted: [0],
    });
  });

  it("pairs identical rows one each, and a further copy is new", () => {
    const p = { id: "p", v: 1 };
    const q = { id: "q", v: 1 };
    expect(pairRowsById([p, q], [{ v: 1 }, { v: 1 }, { v: 1 }])).toEqual({
      kept: [
        [0, 0],
        [1, 1],
      ],
      created: [2],
      deleted: [],
    });
  });

  it("sets aside the ids of a list's rows inside the row, at any depth", () => {
    const nested = { id: "n", rows: [{ id: "r", v: 1, more: [{ id: "m" }] }] };
    expect(
      pairRowsById([nested], [{ rows: [{ v: 1, more: [{}] }] }]).kept
    ).toEqual([[0, 0]]);
    // A group's own id, outside a list, is a value like any other.
    expect(
      pairRowsById([{ id: "g", meta: { id: "x" } }], [{ meta: { id: "y" } }])
        .created
    ).toEqual([0]);
  });

  it("tells a row lacking a value the stored row holds as new, so the value is judged as removed", () => {
    // A writer who may not read a field sends rows without it: the row is not taken for the
    // stored one, whose removal the field rules then judge, and nothing is lost unjudged.
    expect(pairRowsById([{ id: "a", v: 1, hidden: "h" }], [{ v: 1 }])).toEqual({
      kept: [],
      created: [0],
      deleted: [0],
    });
  });

  it("reads an instant as the text it is stored and read as", () => {
    const at = "2026-12-22T21:49:26.000Z";
    expect(
      pairRowsById([{ id: "d", at: new Date(at) }], [{ at }]).kept
    ).toEqual([[0, 0]]);
  });

  it("never pairs a row naming an unknown id by its values", () => {
    expect(pairRowsById([a], [{ id: "z", v: 1 }]).created).toEqual([0]);
  });
});

describe("rowPairing, a view of the pairs", () => {
  it("answers where each sent row's stored row sits, and nothing for a new one", () => {
    const at = rowPairing([{ v: 0 }, b, a], [a, b]);
    expect([0, 1, 2].map(at)).toEqual([undefined, 1, 0]);
    const of = storedIndexOf(pairRowsById([a, b], [{ v: 0 }, b, a]));
    expect([0, 1, 2].map(of)).toEqual([0, 1, 2].map(at));
  });
});
