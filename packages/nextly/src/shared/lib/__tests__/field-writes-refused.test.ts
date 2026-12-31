/**
 * What a write's field rules refuse, as a check asks it before the write: a list's rows are paired
 * with the rows its writer is shown once for the whole list, as they were sent, and what the writer
 * is shown is asked for only where a refused field is sent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// Grants come from these; no rule here reads them, so nothing is granted.
vi.mock("../../../services/lib/permissions", () => ({
  listEffectiveGrants: async () => [],
  listRoleSlugsForUser: async () => [],
  isSuperAdminOrRefuse: async () => false,
  listEveryGrant: async () => [],
  listPublicGrants: async () => [],
}));

import {
  clearFieldFunctions,
  fieldWritesRefused,
  registerFieldFunctions,
} from "../field-level-registry";

type Doc = Record<string, unknown>;

const refuse = { update: () => false };

afterEach(() => clearFieldFunctions());

/** Where `data` is refused, and how often its writer's own reading of the document was asked for. */
async function placesIn(data: Doc, shown: Doc | "none") {
  const read = vi.fn(async () => shown);
  const refused = await fieldWritesRefused(
    {
      kind: "collection",
      slug: "pages",
      data,
      operation: "update",
      user: { id: "editor" },
      id: "entry-1",
    },
    read
  );
  return { refused, reads: read.mock.calls.length };
}

/** The same, each field by its names alone and once, whichever rows send it. */
async function refusedOf(data: Doc, shown: Doc) {
  const { refused, reads } = await placesIn(data, shown);
  const names = refused.map(place =>
    place.filter(step => typeof step === "string").join(".")
  );
  return { refused: [...new Set(names)], reads };
}

/** `count` rows, each with a price of its own and two parts priced alike. */
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    id: `row-${at}`,
    note: "stored",
    price: at,
    parts: ["a", "b"].map(part => ({ id: `${at}-${part}`, price: at })),
  }));

/** The rows, telling `asked` each time the id of one is read, at either depth. */
const countedRows = (count: number, asked: () => void) => {
  const counted = <T extends Doc>({ id, ...row }: T) =>
    Object.defineProperty({ ...row }, "id", {
      enumerable: true,
      get: () => {
        asked();
        return id;
      },
    });
  return rowsOf(count).map(row =>
    counted({ ...row, parts: row.parts.map(counted) })
  );
};

describe("what a write's field rules refuse in a list", () => {
  it("pairs a list's rows once, however many send a field their writer may not set", async () => {
    registerFieldFunctions("collection", "pages", [
      {
        name: "items",
        fields: [
          { name: "price", access: refuse },
          { name: "parts", fields: [{ name: "price", access: refuse }] },
        ],
      },
    ]);
    const idsReadFor = async (count: number) => {
      const asked = vi.fn();
      const answer = await refusedOf(
        { items: rowsOf(count) },
        { items: countedRows(count, asked) }
      );
      expect(answer).toEqual({ refused: [], reads: 1 });
      return asked.mock.calls.length;
    };

    const [one, two, three] = [
      await idsReadFor(100),
      await idsReadFor(200),
      await idsReadFor(300),
    ];

    expect(one).toBeGreaterThan(0);
    // As many more for each further hundred rows.
    expect(three - two).toBe(two - one);
  });

  it("pairs the rows as they were sent, where their ids are not the writer's to set", async () => {
    registerFieldFunctions("collection", "pages", [
      {
        name: "items",
        fields: [
          { name: "id", access: refuse },
          { name: "price", access: refuse },
        ],
      },
    ]);
    const [first, second] = rowsOf(2);

    expect(
      await refusedOf({ items: [second, first] }, { items: rowsOf(2) })
    ).toEqual({ refused: [], reads: 1 });
    expect(
      await refusedOf(
        { items: [{ ...second, price: 0 }, first] },
        { items: rowsOf(2) }
      )
    ).toEqual({ refused: ["items.price"], reads: 1 });
  });

  it("says which row a field stands in, by its place in the list as it was sent", async () => {
    registerFieldFunctions("collection", "pages", [
      {
        name: "items",
        fields: [
          { name: "price", access: refuse },
          { name: "size", fields: [{ name: "price", access: refuse }] },
        ],
      },
    ]);
    const [first, second] = rowsOf(2);

    expect(
      await placesIn(
        {
          items: [
            null,
            { ...second, price: 7 },
            "text",
            first,
            { price: 8, size: { price: 9 } },
          ],
        },
        { items: rowsOf(2) }
      )
    ).toEqual({
      refused: [
        ["items", 1, "price"],
        ["items", 4, "size", "price"],
        ["items", 4, "price"],
      ],
      reads: 1,
    });
  });

  it("lets a new document leave a refused field in a row empty, and not fill it", async () => {
    registerFieldFunctions("collection", "pages", [
      { name: "items", fields: [{ name: "price", access: refuse }] },
    ]);

    expect(
      await placesIn({ items: [{ price: null }, { price: 1 }] }, "none")
    ).toEqual({ refused: [["items", 1, "price"]], reads: 1 });
  });

  it("asks for nothing the writer is shown where no field refused is sent", async () => {
    registerFieldFunctions("collection", "pages", [
      {
        name: "items",
        fields: [{ name: "note" }, { name: "price", access: refuse }],
      },
    ]);

    expect(
      await refusedOf(
        { items: [{ id: "row-0", note: "sent" }] },
        { items: rowsOf(1) }
      )
    ).toEqual({ refused: [], reads: 0 });
  });
});
