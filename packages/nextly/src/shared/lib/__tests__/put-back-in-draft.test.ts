import { describe, expect, it } from "vitest";

import { readFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import {
  keepDeniedAtStored,
  type ShapeDefinitions,
  storedProvenance,
} from "../denied-change";
import { takePutBackFromPending } from "../put-back-in-draft";

/** A schema that narrows no field: each holds field groups, of the type an instance names. */
const ANY_SHAPE: ShapeDefinitions = {
  judgesInstances: true,
  oneOfSeveral: () => true,
  holdsGroups: () => true,
  groupOf: (_owner, _path, value) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? readFieldGroupType(value)
      : undefined,
};

type Row = Record<string, unknown>;

/** Nobody but its owner may write `price`, at any depth. */
const applyRules = (document: unknown): Promise<void> => {
  if (Array.isArray(document)) document.forEach(applyRules);
  else if (typeof document === "object" && document !== null) {
    delete (document as Row).price;
    Object.values(document).forEach(applyRules);
  }
  return Promise.resolve();
};

/**
 * A save of `sent` held over `pending`, as a writer the rule refuses makes it: judged against the
 * live rows, given ids as a write gives them, then laid on the waiting change.
 */
async function heldOver(live: Row[], pending: Row[], sent: Row[]) {
  const first = await keepDeniedAtStored({
    definitions: ANY_SHAPE,
    update: { rows: sent },
    stored: { rows: live },
    applyRules,
  });
  const { paths, values } = storedProvenance(
    first.kept,
    first.permitted,
    first.restoredRows
  );
  const draft = {
    rows: (first.kept.rows as Row[]).map((row, at) => ({
      ...row,
      id: row.id ?? `fresh${at}`,
    })),
  };
  const settled = takePutBackFromPending(
    draft,
    { rows: pending },
    { live: { rows: live }, paths, values }
  );
  const { kept } = await keepDeniedAtStored({
    definitions: ANY_SHAPE,
    update: draft,
    stored: { rows: pending },
    applyRules,
    settled,
  });
  return (kept.rows as Row[]).map(({ id, price }) => [id, price]);
}

// Rows saved before rows had ids: live holds none, a change saved since does.
describe("a save held over a change of rows that live holds without ids", () => {
  const live = [{ price: "a" }, { price: "b" }, { price: "c" }];
  const pending = [
    { id: "y", price: "b" },
    { id: "z", price: "by its owner" },
  ];

  it("keeps a row the change took out out", async () => {
    expect(await heldOver(live, pending, pending)).toEqual([
      ["y", "b"],
      ["z", "by its owner"],
    ]);
  });

  it("gives a row added to the change no other row's value", async () => {
    expect(await heldOver(live, pending, [...pending, { id: "e" }])).toEqual([
      ["y", "b"],
      ["z", "by its owner"],
      ["e", undefined],
    ]);
  });

  it("keeps a value in every row sent from live", async () => {
    const rows = await heldOver(live, pending, live);
    expect(rows).toHaveLength(5);
    expect(rows.every(([, price]) => price !== undefined)).toBe(true);
    expect(rows).toContainEqual(["z", "by its owner"]);
  });

  it("keeps them where the change holds none either, by their place", async () => {
    const withoutIds = [{ price: "a" }, { price: "by its owner" }];
    expect(await heldOver(live, withoutIds, withoutIds)).toEqual([
      ["fresh0", "a"],
      ["fresh1", "by its owner"],
    ]);
  });
});

describe("a save held over a change, adding a row without an id beside rows with them", () => {
  it("keeps the added row in the draft, taken for no stored row put back", async () => {
    const live = [{ id: "a", price: "a" }];
    const pending = [{ id: "a", price: "a" }];
    expect(
      await heldOver(live, pending, [{ id: "a" }, { words: "new" }])
    ).toEqual([
      ["a", "a"],
      ["fresh1", undefined],
    ]);
  });
});
