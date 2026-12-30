/**
 * The document a publish checks takes the defaults of each field-group instance its save writes
 * as a new row, and only those (`withNewRowDefaults`).
 *
 * The check judges each instance as its row stores it. A new row is written with its field
 * group's defaults, so without them a required field with a default refused an instance the save
 * would complete. A stored row is judged as it is kept: a default never stands in for what it holds.
 * New and stored are told apart by the save's own rule, against the live document.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import {
  withDefaultsForReviewer,
  withNewRowDefaults,
} from "../field-group-write-access";

afterEach(() => {
  clearFieldFunctions();
});

function fields(...defs: Record<string, unknown>[]): FieldConfig[] {
  return defs as unknown as FieldConfig[];
}

const card = fields(
  { name: "words", type: "text" },
  { name: "kind", type: "text", required: true, defaultValue: "plain" }
);
const fieldGroupFields = new Map<string, readonly FieldConfig[]>([
  ["card", card],
  ["panel", fields({ name: "words", type: "text" })],
]);
const documentFields = fields(
  { name: "lead", type: "component", components: ["card", "panel"] },
  { name: "one", type: "component", component: "card" },
  { name: "cards", type: "component", component: "card", repeatable: true }
);
const filled = (
  document: Record<string, unknown>,
  stored: Record<string, unknown>
) =>
  withNewRowDefaults({
    document,
    stored: () => Promise.resolve(stored),
    fields: documentFields,
    fieldGroupFields,
  });
const stored = {
  lead: { id: "a", _componentType: "card", words: "first", kind: "bold" },
  one: { id: "b", words: "first", kind: "bold" },
  cards: [{ id: "c", words: "first", kind: "bold" }],
};

describe("withNewRowDefaults", () => {
  it("fills a new instance's defaults where none is live", async () => {
    const document = await filled(
      {
        lead: { _componentType: "card", words: "new" },
        one: { words: "new" },
        cards: [{ words: "new" }],
      },
      {}
    );
    expect(document).toMatchObject({
      lead: { kind: "plain" },
      one: { kind: "plain" },
      cards: [{ kind: "plain" }],
    });
  });

  it("fills an instance put in place of the live one, and a row a list adds", async () => {
    const document = await filled(
      {
        lead: { id: "z", _componentType: "card", words: "new" },
        cards: [stored.cards[0], { id: "y", words: "new" }],
      },
      stored
    );
    expect((document.lead as Record<string, unknown>).kind).toBe("plain");
    expect(document.cards).toEqual([
      stored.cards[0],
      { id: "y", words: "new", kind: "plain" },
    ]);
  });

  it("leaves a stored instance as it is kept, its emptied or absent values included", async () => {
    const document = {
      // Without its id, of the stored one's kind: the stored instance.
      lead: { _componentType: "card", words: "changed" },
      // Of one field group, under any id: its one instance.
      one: { id: "other", kind: null },
      cards: [{ id: "c", words: "changed" }],
    };
    expect(await filled(document, stored)).toEqual(document);
  });

  it("reads nothing stored where no field group declares a default", async () => {
    let reads = 0;
    const document = { lead: { _componentType: "panel", words: "new" } };
    const answer = await withNewRowDefaults({
      document,
      stored: () => {
        reads += 1;
        return Promise.resolve({});
      },
      fields: fields({
        name: "lead",
        type: "component",
        components: ["panel"],
      }),
      fieldGroupFields: new Map([["panel", fieldGroupFields.get("panel")!]]),
    });
    expect(answer).toBe(document);
    expect(reads).toBe(0);
  });

  it("fills a function default declared on a child of a group, which only the config holds", async () => {
    // A function cannot be stored: the stored definition declares the child without its default.
    registerFieldFunctions("fieldGroup", "deep", [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "kind", type: "text", defaultValue: () => "plain" }],
      },
    ] as never);
    let reads = 0;
    const answer = await withNewRowDefaults({
      document: { lead: { _componentType: "deep", meta: {} } },
      stored: () => {
        reads += 1;
        return Promise.resolve({});
      },
      fields: fields({ name: "lead", type: "component", components: ["deep"] }),
      fieldGroupFields: new Map([
        [
          "deep",
          fields({
            name: "meta",
            type: "group",
            fields: [{ name: "kind", type: "text", required: true }],
          }),
        ],
      ]),
    });
    expect(reads).toBe(1);
    expect(answer).toEqual({
      lead: { _componentType: "deep", meta: { kind: "plain" } },
    });
  });

  // The shared part going live alone holds a new row's translated values as `null`, which its
  // write leaves unset for a default to fill: so does the judgement. A shared value held `null`,
  // and a translated one with no default, stay `null`.
  it("fills a new row's translated null where its field has a default, and only that", async () => {
    const badge = fields(
      { name: "words", type: "text" },
      { name: "kind", type: "text", required: true, defaultValue: "plain" },
      { name: "tone", type: "text", defaultValue: "calm" }
    );
    const document = await withNewRowDefaults({
      document: {
        one: { id: "n", words: null, kind: null, tone: null },
      },
      stored: () => Promise.resolve({}),
      fields: fields({ name: "one", type: "component", component: "badge" }),
      fieldGroupFields: new Map([["badge", badge]]),
      // `tone` is shared: kept on the row every language reads.
      translatedOf: () => Promise.resolve(new Set(["words", "kind"])),
    });
    expect(document.one).toEqual({
      id: "n",
      words: null,
      kind: "plain",
      tone: null,
    });
  });

  it("leaves the document it is given as it was", async () => {
    const document = { lead: { _componentType: "card", words: "new" } };
    await filled(document, {});
    expect(document).toEqual({
      lead: { _componentType: "card", words: "new" },
    });
  });
});

describe("withDefaultsForReviewer", () => {
  it.each([
    ["a constant", { defaultValue: "secret" }],
    ["none", {}],
  ])(
    "shows the defaults of a new row and no password, declared with %s",
    async (_name, declared) => {
      const inDoor = fields(
        { name: "words", type: "text" },
        { name: "kind", type: "text", defaultValue: "plain" },
        { name: "code", type: "password", ...declared }
      );
      const door = { name: "doors", type: "component", component: "door" };
      const shown = await withDefaultsForReviewer({
        document: {
          doors: [{ words: "front" }, { words: "back", code: "typed" }],
          house: { doors: [{ words: "inner" }] },
        },
        stored: () => Promise.resolve({}),
        fields: fields(
          { ...door, repeatable: true },
          { name: "house", type: "component", component: "house" }
        ),
        fieldGroupFields: new Map<string, readonly FieldConfig[]>([
          ["door", inDoor],
          ["house", fields({ ...door, repeatable: true })],
        ]),
      });

      expect(shown).toEqual({
        doors: [
          { words: "front", kind: "plain" },
          { words: "back", kind: "plain" },
        ],
        house: { doors: [{ words: "inner", kind: "plain" }] },
      });
    }
  );
});
