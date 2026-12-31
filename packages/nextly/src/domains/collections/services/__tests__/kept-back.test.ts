/**
 * What an update is told it kept back of a list, by the one pairing of its rows: a stored row is
 * claimed once, and every row past that is new.
 */
import { describe, expect, it } from "vitest";

import { askKeptBack, tellingKeptBack } from "../kept-back";

type Row = Record<string, unknown>;

/**
 * Update a list from `shown` to `sent` where nobody may set a price: the rules leave `left` of it,
 * with the values and rows at `storedPaths` the entry's own.
 */
async function update(list: {
  shown: Row[];
  sent: Row[];
  left: Row[];
  storedPaths?: string[];
}): Promise<readonly string[]> {
  const context = {};
  const keptBack = askKeptBack(context, {
    field: "items",
    shown: { items: list.shown },
    required: new Set(["items.price"]),
  });
  const data: Row = { items: list.sent };
  await tellingKeptBack(context, data, () => {
    data.items = list.left;
    return Promise.resolve({ storedPaths: new Set(list.storedPaths) });
  });
  return keptBack();
}

const A = { id: "a", label: "A", price: "1" };

describe("what an update kept back of a list", () => {
  it("refuses a row repeating a stored row's id, which is new, where it loses a value it needs", async () => {
    await expect(
      update({
        shown: [A],
        sent: [A, { id: "a", label: "Copy", price: "1" }],
        left: [A, { id: "a", label: "Copy" }],
        storedPaths: ["items[0].price"],
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      publicMessage:
        "You may not change items.price, and a new row needs it. Nothing was saved.",
    });
  });

  it("takes rows repeating an id for the stored rows that carry it, each once", async () => {
    const twin = { ...A, price: "2" };
    const sent = [
      { ...A, label: "First" },
      { ...twin, label: "Second" },
    ];
    await expect(
      update({
        shown: [A, twin],
        sent,
        left: sent,
        storedPaths: ["items[0].price", "items[1].price"],
      })
    ).resolves.toEqual([]);
  });

  it("pairs by place where no stored row has an id, whatever ids are sent", async () => {
    await expect(
      update({
        shown: [{ label: "A" }],
        sent: [{ id: "new", label: "B", price: "2" }],
        left: [{ id: "new", label: "B" }],
      })
    ).resolves.toEqual(["items"]);
  });

  it("reads a row put back as its writer is shown it, so nothing else left is told", async () => {
    await expect(
      update({
        shown: [A],
        sent: [],
        left: [{ ...A, secret: "not shown" }],
        storedPaths: ["items[0]"],
      })
    ).rejects.toMatchObject({
      publicMessage:
        "You may not change items, and nothing else was left to save. Nothing was saved.",
    });
  });
});
