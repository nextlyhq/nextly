/**
 * Which field groups' values a group or a repeater holds, and the refusal of a move within such a
 * field group's definition (`refuseMovesWhereHeld`): who is named, what is refused, and which moves
 * still go ahead.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import type { FieldOwner } from "../../../collections/services/collection-dependents";
import {
  heldFieldGroupPlaces,
  refuseMovesWhereHeld,
} from "../held-field-groups";

type Field = Record<string, unknown>;

const placing = (slug: string): Field => ({
  name: slug,
  type: "component",
  component: slug,
});
const within = (
  type: "group" | "repeater",
  name: string | undefined,
  ...fields: Field[]
): Field => ({ ...(name === undefined ? {} : { name }), type, fields });
const owner = (
  entityType: FieldOwner["entityType"],
  entitySlug: string,
  ...fields: Field[]
): FieldOwner => ({ entityType, entitySlug, fields });

const VIEWS: Field = { name: "views", type: "number" };
const RANK: Field = { name: "rank", type: "number" };
const ROW = [VIEWS, within("group", "meta", RANK)];
const META = [within("group", "meta", RANK, VIEWS)];
const INTO = { from: ["views"], to: ["meta", "views"] };
const HELD = [
  owner("collection", "posts", within("group", "box", placing("card"))),
];

/** What the refusal says of a move of the card's fields, or nothing where it goes ahead. */
function refusal(
  owners: FieldOwner[],
  change: {
    before?: Field[];
    after?: Field[];
    moves?: { from: string[]; to: string[] }[];
    readable?: { owners: FieldOwner[]; complete: boolean };
  } = {}
): string | undefined {
  const { before = ROW, after = META, moves = [INTO], readable } = change;
  try {
    refuseMovesWhereHeld({
      slug: "card",
      before: before as unknown as FieldDefinition[],
      after: after as unknown as FieldDefinition[],
      moves,
      owners,
      ...(readable === undefined ? {} : { readable }),
    });
    return undefined;
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    const { errors } = error.publicData as {
      errors: { code: string; message: string }[];
    };
    expect(errors.map(each => each.code)).toEqual(["FIELD_MOVE_REFUSED"]);
    return errors[0].message;
  }
}

const sentence = (places: string) =>
  `views cannot be moved: the field group card is placed inside a group or repeater in ${places}, whose stored values this move would not carry. This is not available yet.`;

describe("heldFieldGroupPlaces", () => {
  it("finds a group's and a repeater's placements at any depth, in every kind of entity", () => {
    expect(
      heldFieldGroupPlaces(
        [
          ...HELD,
          owner(
            "single",
            "home",
            within("group", "a", within("repeater", "b", placing("card")))
          ),
          owner(
            "fieldGroup",
            "frame",
            within("repeater", "r", placing("card"))
          ),
        ],
        "card"
      )
    ).toEqual([
      { entityType: "collection", entitySlug: "posts" },
      { entityType: "single", entitySlug: "home" },
      { entityType: "fieldGroup", entitySlug: "frame" },
    ]);
  });

  it("finds one held through the field groups that bring it along, with the chain", () => {
    expect(
      heldFieldGroupPlaces(
        [
          owner("fieldGroup", "inner", placing("card")),
          owner("fieldGroup", "outer", placing("inner")),
          owner(
            "collection",
            "posts",
            within("group", "box", placing("outer"))
          ),
        ],
        "card"
      )
    ).toEqual([
      {
        entityType: "collection",
        entitySlug: "posts",
        via: ["outer", "inner"],
      },
    ]);
  });

  it("finds none where every placement is rows of its own table, or the field group is used nowhere", () => {
    expect(
      heldFieldGroupPlaces(
        [
          owner("collection", "posts", placing("card")),
          // A group with no name only lays its fields out: the placement is the entity's own.
          owner("single", "home", within("group", undefined, placing("card"))),
          owner("fieldGroup", "frame", placing("card")),
          owner("collection", "pages", placing("frame")),
          owner(
            "collection",
            "notes",
            within("group", "box", placing("other"))
          ),
        ],
        "card"
      )
    ).toEqual([]);
    expect(heldFieldGroupPlaces([], "card")).toEqual([]);
  });

  it("ends a ring of field groups", () => {
    expect(
      heldFieldGroupPlaces(
        [
          owner("fieldGroup", "card", placing("ring")),
          owner("fieldGroup", "ring", placing("card")),
          ...HELD,
        ],
        "card"
      )
    ).toEqual([{ entityType: "collection", entitySlug: "posts" }]);
  });
});

describe("refuseMovesWhereHeld", () => {
  it("refuses a move, naming every place once", () => {
    expect(
      refusal([
        owner(
          "collection",
          "posts",
          within("group", "box", placing("card")),
          within("repeater", "rows", placing("card"))
        ),
        owner("fieldGroup", "frame", placing("card")),
        owner("single", "home", within("group", "box", placing("frame"))),
      ])
    ).toBe(sentence("the collection posts, the Single home (through frame)"));
  });

  it("calls the field by its label", () => {
    const labelled = { ...VIEWS, label: "View count" };
    expect(
      refusal(HELD, {
        before: [labelled, within("group", "meta", RANK)],
        after: [within("group", "meta", RANK, labelled)],
      })
    ).toMatch(/^View count cannot be moved: /);
  });

  it("goes ahead where no group or repeater holds the field group", () => {
    expect(
      refusal([owner("collection", "posts", placing("card"))])
    ).toBeUndefined();
  });

  it("is decided by every owner, and names only those the reader may read", () => {
    const hidden = owner(
      "collection",
      "secret",
      within("group", "box", placing("card"))
    );
    expect(
      refusal([...HELD, hidden], {
        readable: { owners: HELD, complete: false },
      })
    ).toBe(sentence("the collection posts, and others you may not read"));
    expect(
      refusal([hidden], { readable: { owners: [], complete: false } })
    ).toBe(sentence("places you may not read"));
  });

  it("lets a move keep its path, and looks past it to one that does not", () => {
    const laidOut = [within("group", undefined, VIEWS), ROW[1]];
    const kept = { from: ["views"], to: ["views"] };
    expect(refusal(HELD, { after: laidOut, moves: [kept] })).toBeUndefined();
    const total: Field = { name: "total", type: "number" };
    expect(
      refusal(HELD, {
        before: [VIEWS, total, within("group", "meta", RANK)],
        after: [
          within("group", undefined, VIEWS),
          within("group", "meta", RANK, total),
        ],
        moves: [kept, { from: ["total"], to: ["meta", "total"] }],
      })
    ).toMatch(/^total cannot be moved: /);
  });

  it("refuses a group spelled another way, which is another key of the holder's JSON", () => {
    expect(
      refusal(HELD, {
        before: [within("group", "seoMeta", VIEWS)],
        after: [within("group", "seo_meta", VIEWS)],
        moves: [{ from: ["seoMeta", "views"], to: ["seo_meta", "views"] }],
      })
    ).toBe(sentence("the collection posts"));
  });

  it("leaves to the planner a move it refuses for the definition alone, or that names no field", () => {
    const unique = { ...VIEWS, unique: true };
    expect(
      refusal(HELD, {
        before: [unique, within("group", "meta", RANK)],
        after: [within("group", "meta", RANK, unique)],
      })
    ).toBeUndefined();
    expect(
      refusal(HELD, { moves: [{ from: ["gone"], to: ["meta", "gone"] }] })
    ).toBeUndefined();
  });

  it("refuses a many-to-many, whose ids the field group keeps as a list on its row", () => {
    const tags: Field = {
      name: "tags",
      type: "relationship",
      options: { relationType: "manyToMany", target: "tags" },
    };
    expect(
      refusal(HELD, {
        before: [tags, within("group", "meta", RANK)],
        after: [within("group", "meta", RANK, tags)],
        moves: [{ from: ["tags"], to: ["meta", "tags"] }],
      })
    ).toMatch(/^tags cannot be moved: /);
  });
});
