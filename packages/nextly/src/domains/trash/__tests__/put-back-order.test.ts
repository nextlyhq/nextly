/**
 * The order a group deleted together is put back in: the deleted entry and the entries a
 * cascade took, each after the entries its required relations name, otherwise in the order
 * given; and, where required relations name each other, the entries no order can place.
 *
 * What would separate a sound order from a broken one: the given order kept where a required
 * relation names an entry given later (its insert would fail the relation's foreign key), an
 * optional relation reordering what needs no reordering, the deleted entry kept first though it
 * requires a member, and a cycle put back in some order anyway rather than answered.
 *
 * @module domains/trash/__tests__/put-back-order.test
 */
import { describe, expect, it } from "vitest";

import { keepRow } from "../kept-values";
import {
  putBackOrder,
  requiredTargets,
  type PutBackNode,
} from "../put-back-order";
import {
  requiredFieldsOf,
  targetKey,
  type RelationColumns,
} from "../restore-relations";

const AUTHORS = "authors";
/** Ids compared as written, as PostgreSQL and SQLite compare them. */
const AS_WRITTEN = (id: string) => id;
const REVIEWS = "reviews";
const CHAPTERS = "chapters";

/** Each collection's relation field and its target: an author's favourite chapter; a review's chapter; a chapter's next. */
const RELATIONS: Record<string, [string, string]> = {
  [AUTHORS]: ["favourite", CHAPTERS],
  [REVIEWS]: ["aboutChapter", CHAPTERS],
  [CHAPTERS]: ["next", CHAPTERS],
};

/** `slug`'s relation column, required where `required` names it. */
function columnsOf(slug: string, required: string[]): RelationColumns {
  const [field, target] = RELATIONS[slug];
  return new Map([
    [
      `dc_${slug}`,
      new Map([
        [field, { field, slug: target, required: required.includes(field) }],
      ]),
    ],
  ]);
}

/** An entry of `slug` whose own row holds `row`, and whose `required` fields must hold a value. */
function node(
  slug: string,
  id: string,
  row: Record<string, string>,
  required: string[] = []
): PutBackNode<string> {
  const table = `dc_${slug}`;
  return {
    item: id,
    key: targetKey(slug, id, AS_WRITTEN),
    needs: requiredTargets(
      { table, rows: [keepRow({ id, ...row })] },
      columnsOf(slug, required),
      AS_WRITTEN
    ),
  };
}

const order = (nodes: PutBackNode<string>[]) => {
  const placed = putBackOrder(nodes);
  return "order" in placed ? placed.order : { cycle: placed.cycle };
};

describe("putBackOrder", () => {
  it("puts an entry after one given later that its required relation names", () => {
    expect(
      order([
        node(REVIEWS, "r1", { aboutChapter: "c1" }, ["aboutChapter"]),
        node(CHAPTERS, "c1", {}),
      ])
    ).toEqual(["c1", "r1"]);
  });

  it("puts the deleted entry after a member its required relation names, and first otherwise", () => {
    expect(
      order([
        node(AUTHORS, "a1", { favourite: "c1" }, ["favourite"]),
        node(CHAPTERS, "c1", {}),
      ])
    ).toEqual(["c1", "a1"]);
    expect(
      order([
        node(AUTHORS, "a1", { favourite: "c1" }),
        node(CHAPTERS, "c1", {}),
      ])
    ).toEqual(["a1", "c1"]);
  });

  it("keeps the order given where a relation that may be empty names a later entry", () => {
    expect(
      order([
        node(REVIEWS, "r1", { aboutChapter: "c1" }),
        node(CHAPTERS, "c1", {}),
      ])
    ).toEqual(["r1", "c1"]);
  });

  it("keeps the order given for entries with no relation between them", () => {
    expect(
      order([
        node(CHAPTERS, "c1", {}),
        node(CHAPTERS, "c2", {}),
        node(CHAPTERS, "c3", {}),
      ])
    ).toEqual(["c1", "c2", "c3"]);
  });

  it("answers the entries whose required relations name each other, placing none of them", () => {
    expect(
      order([
        node(AUTHORS, "a1", {}),
        node(CHAPTERS, "c1", { next: "c2" }, ["next"]),
        node(CHAPTERS, "c2", { next: "c1" }, ["next"]),
      ])
    ).toEqual({ cycle: ["c1", "c2"] });
  });

  it("asks nothing of a required relation to an entry outside the group, or to the entry itself", () => {
    expect(
      order([
        node(REVIEWS, "r1", { aboutChapter: "elsewhere" }, ["aboutChapter"]),
        node(CHAPTERS, "c1", { next: "c1" }, ["next"]),
      ])
    ).toEqual(["r1", "c1"]);
  });
});

describe("requiredFieldsOf", () => {
  it("counts a required field inside a group with no name, which the row stores, and not one inside a named group", () => {
    const fields = [
      { name: "title", type: "text", required: true },
      { name: "note", type: "text" },
      {
        type: "group",
        fields: [{ name: "owner", type: "relationship", required: true }],
      },
      {
        name: "details",
        type: "group",
        fields: [{ name: "inner", type: "text", required: true }],
      },
    ];
    expect([...requiredFieldsOf(fields)]).toEqual(["title", "owner"]);
  });
});

describe("putBackOrder, with ids compared without case (MySQL)", () => {
  it("orders by a required relation that holds another spelling of a member's id", () => {
    const fold = (id: string) => id.toLowerCase();
    const review: PutBackNode<string> = {
      item: "r1",
      key: targetKey(REVIEWS, "r1", fold),
      needs: requiredTargets(
        {
          table: `dc_${REVIEWS}`,
          rows: [keepRow({ id: "r1", aboutChapter: "C1" })],
        },
        columnsOf(REVIEWS, ["aboutChapter"]),
        fold
      ),
    };
    const chapter: PutBackNode<string> = {
      item: "c1",
      key: targetKey(CHAPTERS, "c1", fold),
      needs: [],
    };
    expect(order([review, chapter])).toEqual(["c1", "r1"]);
  });
});
