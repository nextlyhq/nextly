/**
 * Which fields a write drops with the repeater rows and groups holding them:
 * only fields whose type asked to judge its emptying, matched by row id, at
 * any depth, and only where something was held. A container whose stored
 * value can't be read reports each such field as unreadable.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
});
