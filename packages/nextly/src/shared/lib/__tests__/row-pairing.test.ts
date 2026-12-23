import { describe, expect, it } from "vitest";

import { rowPairing } from "../denied-change";
import { pairRowsById, rowId, storedIndexOf } from "../row-pairing";
import { sameApartFromIds } from "../same-apart-from-ids";

/** The comparison a caller that knows no fields gives the rule. */
const SAME = (sent: unknown, stored: unknown) => sameApartFromIds(sent, stored);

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
    expect(pairRowsById([a, b], [{ v: 1 }, { v: 2 }], rowId, SAME)).toEqual({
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
    expect(
      pairRowsById([a, b], [{ v: 9 }, { v: 1 }, { v: 2 }], rowId, SAME)
    ).toEqual({
      kept: [
        [0, 1],
        [1, 2],
      ],
      created: [0],
      deleted: [],
    });
  });

  it("tells a swap sent without ids as the same rows, moved", () => {
    expect(pairRowsById([a, b], [{ v: 2 }, { v: 1 }], rowId, SAME)).toEqual({
      kept: [
        [1, 0],
        [0, 1],
      ],
      created: [],
      deleted: [],
    });
  });

  it("tells an edited row as new, and its stored row as removed", () => {
    expect(pairRowsById([a, b], [{ v: 7 }, { v: 2 }], rowId, SAME)).toEqual({
      kept: [[1, 1]],
      created: [0],
      deleted: [0],
    });
  });

  it("removes a dropped front row and keeps the next, never doubling it", () => {
    expect(pairRowsById([a, b], [{ v: 2 }], rowId, SAME)).toEqual({
      kept: [[1, 0]],
      created: [],
      deleted: [0],
    });
  });

  it("pairs identical rows one each, and a further copy is new", () => {
    const p = { id: "p", v: 1 };
    const q = { id: "q", v: 1 };
    expect(
      pairRowsById([p, q], [{ v: 1 }, { v: 1 }, { v: 1 }], rowId, SAME)
    ).toEqual({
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
      pairRowsById([nested], [{ rows: [{ v: 1, more: [{}] }] }], rowId, SAME)
        .kept
    ).toEqual([[0, 0]]);
    // A group's own id, outside a list, is a value like any other.
    expect(
      pairRowsById(
        [{ id: "g", meta: { id: "x" } }],
        [{ meta: { id: "y" } }],
        rowId,
        SAME
      ).created
    ).toEqual([0]);
  });

  it("compares only what the sent row carries, so a value left out is not a change", () => {
    // A writer who may not read a field sends rows without it: the row is still the stored one,
    // and the save judges leaving the value out as it judges any omission.
    expect(
      pairRowsById([{ id: "a", v: 1, hidden: "h" }], [{ v: 1 }], rowId, SAME)
        .kept
    ).toEqual([[0, 0]]);
    // A value the sent row carries and the stored one lacks is a change.
    expect(
      pairRowsById([{ id: "a", v: 1 }], [{ v: 1, extra: "e" }], rowId, SAME)
        .created
    ).toEqual([0]);
  });

  it("never merges a row carrying no value into a stored one", () => {
    expect(pairRowsById([a, b], [{}], rowId, SAME).created).toEqual([0]);
    expect(pairRowsById([a], [{ id: "" }], rowId, SAME).created).toEqual([0]);
  });

  it("pairs a partial row with the stored row it matches, the value it leaves out kept", () => {
    // The intended reading of an omission: the row is the stored one, and leaving `body` out is
    // judged by the save as any omission is (kept where the writer may not remove it).
    expect(
      pairRowsById(
        [{ id: "p", t: "x", body: "long" }],
        [{ t: "x" }],
        rowId,
        SAME
      ).kept
    ).toEqual([[0, 0]]);
  });

  it("gives rows alike in what they carry the stored rows in order, each its own hidden value", () => {
    const first = { id: "f", t: "x", hidden: "h1" };
    const second = { id: "s", t: "x", hidden: "h2" };
    expect(
      pairRowsById([first, second], [{ t: "x" }, { t: "x" }], rowId, SAME).kept
    ).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it("never pairs a row naming an unknown id by its values", () => {
    expect(pairRowsById([a], [{ id: "z", v: 1 }], rowId, SAME).created).toEqual(
      [0]
    );
  });
});

describe("a field its writer may not read", () => {
  const fields = [
    { name: "t", type: "text" },
    { name: "x", type: "text", access: { read: () => false } },
  ];
  const same = (sent: unknown, stored: unknown) =>
    sameApartFromIds(sent, stored, fields);
  const stored = [{ id: "r1", t: "a", x: "draft" }];

  it("is never compared, so a right and a wrong guess pair alike", () => {
    for (const x of ["draft", "guess"]) {
      expect(pairRowsById(stored, [{ t: "a", x }], rowId, same).kept).toEqual([
        [0, 0],
      ]);
    }
  });

  it("decides nothing even sent alone", () => {
    const right = pairRowsById(stored, [{ x: "draft" }], rowId, same);
    const wrong = pairRowsById(stored, [{ x: "guess" }], rowId, same);
    expect(wrong).toEqual(right);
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
