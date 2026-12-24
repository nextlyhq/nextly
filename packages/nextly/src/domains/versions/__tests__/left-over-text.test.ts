/**
 * Where the shared part of a pending change still holds text an earlier release left there
 * (`left-over-text`), whichever form the part holds its values in.
 *
 * The split that stores a shared part reads a value held as JSON text, at every step. A search that
 * took the same text for a value without places would pass over what the split left in it, and the
 * assembly, which reads it too, would show it to every language.
 */
import { describe, expect, it } from "vitest";

import {
  assembleSharedStructure,
  componentStructureShape,
  sharedStructureShape,
  splitSharedStructure,
  type SharedStructureShape,
  type StructuredField,
} from "../../i18n/shared-structure";
import {
  keepingLeftOver,
  leftOverFields,
  leftOverText,
  withoutLeftOver,
} from "../left-over-text";

type Doc = Record<string, unknown>;

// Fields as their config declares them, the components they offer among their keys.
const lead = { name: "lead", type: "component", components: ["hero", "quote"] };
const fieldsOf = (slug: string): StructuredField[] | undefined =>
  ({
    hero: [
      { name: "heading", type: "text" },
      { name: "size", type: "number" },
      {
        name: "link",
        type: "group",
        fields: [{ name: "label", type: "text" }],
      },
    ],
    quote: [{ name: "words", type: "text" }],
    card: [{ name: "note", type: "text" }, lead],
  })[slug];

const hero = (link: unknown = { label: "left" }) => ({
  id: "i1",
  _componentType: "hero",
  heading: "left",
  size: 2,
  link,
});
const json = JSON.stringify;

/** A field by the place its instance sits in, holding `instance` there. */
const PLACES: [string, StructuredField, (instance: unknown) => unknown][] = [
  ["at the top", lead, instance => instance],
  [
    "in a field group",
    { name: "at", type: "component", component: "card" } as StructuredField,
    instance => ({ id: "c1", lead: instance }),
  ],
  [
    "in a group",
    { name: "at", type: "group", fields: [lead] },
    instance => ({ lead: instance }),
  ],
  [
    "in a repeater's row",
    { name: "at", type: "repeater", fields: [lead] },
    instance => [{ id: "r1", lead: instance }],
  ],
];
const FORMS: [string, unknown][] = [
  ["as values", [hero()]],
  ["an instance as JSON text", json(hero())],
  ["a list of it as JSON text", json([hero()])],
  ["a group inside it as JSON text", [hero(json({ label: "left" }))]],
];
const CASES = PLACES.flatMap(([place, field, holding]) =>
  FORMS.map(
    ([form, instance]) => [place, form, field, holding(instance)] as const
  )
);

const shapeOf = (field: StructuredField): SharedStructureShape =>
  (field.type === "component"
    ? componentStructureShape(field, fieldsOf)
    : sharedStructureShape(field, fieldsOf))!;

describe("text left in a shared part", () => {
  it.each(CASES)(
    "is found and taken out %s, %s",
    (_place, _form, field, value) => {
      const shape = shapeOf(field);
      const structured = new Map([["at", shape]]);
      expect(leftOverFields({ at: value }, structured)).toEqual(["at"]);

      const { at } = withoutLeftOver({ at: value }, structured);
      expect(json(at)).not.toContain("left");
      // What text was taken from comes back as values, down to where it was: the split reads them
      // as they are, with no text in them, and the assembly shows a language none of it.
      expect(splitSharedStructure(at, shape).structure).toEqual(at);
      expect(typeof at).toBe("object");
      expect(json(at)).toContain('"size":2');
      expect(json(assembleSharedStructure(at, [{}], shape))).not.toContain(
        "left"
      );
    }
  );

  it.each(CASES)(
    "keeps a language waiting without its own %s, %s",
    async (_place, _form, field, value) => {
      const shared = { locale: null, snapshot: { at: value } };
      const waiting = { locale: "en", snapshot: { title: "New" } };
      expect(
        await leftOverText(shared, {
          keys: { structured: new Map([["at", shapeOf(field)]]) },
          parts: () => Promise.resolve([shared, waiting]),
          liveIn: () => Promise.resolve({}),
        })
      ).toEqual([{ field: "at", locale: "en" }]);
    }
  );

  // Live already only where the same instance holds it: another one with the same words has text
  // of its own, and the waiting change's would not go live in it. One the part holds under no id,
  // an empty one included, is the instance at its place, as a save takes it.
  it.each(
    PLACES.flatMap(([place, field, holding]) =>
      [
        ["in another instance", "i1", "i2", [{ field: "at", locale: "en" }]],
        ["in the same instance", "i1", "i1", []],
        ["in the instance held under no id", undefined, "i2", []],
        ["in the instance held under an empty id", "", "i2", []],
      ].map(
        ([where, held, id, kept]) =>
          [place, where, field, holding, held, id, kept] as const
      )
    )
  )(
    "keeps a language waiting %s, with its text live %s",
    async (_place, _where, field, holding, held, id, kept) => {
      const { id: _id, ...instance } = hero();
      const sent = held === undefined ? instance : { ...instance, id: held };
      const shared = { locale: null, snapshot: { at: holding([sent]) } };
      const waiting = { locale: "en", snapshot: { title: "New" } };
      const live = { at: holding([{ ...hero(), id }]) };
      expect(
        await leftOverText(shared, {
          keys: { structured: new Map([["at", shapeOf(field)]]) },
          parts: () => Promise.resolve([shared, waiting]),
          liveIn: () => Promise.resolve(live),
        })
      ).toEqual(kept);
    }
  );

  it.each(CASES)(
    "stays for that language when another one saves %s, %s",
    (_place, _form, field, value) => {
      const structured = new Map([["at", shapeOf(field)]]);
      const parts = [
        { locale: null, snapshot: { at: value } },
        { locale: "en", snapshot: {} },
      ];
      const next = withoutLeftOver({ at: value }, structured);
      const kept = keepingLeftOver(next, { locale: "de", parts }, structured);
      expect(json(kept.at)).toContain('"heading":"left"');
      expect(json(kept.at)).toContain('"label":"left"');
    }
  );
});

describe("a shared part without any", () => {
  const bare: Doc = { id: "i1", _componentType: "hero", size: 2, link: {} };

  it.each(
    PLACES.flatMap(([place, field, holding]) =>
      [
        ["as values", holding([bare])],
        ["as JSON text", json(holding([bare]))],
        ["with the instance as JSON text", holding(json(bare))],
      ].map(([form, value]) => [place, form, field, value] as const)
    )
  )("comes back exactly as it came %s, %s", (_place, _form, field, value) => {
    const structured = new Map([["at", shapeOf(field)]]);
    const shared = { at: value };
    expect(leftOverFields(shared, structured)).toEqual([]);
    expect(withoutLeftOver(shared, structured).at).toBe(value);
    const parts = [
      { locale: null, snapshot: shared },
      { locale: "en", snapshot: {} },
    ];
    expect(
      keepingLeftOver(shared, { locale: "de", parts }, structured).at
    ).toBe(value);
  });

  it("keeps a text that only looks like a value", () => {
    const structured = new Map([["at", shapeOf(lead)]]);
    expect(withoutLeftOver({ at: "{left" }, structured).at).toBe("{left");
    expect(leftOverFields({ at: "{left" }, structured)).toEqual([]);
  });
});

describe("a language whose held text is of another field group", () => {
  const I = "1f0c2b5e-0000-4000-8000-0000000000aa";
  const D = "1f0c2b5e-0000-4000-8000-0000000000bb";
  const block = { ...lead, name: "at" } as StructuredField;
  // A list is searched where a block holds it: on its own its rows name their field groups.
  const deck = {
    name: "at",
    type: "component",
    components: ["deck", "quote"],
  } as StructuredField;
  const decksFields = (slug: string) =>
    slug === "deck"
      ? [{ ...lead, name: "cards", repeatable: true } as StructuredField]
      : fieldsOf(slug);
  const left = { ...hero(null), id: I };
  it.each([
    ["one block", block, left, (entry: Doc) => ({ [I]: entry })],
    [
      "a list in one",
      deck,
      { id: D, _componentType: "deck", cards: [left] },
      (entry: Doc) => ({
        [D]: { _componentType: "deck", cards: { [I]: entry } },
      }),
    ],
  ])(
    "waits without text of its own where the shared part holds some: %s",
    async (_what, field, value, held) => {
      const shape = componentStructureShape(field, decksFields)!;
      const structured = new Map([["at", shape]]);
      const shared = { locale: null, snapshot: { at: value } };
      const holding = (entry: Doc) => ({
        locale: "fr",
        snapshot: { at: held(entry) },
      });
      const waitingWith = (entry: Doc) =>
        leftOverText(shared, {
          keys: { structured },
          parts: () => Promise.resolve([shared, holding(entry)]),
          liveIn: () => Promise.resolve({}),
        });
      expect(
        await waitingWith({ _componentType: "quote", words: "mots" })
      ).toEqual([{ field: "at", locale: "fr" }]);
      // Its own, a cleared one included, keeps nothing back.
      for (const heading of ["titre", ""]) {
        expect(await waitingWith({ _componentType: "hero", heading })).toEqual(
          []
        );
      }
      // The text left stays for it through another language's save.
      const next = withoutLeftOver({ at: value }, structured);
      const kept = keepingLeftOver(
        next,
        {
          locale: "en",
          parts: [shared, holding({ _componentType: "quote", words: "mots" })],
        },
        structured
      );
      expect(json(next)).not.toContain('"heading":"left"');
      expect(json(kept)).toContain('"heading":"left"');
    }
  );
});
