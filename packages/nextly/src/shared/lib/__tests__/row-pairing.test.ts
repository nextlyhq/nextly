import { describe, expect, it } from "vitest";

import { rowPairing } from "../denied-change";
import {
  isMalformedRowId,
  pairRowsById,
  rowId,
  storedIndexOf,
} from "../row-pairing";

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

describe("pairRowsById, a row sent without an id", () => {
  it("is new, even sent back unchanged: a row is never told by what it holds", () => {
    expect(pairRowsById([a, b], [{ v: 1 }, { v: 2 }])).toEqual({
      kept: [],
      created: [0, 1],
      deleted: [0, 1],
    });
  });

  it("takes no stored row's place, whatever it holds", () => {
    // A right and a wrong guess at a stored row's values pair alike: not at all.
    for (const v of [1, 99]) {
      expect(pairRowsById([a], [{ v }]).created).toEqual([0]);
    }
  });
});

describe("pairRowsById, many repeats of one id", () => {
  it("hands the stored rows carrying the id out in turn, and a repeat past them is new", () => {
    const count = 20_000;
    const stored = Array.from({ length: count }, (_, i) => ({ id: "r", v: i }));
    const sent = Array.from({ length: count + 2 }, () => ({ id: "r" }));
    const pairs = pairRowsById(stored, sent);
    expect(pairs.kept).toHaveLength(count);
    expect(pairs.kept.every(([s, t], i) => s === i && t === i)).toBe(true);
    expect(pairs.created).toEqual([count, count + 1]);
    expect(pairs.deleted).toEqual([]);
  });

  it("pairs repeats of several ids each in their own turn", () => {
    const stored = [{ id: "a" }, { id: "b" }, { id: "a" }, { id: "b" }];
    const sent = [
      { id: "b" },
      { id: "a" },
      { id: "b" },
      { id: "a" },
      { id: "a" },
    ];
    expect(pairRowsById(stored, sent)).toEqual({
      kept: [
        [1, 0],
        [0, 1],
        [3, 2],
        [2, 3],
      ],
      created: [4],
      deleted: [],
    });
  });
});

describe("isMalformedRowId", () => {
  it("tells an id holding half of a surrogate pair or a control character from whole text", () => {
    expect(isMalformedRowId("\ud800x")).toBe(true);
    expect(isMalformedRowId("x\udc00")).toBe(true);
    expect(isMalformedRowId("a\u0000a")).toBe(true);
    expect(isMalformedRowId("a\nb")).toBe(true);
    expect(isMalformedRowId("del\u007F")).toBe(true);
    expect(isMalformedRowId("c1\u009F")).toBe(true);
    expect(isMalformedRowId("ä é ñ 中")).toBe(false);
    expect(isMalformedRowId("ü😀")).toBe(false);
    expect(isMalformedRowId("a.b")).toBe(false);
  });

  it("still names a stored row by such an id, so it reads and is judged as before", () => {
    expect(rowId({ id: "\ud800x" })).toBe("\ud800x");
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
