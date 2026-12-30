/**
 * Which fields a write drops with the repeater rows and groups holding them:
 * only fields whose type asked to judge its emptying, matched by row id, at
 * any depth, and only where something was held. A container whose stored
 * value can't be read reports each such field as unreadable.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../../domains/schema/field-types/field-type-registry";
import { droppedFields, watchedContainers } from "../dropped-container-fields";

const body = { name: "body", type: "page" };
const note = { name: "note", type: "text" };
const fields = [
  { name: "title", type: "text" },
  {
    name: "sections",
    type: "repeater",
    fields: [
      body,
      note,
      { name: "inner", type: "repeater", fields: [body] },
      { name: "box", type: "group", fields: [body] },
    ],
  },
  { name: "hero", type: "group", fields: [body] },
  { name: "plain", type: "repeater", fields: [note] },
];

const held = (value: unknown) => ({ kind: "value" as const, value });

beforeEach(() => {
  registerFieldType({
    type: "page",
    storage: "json",
    component: "@acme/page/admin#Page",
    validateEmpty: true,
    validate: () => true,
  });
});

afterEach(() => {
  clearFieldTypes();
});

describe("the containers a write is judged against", () => {
  it("names the containers the write sends that hold a field judging its emptying", () => {
    expect(
      watchedContainers({ sections: [], plain: [], title: "t" }, fields)
    ).toEqual(["sections"]);
    expect(watchedContainers({ title: "t" }, fields)).toEqual([]);
    // Sent as undefined, a container is not written, so nothing is dropped.
    expect(watchedContainers({ sections: undefined }, fields)).toEqual([]);
  });
});

describe("what a write drops", () => {
  const stored = new Map([
    [
      "sections",
      held([
        { id: "r1", body: "one", note: "n", inner: [{ id: "i1", body: "in" }] },
        { id: "r2", body: "two", box: { body: "boxed" } },
        { id: "r3", body: null },
      ]),
    ],
    ["hero", held({ body: "hero" })],
  ]);

  it("reports each row left out, by id, with what its field held", () => {
    const dropped = droppedFields(
      { sections: [{ id: "r2", body: "two", box: { body: "boxed" } }] },
      fields,
      stored
    );
    expect(dropped.map(d => [d.path, d.dropped])).toEqual([
      ["sections[0].body", { readable: true, stored: "one" }],
      ["sections[0].inner[0].body", { readable: true, stored: "in" }],
    ]);
  });

  it("keeps a moved row, and reports a field a kept row leaves out", () => {
    const dropped = droppedFields(
      {
        sections: [
          { id: "r3" },
          { id: "r2", box: { body: "boxed" } },
          { id: "r1", body: "one", inner: [{ id: "i1", body: "in" }] },
        ],
      },
      fields,
      stored
    );
    expect(dropped.map(d => d.path)).toEqual(["sections[1].body"]);
  });

  it("reports a cleared group, and a row of a repeater inside a kept row", () => {
    const dropped = droppedFields(
      {
        hero: null,
        sections: [
          { id: "r1", body: "one", inner: [] },
          { id: "r2", body: "two", box: { body: "boxed" } },
          { id: "r3", body: null },
        ],
      },
      fields,
      stored
    );
    expect(dropped.map(d => d.path)).toEqual([
      "sections[0].inner[0].body",
      "hero.body",
    ]);
  });

  it("reports every field a container could hold, unreadable, where it can't be read", () => {
    const dropped = droppedFields({ hero: {} }, fields, "unreadable");
    expect(dropped).toEqual([
      expect.objectContaining({
        path: "hero.body",
        dropped: { readable: false },
      }),
    ]);
  });

  it("matches a row with no id only by being sent back as it was", () => {
    const noIds = new Map([
      ["hero", held({ body: "h" })],
      ["sections", held([{ body: "x" }])],
    ]);
    expect(droppedFields({ sections: [{ body: "x" }] }, fields, noIds)).toEqual(
      []
    );
    expect(
      droppedFields({ sections: [{ body: "y" }] }, fields, noIds).map(
        d => d.path
      )
    ).toEqual(["sections[0].body"]);
  });

  it("compares a row with no id by every key it was sent with, one named `__proto__` included", () => {
    const withMeta = [
      {
        name: "sections",
        type: "repeater",
        fields: [body, { name: "metadata", type: "json" }],
      },
    ];
    const stored = new Map([
      ["sections", held([{ body: "locked", metadata: {} }])],
    ]);
    // Parsed from JSON text, the key is the object's own, not its prototype:
    // the row differs from the stored one, which its write replaces.
    const metadata = JSON.parse('{"__proto__":{"marker":true}}') as unknown;
    expect(Object.keys(metadata as object)).toEqual(["__proto__"]);
    const dropped = droppedFields(
      { sections: [{ body: "locked", metadata }] },
      withMeta,
      stored
    );
    expect(dropped.map(d => [d.path, d.dropped])).toEqual([
      ["sections[0].body", { readable: true, stored: "locked" }],
    ]);
  });

  it("compares a row with no id by a value that is no plain record as that value, a date by its time", () => {
    const withMeta = [
      {
        name: "sections",
        type: "repeater",
        fields: [body, { name: "metadata", type: "json" }],
      },
    ];
    const stored = new Map([
      ["sections", held([{ body: "locked", metadata: {} }])],
    ]);
    // A date is no empty record: the row differs from the stored one, which
    // its write replaces.
    const sent = (metadata: unknown) =>
      droppedFields(
        { sections: [{ body: "locked", metadata }] },
        withMeta,
        stored
      ).map(d => [d.path, d.dropped]);
    expect(sent(new Date("2026-12-30T00:00:00.000Z"))).toEqual([
      ["sections[0].body", { readable: true, stored: "locked" }],
    ]);
    // Sent back as it was, it is kept.
    expect(sent({})).toEqual([]);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "compares a row with no id by a number its JSON form would turn to null as that number (%s)",
    metadata => {
      const withMeta = [
        {
          name: "sections",
          type: "repeater",
          fields: [body, { name: "metadata", type: "json" }],
        },
      ];
      const stored = new Map([
        ["sections", held([{ body: "locked", metadata: null }])],
      ]);
      const sent = (value: unknown) =>
        droppedFields(
          { sections: [{ body: "locked", metadata: value }] },
          withMeta,
          stored
        ).map(d => [d.path, d.dropped]);
      // The write compares the number itself, which is no null: it replaces
      // the stored row, so the row's locked text is judged dropped.
      expect(sent(metadata)).toEqual([
        ["sections[0].body", { readable: true, stored: "locked" }],
      ]);
      // Sent back as it was, it is kept.
      expect(sent(null)).toEqual([]);
    }
  );
});

describe("what a write drops, as its write pairs rows", () => {
  const rows = new Map([
    [
      "sections",
      held([
        { id: "r1", body: "one" },
        { id: "r2", body: "null" },
      ]),
    ],
  ]);

  it("keeps an unchanged row sent back at its place without its id, as the write keeps it", () => {
    expect(
      droppedFields(
        { sections: [{ body: "one" }, { id: "r2", body: "null" }] },
        fields,
        rows
      )
    ).toEqual([]);
  });

  it("copies what the write sends as storage keeps it, a function on a row left out", () => {
    const sent = {
      sections: [
        {
          id: "r2",
          body: "null",
          helper() {
            return "built by a hook";
          },
        },
      ],
    };
    expect(droppedFields(sent, fields, rows).map(d => d.path)).toEqual([
      "sections[0].body",
    ]);
  });

  it("reports a row without an id that a function on it keeps the write from pairing", () => {
    // The function makes the write's comparison fail and mint a fresh id, so
    // the stored row's id goes with its row: dropped here, as the write drops
    // it, not kept. The stored row beside it is sent nothing, and is dropped.
    const sent = {
      sections: [
        {
          body: "one",
          helper() {
            return "built by a hook";
          },
        },
      ],
    };
    expect(droppedFields(sent, fields, rows).map(d => d.path)).toEqual([
      "sections[0].body",
      "sections[1].body",
    ]);
  });

  it("gives each row sent back to one stored row, rows with an id first", () => {
    // Two rows with no id, alike: the one sent back keeps one of them.
    const twins = new Map([["sections", held([{ body: "x" }, { body: "x" }])]]);
    expect(
      droppedFields({ sections: [{ body: "x" }] }, fields, twins).map(
        d => d.path
      )
    ).toEqual(["sections[1].body"]);
    // A row with no id before one with an id, alike apart from it: the row
    // the id names keeps its own, and the one with no id is dropped.
    const mixed = new Map([
      ["sections", held([{ body: "x" }, { id: "r9", body: "x" }])],
    ]);
    expect(
      droppedFields({ sections: [{ id: "r9", body: "x" }] }, fields, mixed).map(
        d => [d.path, d.origin]
      )
    ).toEqual([["sections[0].body", "sections[0].body"]]);
  });

  it("gives the sent rows their ids against the write's own language, read in another", () => {
    // The row is sent back unchanged in English, without its id; German holds
    // other text in it. Paired against German alone it reads as a new row.
    const english = new Map([["sections", held([{ id: "r1", body: "en" }])]]);
    const german = new Map([["sections", held([{ id: "r1", body: "de" }])]]);
    const sent = { sections: [{ body: "en" }] };
    expect(droppedFields(sent, fields, german, undefined, english)).toEqual([]);
    expect(droppedFields(sent, fields, german).map(d => d.structural)).toEqual([
      true,
    ]);
  });

  it("pairs a row whose id no text keeps as its write does, refusing nothing of it", () => {
    // A restored version's row, under a legacy id holding a control
    // character, whose row has since gone: the restore keeps that id, and a
    // write that may not is refused by its own walk. Here the row is new, and
    // the stored rows it does not name are dropped.
    const legacy = { sections: [{ id: "old\u0001row", body: "back" }] };
    expect(droppedFields(legacy, fields, rows).map(d => d.path)).toEqual([
      "sections[0].body",
      "sections[1].body",
    ]);
  });

  it("hands a dropped leaf on as stored, text that reads as JSON included", () => {
    const dropped = droppedFields(
      { sections: [{ id: "r1", body: "one" }] },
      fields,
      rows
    );
    expect(dropped.map(d => [d.path, d.dropped])).toEqual([
      ["sections[1].body", { readable: true, stored: "null" }],
    ]);
  });
});

describe("what a write drops inside a component held in a row", () => {
  const card = [
    { name: "body", type: "page" },
    { name: "caption", type: "text" },
  ];
  const withCards = [
    {
      name: "sections",
      type: "repeater",
      fields: [{ name: "card", type: "component", component: "card" }],
    },
  ];
  const components = (slug: string) => (slug === "card" ? card : undefined);
  const stored = new Map([
    [
      "sections",
      held([
        { id: "r1", card: { body: "in a card", caption: "c" } },
        { id: "r2", card: { body: "kept", caption: "k" } },
      ]),
    ],
  ]);

  it("is read only where components are resolved", () => {
    expect(watchedContainers({ sections: [] }, withCards)).toEqual([]);
    expect(watchedContainers({ sections: [] }, withCards, components)).toEqual([
      "sections",
    ]);
  });

  it("reports the field of a component in a dropped row", () => {
    const dropped = droppedFields(
      { sections: [{ id: "r2", card: { body: "kept", caption: "k" } }] },
      withCards,
      stored,
      components
    );
    expect(dropped.map(d => d.path)).toEqual(["sections[0].card.body"]);
  });

  it("reports a component in a kept row written without the field", () => {
    const dropped = droppedFields(
      {
        sections: [
          { id: "r1", card: { caption: "c" } },
          { id: "r2", card: { body: "kept", caption: "k" } },
        ],
      },
      withCards,
      stored,
      components
    );
    expect(dropped.map(d => d.path)).toEqual(["sections[0].card.body"]);
  });
});

describe("what a write drops inside a zone of one instance held in a row", () => {
  const card = [
    { name: "body", type: "page" },
    { name: "caption", type: "text" },
  ];
  const withBlock = [
    {
      name: "sections",
      type: "repeater",
      fields: [
        {
          name: "block",
          type: "component",
          components: ["card", "quote"],
        },
      ],
    },
  ];
  const components = (slug: string) =>
    slug === "card" || slug === "quote" ? card : undefined;
  const typed = (instance: Record<string, unknown>) => {
    writeFieldGroupType(instance, "card");
    return instance;
  };
  const aCard = (body: string) => typed({ body, caption: "c" });
  // Read back as one instance: a value its stored read gives whole.
  const stored = new Map([
    ["sections", held([{ id: "r1", block: aCard("locked") }])],
  ]);

  it("keeps the instance sent back unchanged in a list of one, as its write stores it", () => {
    const dropped = droppedFields(
      { sections: [{ id: "r1", block: [aCard("locked")] }] },
      withBlock,
      stored,
      components
    );
    expect(dropped).toEqual([]);
  });

  it("still reports the instance taken by an empty list, or its field left out", () => {
    const emptied = droppedFields(
      { sections: [{ id: "r1", block: [] }] },
      withBlock,
      stored,
      components
    );
    expect(emptied.map(d => d.path)).toEqual(["sections[0].block.body"]);
    const leftOut = droppedFields(
      {
        sections: [
          {
            id: "r1",
            block: [typed({ caption: "c" })],
          },
        ],
      },
      withBlock,
      stored,
      components
    );
    expect(leftOut.map(d => d.path)).toEqual(["sections[0].block.body"]);
  });
});
