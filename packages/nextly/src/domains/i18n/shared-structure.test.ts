/**
 * A repeater or a group keeps one structure in every language: its rows, their order and their
 * shared values are stored once, and each language's translatable values inside it are kept
 * apart, keyed by row id (a group's by field name). These are the pure steps: which values inside
 * are translatable, splitting a written value into the structure and one language's overlay,
 * assembling a read from the structure and the overlays of a fallback chain, and pruning the
 * overlay entries of rows the structure no longer has.
 *
 * The plausible broken implementations each test rejects: matching overlay entries by position,
 * so a reorder hands one row's text to another; a fallback that takes a whole row from another
 * language instead of one field; a removed row's entry read back or left behind; and a second
 * list of translatable types beside the rule top-level fields are classified by.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../shared/lib/field-level-registry";

import {
  heldOverlayOf,
  heldOverlayOn,
  heldOverlayWhole,
  withHeldElsewhere,
} from "./held-text";
import {
  assembleSharedStructure,
  componentFieldsChangingTranslation,
  componentStructureShape,
  fieldsTurningTranslatedInside,
  holdsUnkeyedText,
  keepsTranslationsInside,
  overlayOver,
  pruneOverlay,
  sharedStructureShape,
  splitSharedStructure,
  type SharedStructureShape,
  type StructuredField,
  UNPLACED,
  writesWhereNoGroupIs,
} from "./shared-structure";

const SLIDES = {
  name: "slides",
  type: "repeater",
  fields: [
    { name: "caption", type: "text" },
    { name: "alt", type: "textarea" },
    { name: "rank", type: "number" },
    { name: "code", type: "text", localized: false },
    { name: "label", type: "select", localized: true },
    {
      name: "points",
      type: "repeater",
      fields: [
        { name: "body", type: "richText" },
        { name: "score", type: "number" },
      ],
    },
  ],
};

const SEO = {
  name: "seo",
  type: "group",
  fields: [
    { name: "headline", type: "text" },
    { name: "weight", type: "number" },
  ],
};

const slidesShape = () => {
  const shape = sharedStructureShape(SLIDES);
  if (!shape) throw new Error("the slides repeater translates values inside");
  return shape;
};

describe("sharedStructureShape", () => {
  it("classifies the fields inside as top-level fields are classified, at every depth", () => {
    expect(slidesShape()).toEqual({
      kind: "repeater",
      texts: ["caption", "alt", "label"],
      inner: {
        points: { kind: "repeater", texts: ["body"], inner: {} },
      },
    });
    expect(sharedStructureShape(SEO)).toEqual({
      kind: "group",
      texts: ["headline"],
      inner: {},
    });
  });

  it("reads the fields of a group with no name as fields of the level that holds it", () => {
    expect(
      sharedStructureShape({
        name: "cards",
        type: "repeater",
        fields: [
          {
            type: "group",
            fields: [{ name: "title", type: "text" }],
          },
        ],
      })
    ).toEqual({ kind: "repeater", texts: ["title"], inner: {} });
  });

  it("is null for a container with nothing translatable inside, or one translated whole", () => {
    expect(
      sharedStructureShape({
        name: "prices",
        type: "repeater",
        fields: [
          { name: "amount", type: "number" },
          { name: "secret", type: "password", localized: true },
          { name: "sku", type: "text", localized: false },
        ],
      })
    ).toBeNull();
    expect(sharedStructureShape({ ...SLIDES, localized: true })).toBeNull();
    expect(sharedStructureShape({ name: "title", type: "text" })).toBeNull();
  });
});

describe("splitSharedStructure", () => {
  it("keeps ids, order and shared values on the structure and keys translatable values by row id", () => {
    const { structure, overlay } = splitSharedStructure(
      [
        {
          id: "r1",
          caption: "first",
          alt: "a1",
          rank: 1,
          code: "c1",
          label: "big",
          points: [{ id: "p1", body: "<p>one</p>", score: 7 }],
        },
        { id: "r2", caption: "second", rank: 2 },
      ],
      slidesShape()
    );
    expect(structure).toEqual([
      { id: "r1", rank: 1, code: "c1", points: [{ id: "p1", score: 7 }] },
      { id: "r2", rank: 2 },
    ]);
    expect(overlay).toEqual({
      r1: {
        caption: "first",
        alt: "a1",
        label: "big",
        points: { p1: { body: "<p>one</p>" } },
      },
      r2: { caption: "second" },
    });
  });

  it("keys a group's translatable values by field name", () => {
    const shape = sharedStructureShape(SEO)!;
    expect(
      splitSharedStructure({ headline: "Read me", weight: 5 }, shape)
    ).toEqual({ structure: { weight: 5 }, overlay: { headline: "Read me" } });
  });

  it("leaves the text of a row with no id on the structure rather than losing it", () => {
    const { structure, overlay } = splitSharedStructure(
      [{ caption: "orphan", rank: 3 }],
      slidesShape()
    );
    expect(structure).toEqual([{ caption: "orphan", rank: 3 }]);
    expect(overlay).toEqual({});
  });

  it("reads a value held as JSON text", () => {
    const { structure, overlay } = splitSharedStructure(
      JSON.stringify([{ id: "r1", caption: "first", rank: 1 }]),
      slidesShape()
    );
    expect(structure).toEqual([{ id: "r1", rank: 1 }]);
    expect(overlay).toEqual({ r1: { caption: "first" } });
  });
});

describe("assembleSharedStructure", () => {
  const structure = [
    { id: "r2", rank: 2, points: [{ id: "p1", score: 7 }] },
    { id: "r1", rank: 1 },
    { id: "r3", rank: 3 },
  ];
  const es = {
    r1: { caption: "primero" },
    r2: { caption: "segundo", points: { p1: { body: "uno" } } },
    gone: { caption: "borrado" },
  };
  const en = {
    r1: { caption: "first", alt: "a1" },
    r2: { caption: "second", alt: "a2", points: { p1: { body: "one" } } },
    r3: { caption: "third", alt: "" },
  };

  it("fills each row by its id, in the structure's order, whatever order the overlays hold", () => {
    expect(assembleSharedStructure(structure, [es, en], slidesShape())).toEqual(
      [
        {
          id: "r2",
          rank: 2,
          caption: "segundo",
          alt: "a2",
          label: null,
          points: [{ id: "p1", score: 7, body: "uno" }],
        },
        { id: "r1", rank: 1, caption: "primero", alt: "a1", label: null },
        { id: "r3", rank: 3, caption: "third", alt: null, label: null },
      ]
    );
  });

  it("falls back one field at a time, never a whole row", () => {
    const [, r1] = assembleSharedStructure(
      structure,
      [es, en],
      slidesShape()
    ) as Record<string, unknown>[];
    // Spanish holds the caption and not the alt text, which comes from English.
    expect(r1).toMatchObject({ caption: "primero", alt: "a1" });
  });

  it("reads one language alone when the chain is that language", () => {
    const rows = assembleSharedStructure(
      structure,
      [es],
      slidesShape()
    ) as Record<string, unknown>[];
    expect(rows.map(row => row.caption)).toEqual(["segundo", "primero", null]);
  });

  it("ignores entries of rows the structure does not hold", () => {
    expect(
      JSON.stringify(
        assembleSharedStructure(structure, [es, en], slidesShape())
      )
    ).not.toMatch(/borrado/);
  });

  it("reads a value the structure itself still holds where no language has one", () => {
    const rows = assembleSharedStructure(
      [{ id: "r9", rank: 9, caption: "kept on the row" }],
      [es, en],
      slidesShape()
    ) as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ caption: "kept on the row" });
  });

  it("fills a group by field name, and reads overlays and structure held as JSON text", () => {
    expect(
      assembleSharedStructure(
        JSON.stringify({ weight: 5 }),
        [
          JSON.stringify({ headline: "" }),
          JSON.stringify({ headline: "Read me" }),
        ],
        sharedStructureShape(SEO)!
      )
    ).toEqual({ weight: 5, headline: "Read me" });
  });

  it("is the value written, read back in the language that wrote it", () => {
    const written = [
      {
        id: "r1",
        caption: "first",
        alt: "a1",
        rank: 1,
        code: "c1",
        label: "big",
        points: [{ id: "p1", body: "one", score: 7 }],
      },
    ];
    const { structure: kept, overlay } = splitSharedStructure(
      written,
      slidesShape()
    );
    expect(assembleSharedStructure(kept, [overlay], slidesShape())).toEqual(
      written
    );
  });

  it("leaves an absent or null structure as it is", () => {
    expect(assembleSharedStructure(null, [en], slidesShape())).toBeNull();
    expect(assembleSharedStructure(undefined, [en], slidesShape())).toBe(
      undefined
    );
  });
});

describe("writesWhereNoGroupIs", () => {
  const inner: SharedStructureShape = {
    kind: "group",
    texts: ["words"],
    inner: {},
  };
  const box: SharedStructureShape = {
    kind: "group",
    texts: ["note"],
    inner: { deep: inner },
  };
  const lines: SharedStructureShape = { ...box, kind: "repeater" };
  const words = { deep: { words: "written" } };

  it("tells text in a group nothing is held of, absent or null", () => {
    expect(writesWhereNoGroupIs({}, words, box)).toBe(true);
    expect(writesWhereNoGroupIs({ deep: null }, words, box)).toBe(true);
    expect(writesWhereNoGroupIs({ deep: {} }, words, box)).toBe(false);
    expect(writesWhereNoGroupIs('{"deep":null}', words, box)).toBe(true);
  });

  it("takes a blank text, or text beside the group, for none", () => {
    expect(writesWhereNoGroupIs({}, { deep: { words: "" } }, box)).toBe(false);
    expect(writesWhereNoGroupIs({}, { deep: { words: null } }, box)).toBe(
      false
    );
    expect(writesWhereNoGroupIs({}, { note: "written" }, box)).toBe(false);
    expect(writesWhereNoGroupIs({}, undefined, box)).toBe(false);
  });

  it("reads a list's rows by their ids, and groups further in", () => {
    const rows = [{ id: "a", deep: {} }, { id: "b" }];
    expect(writesWhereNoGroupIs(rows, { a: words }, lines)).toBe(false);
    expect(writesWhereNoGroupIs(rows, { b: words }, lines)).toBe(true);
    // A row that isn't there is a change of the list by itself.
    expect(writesWhereNoGroupIs(rows, { c: words }, lines)).toBe(false);
    const outer: SharedStructureShape = {
      kind: "group",
      texts: [],
      inner: { box },
    };
    expect(writesWhereNoGroupIs({ box: {} }, { box: words }, outer)).toBe(true);
    expect(
      writesWhereNoGroupIs({ box: { deep: {} } }, { box: words }, outer)
    ).toBe(false);
  });
});

describe("pruneOverlay", () => {
  it("drops the entries of rows the structure no longer holds, at every depth", () => {
    const { overlay, changed } = pruneOverlay(
      {
        r1: {
          caption: "primero",
          points: { p1: { body: "uno" }, p2: { body: "dos" } },
        },
        r2: { caption: "segundo" },
      },
      [{ id: "r1", points: [{ id: "p2" }] }],
      slidesShape()
    );
    expect(changed).toBe(true);
    expect(overlay).toEqual({
      r1: { caption: "primero", points: { p2: { body: "dos" } } },
    });
  });

  it("reports no change where every entry's row is still there", () => {
    const kept = { r1: { caption: "primero" } };
    const { overlay, changed } = pruneOverlay(
      JSON.stringify(kept),
      [{ id: "r1" }, { id: "r2" }],
      slidesShape()
    );
    expect(changed).toBe(false);
    expect(overlay).toEqual(kept);
  });

  // An instance that keeps its id but changes type no longer holds the earlier type's fields. Kept
  // in the other languages' overlays, that text would come back if the instance were changed back.
  describe("an instance changed to another component type", () => {
    const fieldsOf = (slug: string) =>
      slug === "hero"
        ? [{ name: "title", type: "text" }]
        : slug === "cta"
          ? [{ name: "label", type: "text" }]
          : undefined;

    // Fields as their config declares them, the components they offer among their keys.
    const layout = {
      name: "layout",
      type: "component",
      components: ["hero", "cta"],
      repeatable: true,
    };
    const lead = {
      name: "lead",
      type: "component",
      components: ["hero", "cta"],
    };

    it("drops the earlier type's text from a list's instance, keeping the new type's", () => {
      const shape = componentStructureShape(layout, fieldsOf)!;
      const { overlay, changed } = pruneOverlay(
        { i1: { title: "Hola", label: "Compra" } },
        [{ id: "i1", _componentType: "cta" }],
        shape
      );
      expect(changed).toBe(true);
      expect(overlay).toEqual({ i1: { label: "Compra" } });
    });

    it("drops the earlier type's text from a single instance", () => {
      const shape = componentStructureShape(lead, fieldsOf)!;
      const { overlay, changed } = pruneOverlay(
        { title: "Hola" },
        { _componentType: "cta" },
        shape
      );
      expect(changed).toBe(true);
      expect(overlay).toEqual({});
    });

    // Two types naming a translated field alike: the new type describes the field too, so only
    // the structure before the write tells that the text there is the earlier type's.
    describe("where both types name a translated field alike", () => {
      const sameName = (slug: string) =>
        slug === "hero" || slug === "cta"
          ? [{ name: "title", type: "text" }]
          : undefined;

      it("drops the earlier type's text, told by the structure before the write", () => {
        const shape = componentStructureShape(layout, sameName)!;
        const { overlay, changed } = pruneOverlay(
          { i1: { title: "Hola" }, i2: { title: "Adiós" } },
          [
            { id: "i1", _componentType: "cta" },
            { id: "i2", _componentType: "hero" },
          ],
          shape,
          [
            { id: "i1", _componentType: "hero" },
            { id: "i2", _componentType: "hero" },
          ]
        );
        expect(changed).toBe(true);
        // The second instance kept its type, and its text.
        expect(overlay).toEqual({ i1: {}, i2: { title: "Adiós" } });
      });

      it("drops a single instance's text when it changed type", () => {
        const shape = componentStructureShape(lead, sameName)!;
        expect(
          pruneOverlay({ title: "Hola" }, { _componentType: "cta" }, shape, {
            _componentType: "hero",
          })
        ).toEqual({ overlay: {}, changed: true });
      });
    });

    // A type whose fields translate nothing still names what an instance of it is: changed to it,
    // the instance holds none of the earlier type's text.
    it("drops the earlier type's text from an instance changed to a type translating nothing", () => {
      const heroOnly = (slug: string) =>
        slug === "hero"
          ? [{ name: "title", type: "text" }]
          : slug === "cta"
            ? [{ name: "size", type: "number" }]
            : undefined;
      const shape = componentStructureShape(lead, heroOnly)!;
      expect(
        pruneOverlay({ title: "Hola" }, { _componentType: "cta" }, shape)
      ).toEqual({ overlay: {}, changed: true });
    });

    // The control: the instance kept its type, so nothing of its text goes.
    it("keeps an instance's text while its type stays", () => {
      const shape = componentStructureShape(lead, fieldsOf)!;
      expect(
        pruneOverlay({ title: "Hola" }, { _componentType: "hero" }, shape)
      ).toEqual({ overlay: { title: "Hola" }, changed: false });
    });
  });
});

describe("componentStructureShape", () => {
  const fieldsOf = (slug: string) =>
    slug === "hero"
      ? [{ name: "title", type: "text" }]
      : slug === "cta"
        ? [{ name: "label", type: "text" }]
        : undefined;

  // A field offering several component types holds one instance unless it is repeatable: its
  // value is an object, so its shape is a group's, and the instance's text is the language's.
  it("reads a component field offering several types but not repeatable as one instance", () => {
    // A field as its config declares it, the components it offers among its keys.
    const lead = {
      name: "lead",
      type: "component",
      components: ["hero", "cta"],
    };
    const shape = componentStructureShape(lead, fieldsOf);
    expect(shape?.kind).toBe("group");
    const { structure, overlay } = splitSharedStructure(
      { _componentType: "hero", title: "Hello" },
      shape!
    );
    expect(overlay).toEqual({ title: "Hello" });
    expect(structure).toEqual({ _componentType: "hero" });
  });

  // Each type's text is its own: a hero instance reads no cta field, and the reverse.
  it("reads a single instance by its own type's fields", () => {
    const fields = (slug: string) =>
      slug === "hero"
        ? [{ name: "title", type: "text" }]
        : slug === "cta"
          ? [{ name: "label", type: "text" }]
          : undefined;
    const lead = {
      name: "lead",
      type: "component",
      components: ["hero", "cta"],
    };
    const shape = componentStructureShape(lead, fields)!;
    const { structure, overlay } = splitSharedStructure(
      { _componentType: "hero", title: "Hello" },
      shape
    );
    expect(assembleSharedStructure(structure, [overlay], shape)).toEqual({
      _componentType: "hero",
      title: "Hello",
    });
  });

  // Which one-instance field keeps a language's held text by its instance's id: one whose write
  // keeps the id it is sent under. A field offering one field group whose instance is a row of its
  // own (a field of the document, or one placed in a field group) is written in place, whatever id
  // it is sent under, so its text stays kept by field name.
  it("keys held text by instance only where the instance keeps the id it is sent under", () => {
    const placing = (slug: string) =>
      slug === "shell"
        ? [
            { name: "inside", type: "component", component: "hero" },
            {
              name: "box",
              type: "group",
              fields: [{ name: "boxed", type: "component", component: "hero" }],
            },
          ]
        : fieldsOf(slug);
    const one = { name: "panel", type: "component", component: "hero" };
    const zone = {
      name: "lead",
      type: "component",
      components: ["hero", "cta"],
    };
    expect(componentStructureShape(one, fieldsOf)?.fieldGroup).toBeUndefined();
    expect(componentStructureShape(zone, fieldsOf)?.fieldGroup).toBe(true);
    // As its config declares it, the field group it places among its keys.
    const shellField = { name: "shell", type: "component", component: "shell" };
    const shell = componentStructureShape(shellField, placing)!;
    // Placed directly in a field group: a row of its own, written in place.
    expect(shell.inner.inside?.fieldGroup).toBeUndefined();
    // Inside a group: part of the group's value, which keeps the id it is sent.
    expect(shell.inner.box?.inner.boxed?.fieldGroup).toBe(true);
    // Inside a group of the document, the same.
    expect(
      sharedStructureShape(
        { name: "frame", type: "group", fields: [one] },
        fieldsOf
      )?.inner.panel?.fieldGroup
    ).toBe(true);
  });

  it("reads a repeatable one as a list of instances", () => {
    const layout = {
      name: "layout",
      type: "component",
      components: ["hero", "cta"],
      repeatable: true,
    };
    const shape = componentStructureShape(layout, fieldsOf);
    expect(shape?.kind).toBe("repeater");
  });

  // A read, and so every version and restore, gives the one instance in a list; the form and a
  // save give the instance itself. Both are the same value: taken for something else, a list
  // keeps the language's text on the structure, where it is every language's.
  describe("one instance, given in a list as a read gives it", () => {
    const lead = {
      name: "lead",
      type: "component",
      components: ["hero", "cta"],
    };
    const hero = (title: string) => ({
      id: "i1",
      _componentType: "hero",
      title,
    });
    const shape = () => componentStructureShape(lead, fieldsOf)!;

    it("is split as the instance itself is", () => {
      const asObject = splitSharedStructure(hero("Hello"), shape());
      expect(asObject).toEqual({
        structure: { id: "i1", _componentType: "hero" },
        overlay: { title: "Hello" },
      });
      expect(splitSharedStructure([hero("Hello")], shape())).toEqual(asObject);
    });

    it("takes a language's text, over any text the list itself holds", () => {
      expect(
        assembleSharedStructure([hero("Hello")], [{ title: "Hola" }], shape())
      ).toEqual(hero("Hola"));
    });

    it("is split inside another component too", () => {
      const inside = (slug: string) =>
        slug === "card"
          ? [{ name: "note", type: "text" }, lead]
          : fieldsOf(slug);
      const panel = { name: "panel", type: "component", component: "card" };
      expect(
        splitSharedStructure(
          { id: "c1", note: "Note", lead: [hero("Hello")] },
          componentStructureShape(panel, inside)!
        )
      ).toEqual({
        structure: { id: "c1", lead: { id: "i1", _componentType: "hero" } },
        overlay: { note: "Note", lead: { title: "Hello" } },
      });
    });

    // The controls: no instance is no text of any language's, and a repeatable field's list is
    // kept as a list, its text by row id.
    it("is nothing where the list is empty, and stays a list where the field is repeatable", () => {
      expect(splitSharedStructure([], shape()).overlay ?? {}).toEqual({});
      const list = { ...lead, repeatable: true };
      expect(
        splitSharedStructure(
          [hero("Hello")],
          componentStructureShape(list, fieldsOf)!
        )
      ).toEqual({
        structure: [{ id: "i1", _componentType: "hero" }],
        overlay: { i1: { title: "Hello" } },
      });
    });
  });
});

describe("a container saying it is not translated", () => {
  // `localized: false` on a repeater or group means what it means on a top-level field: nothing
  // in it is translated, so it is shared whole and keeps no overlay.
  it("is shared whole, its text inside the same in every language", () => {
    expect(
      sharedStructureShape({
        name: "settings",
        type: "group",
        localized: false,
        fields: [{ name: "visibility", type: "text" }],
      })
    ).toBeNull();
    expect(
      keepsTranslationsInside(
        {
          name: "settings",
          type: "group",
          localized: false,
          fields: [{ name: "visibility", type: "text" }],
        },
        true
      )
    ).toBe(false);
  });

  it("adds nothing to the shape of the container it sits in", () => {
    expect(
      sharedStructureShape({
        name: "page",
        type: "group",
        fields: [
          { name: "heading", type: "text" },
          {
            name: "meta",
            type: "group",
            localized: false,
            fields: [{ name: "code", type: "text" }],
          },
        ],
      })
    ).toEqual({ kind: "group", texts: ["heading"], inner: {} });
  });

  // A component placed under `localized: false`, on itself or on a container around it, is shared
  // whole: it translates nothing, so a container holding nothing else keeps no overlay column.
  // Read as placing a component anyway, it would get an empty overlay column, and the column would
  // be guarded as though it held translations.
  it("places no component that says it is not translated", () => {
    const sharedCard = {
      name: "slides",
      type: "repeater",
      fields: [
        { name: "rank", type: "number" },
        {
          name: "card",
          type: "component",
          component: "card",
          localized: false,
        },
      ],
    };
    const insideShared = {
      name: "slides",
      type: "repeater",
      fields: [
        {
          name: "meta",
          type: "group",
          localized: false,
          fields: [{ name: "card", type: "component", component: "card" }],
        },
      ],
    };
    expect(keepsTranslationsInside(sharedCard, true)).toBe(false);
    expect(keepsTranslationsInside(insideShared, true)).toBe(false);
    // The control: the same component, translated, is placed.
    const translatedCard = {
      name: "slides",
      type: "repeater",
      fields: [{ name: "card", type: "component", component: "card" }],
    };
    expect(keepsTranslationsInside(translatedCard, true)).toBe(true);
  });

  // A group with no name only lays fields out, but saying it is not translated it shares the fields
  // it lays out, as the admin shows them: none of its text is any language's own.
  it("translates nothing laid out by a group with no name that says it is not translated", () => {
    expect(
      sharedStructureShape({
        name: "page",
        type: "group",
        fields: [
          { name: "heading", type: "text" },
          {
            type: "group",
            localized: false,
            fields: [{ name: "code", type: "text" }],
          },
        ],
      })
    ).toEqual({ kind: "group", texts: ["heading"], inner: {} });
  });
});

describe("rows keyed by an id their repeater declares", () => {
  const LINES = {
    name: "lines",
    type: "repeater",
    fields: [
      { name: "id", type: "number" },
      { name: "label", type: "text" },
    ],
  };
  const shape = () => sharedStructureShape(LINES)!;

  // A repeater declaring its own `id` field keeps that value as authored, a number among them:
  // each row's text is still the language's, keyed by the id's text.
  it("keeps a row's text apart by a numeric id", () => {
    const { structure, overlay } = splitSharedStructure(
      [
        { id: 7, label: "seven" },
        { id: 8, label: "eight" },
      ],
      shape()
    );
    expect(structure).toEqual([{ id: 7 }, { id: 8 }]);
    expect(overlay).toEqual({
      "7": { label: "seven" },
      "8": { label: "eight" },
    });
    expect(
      assembleSharedStructure(
        structure,
        [{ "7": { label: "siete" } }, overlay],
        shape()
      )
    ).toEqual([
      { id: 7, label: "siete" },
      { id: 8, label: "eight" },
    ]);
  });

  // A declared text `id` is the row's key, never its text: taken for text, it leaves the structure
  // for the overlay, so the structure's rows hold no id, no overlay entry is found for them, and
  // every text of those rows, the id among them, reads as none.
  it("keeps a declared text id on the structure, the row's text keyed by it", () => {
    const TEXT_LINES = {
      name: "lines",
      type: "repeater",
      fields: [
        { name: "id", type: "text" },
        { name: "label", type: "text" },
      ],
    };
    const textShape = sharedStructureShape(TEXT_LINES)!;
    expect(textShape.texts).toEqual(["label"]);
    const { structure, overlay } = splitSharedStructure(
      [
        { id: "a", label: "first" },
        { id: "b", label: "second" },
      ],
      textShape
    );
    expect(structure).toEqual([{ id: "a" }, { id: "b" }]);
    expect(overlay).toEqual({ a: { label: "first" }, b: { label: "second" } });
    expect(
      assembleSharedStructure(
        structure,
        [{ a: { label: "primero" } }, overlay],
        textShape
      )
    ).toEqual([
      { id: "a", label: "primero" },
      { id: "b", label: "second" },
    ]);
  });

  // Two rows under one id would share one overlay entry, one row's text read on the other.
  it("keeps the text of a row repeating an earlier row's id on the structure", () => {
    const { structure, overlay } = splitSharedStructure(
      [
        { id: 7, label: "first" },
        { id: 7, label: "second" },
      ],
      shape()
    );
    expect(overlay).toEqual({ "7": { label: "first" } });
    expect(structure).toEqual([{ id: 7 }, { id: 7, label: "second" }]);
    expect(assembleSharedStructure(structure, [overlay], shape())).toEqual([
      { id: 7, label: "first" },
      { id: 7, label: "second" },
    ]);
  });
});

describe("an overlay held as the container's whole value", () => {
  // The default language's overlay seeded from a container that kept its text on the main table
  // before is its whole value: it reads as that language's text.
  it("reads as the text alone", () => {
    expect(
      assembleSharedStructure(
        [{ id: "r1", rank: 1 }],
        [[{ id: "r1", caption: "first", rank: 9 }]],
        slidesShape()
      )
    ).toEqual([
      expect.objectContaining({ id: "r1", caption: "first", rank: 1 }),
    ]);
  });
});

// A field a developer takes out of a group leaves its stored text behind, under a name the group no
// longer has. Broken by taking the stored text for the container's whole value over that name: its
// list is then no list of rows, and the text of every row goes unread.
describe("stored text beside a name its container no longer has", () => {
  const LINKS = {
    name: "links",
    type: "repeater",
    fields: [
      { name: "label", type: "text" },
      { name: "rank", type: "number" },
    ],
  };
  const credits = (...fields: StructuredField[]) =>
    ({
      name: "credits",
      type: "group",
      fields: [{ name: "author", type: "text" }, ...fields],
    }) as StructuredField;
  const shapeOf = (field: StructuredField) => {
    const shape = sharedStructureShape(field, slug =>
      slug === "credits" ? credits(LINKS).fields : undefined
    );
    if (!shape) throw new Error("the container translates values inside");
    return shape;
  };
  const rows = [{ id: "l1", rank: 1 }];
  const stored = {
    author: "Ana",
    retired: "old",
    links: { l1: { label: "site" } },
  };
  const whole = {
    author: "Ana",
    links: [{ id: "l1", rank: 1, label: "site" }],
  };

  const PLACES: [string, StructuredField, unknown, unknown, unknown][] = [
    ["a group", credits(LINKS), { links: rows }, stored, whole],
    [
      "a group in a group",
      { name: "outer", type: "group", fields: [credits(LINKS)] },
      { credits: { links: rows } },
      { credits: stored },
      { credits: whole },
    ],
    [
      "a group around the group holding the list",
      {
        name: "outer",
        type: "group",
        fields: [{ name: "inner", type: "group", fields: [LINKS] }],
      },
      { inner: { links: rows } },
      { retired: "old", inner: { links: { l1: { label: "site" } } } },
      { inner: { links: whole.links } },
    ],
    [
      "a group in a repeater's row",
      { name: "outer", type: "repeater", fields: [credits(LINKS)] },
      [{ id: "r1", credits: { links: rows } }],
      { r1: { credits: stored } },
      [{ id: "r1", credits: whole }],
    ],
    [
      "a field group in a group",
      {
        name: "outer",
        type: "group",
        fields: [
          {
            name: "credits",
            type: "component",
            component: "credits",
          } as StructuredField,
        ],
      },
      { credits: { links: rows } },
      { credits: stored },
      { credits: whole },
    ],
  ];

  // Equal to the whole value: the name the container no longer has is handed to no reader.
  it.each(PLACES)(
    "reads whole, without that name, in %s",
    (_place, field, structure, text, value) => {
      const shape = shapeOf(field);
      expect(assembleSharedStructure(structure, [text], shape)).toEqual(value);
      expect(
        assembleSharedStructure(
          JSON.stringify(structure),
          [JSON.stringify(text)],
          shape
        )
      ).toEqual(value);
    }
  );

  it("falls back on it one field at a time, as on any other", () => {
    expect(
      assembleSharedStructure(
        { links: rows },
        [{ author: "Eva" }, stored],
        shapeOf(credits(LINKS))
      )
    ).toEqual({ ...whole, author: "Eva" });
  });

  // A waiting change holds only the text it changed: the live text of the list is read beneath it.
  it.each<[string, unknown, unknown]>([
    ["the live text", { author: "Eva" }, stored],
    [
      "the waiting change",
      { author: "Eva", retired: "old" },
      { author: "Ana", links: stored.links },
    ],
  ])("is laid under a waiting change, the name in %s", (_in, held, live) => {
    const shape = shapeOf(credits(LINKS));
    expect(
      assembleSharedStructure(
        { links: rows },
        [overlayOver(held, live, shape)],
        shape
      )
    ).toEqual({ ...whole, author: "Eva" });
  });

  // The value an earlier release held whole for one language, with the name in it or without.
  it.each<[string, Record<string, unknown>]>([
    ["", {}],
    [" and that name", { retired: "old" }],
  ])(
    "reads a group held whole, with its shared values%s, as its text alone",
    (_what, more) => {
      const field = credits(LINKS, { name: "weight", type: "number" });
      expect(
        assembleSharedStructure(
          { weight: 5, links: rows },
          [
            {
              author: "Ana",
              weight: 9,
              links: [{ id: "l1", label: "site", rank: 7 }],
              ...more,
            },
          ],
          shapeOf(field)
        )
      ).toEqual({ ...whole, weight: 5 });
    }
  );
});

describe("holdsUnkeyedText", () => {
  it("finds text on a row with no id, and on one whose id an earlier row holds", () => {
    expect(
      holdsUnkeyedText([{ caption: "first", rank: 1 }], slidesShape())
    ).toBe(true);
    expect(
      holdsUnkeyedText(
        [
          { id: "r1", caption: "first" },
          { id: "r1", caption: "again" },
        ],
        slidesShape()
      )
    ).toBe(true);
  });

  it("finds text on a row with no id inside a row that has one", () => {
    expect(
      holdsUnkeyedText(
        [{ id: "r1", rank: 1, points: [{ body: "inner", score: 2 }] }],
        slidesShape()
      )
    ).toBe(true);
  });

  it("finds none where every row with text has its id, or a row with no id holds no text", () => {
    expect(
      holdsUnkeyedText(
        [{ id: "r1", caption: "first", points: [{ id: "p1", body: "inner" }] }],
        slidesShape()
      )
    ).toBe(false);
    // Shared values alone, or blank text: nothing a split would leave on the structure as text.
    expect(
      holdsUnkeyedText([{ rank: 1, code: "A", caption: "" }], slidesShape())
    ).toBe(false);
    expect(
      holdsUnkeyedText({ headline: "Title" }, sharedStructureShape(SEO)!)
    ).toBe(false);
  });
});

describe("componentFieldsChangingTranslation", () => {
  const CARD = [
    { name: "label", type: "text" },
    { name: "size", type: "number" },
    {
      name: "notes",
      type: "repeater",
      fields: [{ name: "body", type: "text" }],
    },
  ];

  it("names a field kept through the edit and turned shared or translated", () => {
    expect(
      componentFieldsChangingTranslation("card", CARD, [
        { name: "label", type: "text", localized: false },
        CARD[1]!,
        CARD[2]!,
      ])
    ).toEqual(["label"]);
    // A number turned translated: its value is now read per language.
    expect(
      componentFieldsChangingTranslation("card", CARD, [
        CARD[0]!,
        { name: "size", type: "number", localized: true },
        CARD[2]!,
      ])
    ).toEqual(["size"]);
  });

  it("names a container inside whose text changes so", () => {
    expect(
      componentFieldsChangingTranslation("card", CARD, [
        CARD[0]!,
        CARD[1]!,
        {
          name: "notes",
          type: "repeater",
          fields: [{ name: "body", type: "text", localized: false }],
        },
      ])
    ).toEqual(["notes"]);
  });

  it("names none for an unchanged field group, or one whose fields are only added or removed", () => {
    expect(componentFieldsChangingTranslation("card", CARD, CARD)).toEqual([]);
    expect(
      componentFieldsChangingTranslation("card", CARD, [
        ...CARD,
        { name: "caption", type: "text" },
      ])
    ).toEqual([]);
    expect(
      componentFieldsChangingTranslation("card", CARD, [CARD[1]!, CARD[2]!])
    ).toEqual([]);
  });
});

describe("fieldsTurningTranslatedInside", () => {
  // A repeater kept in both shapes, translating its caption either way, with a group inside it.
  const slidesWith = (details: StructuredField): StructuredField[] => [
    {
      name: "slides",
      type: "repeater",
      fields: [{ name: "caption", type: "text" }, details],
    },
  ];

  it("names a field shared before that the change translates", () => {
    expect(
      fieldsTurningTranslatedInside(
        slidesWith({ name: "label", type: "text", localized: false }),
        slidesWith({ name: "label", type: "text" })
      )
    ).toEqual(["slides.label"]);
  });

  // The group inside was shared whole before, so it had no shape of its own: its label, every
  // language's, sits on the structure and would be read as one language's text.
  it("names a field inside a group shared whole before, which the change translates", () => {
    expect(
      fieldsTurningTranslatedInside(
        slidesWith({
          name: "details",
          type: "group",
          localized: false,
          fields: [{ name: "label", type: "text" }],
        }),
        slidesWith({
          name: "details",
          type: "group",
          fields: [{ name: "label", type: "text" }],
        })
      )
    ).toEqual(["slides.details.label"]);
  });

  it("names nothing where the group inside translated its label before", () => {
    const details = {
      name: "details",
      type: "group",
      fields: [{ name: "label", type: "text" }],
    };
    expect(
      fieldsTurningTranslatedInside(slidesWith(details), slidesWith(details))
    ).toEqual([]);
  });
});

describe("a language's held text of one field group instance, kept by its instance", () => {
  // A group's text, and a list of groups inside it whose rows hold one instance each.
  const GROUP: SharedStructureShape = {
    kind: "group",
    texts: ["words"],
    inner: {
      lead: { kind: "group", texts: ["heading"], inner: {}, fieldGroup: true },
    },
    fieldGroup: true,
  };
  const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
  const Y = "1f0c2b5e-0000-4000-8000-0000000000bb";
  const L1 = "1f0c2b5e-0000-4000-8000-0000000000e1";
  const L2 = "1f0c2b5e-0000-4000-8000-0000000000e2";
  const held = {
    id: X,
    words: "X de",
    lead: { id: L1, heading: "lead de" },
  };

  it("keys the text by the instance it was written for, at every depth", () => {
    const { structure, overlay } = splitSharedStructure(held, GROUP);
    expect(heldOverlayOf(overlay, structure, GROUP)).toEqual({
      [X]: { words: "X de", lead: { [L1]: { heading: "lead de" } } },
    });
  });

  it("lays it on that instance alone", () => {
    const { structure, overlay } = splitSharedStructure(held, GROUP);
    const keyed = heldOverlayOf(overlay, structure, GROUP);
    expect(heldOverlayOn(keyed, { id: X, lead: { id: L1 } }, GROUP)).toEqual({
      words: "X de",
      lead: { heading: "lead de" },
    });
    // Another instance in its place takes none of it.
    expect(heldOverlayOn(keyed, { id: Y }, GROUP)).toEqual({});
    // Nor does another instance inside it.
    expect(heldOverlayOn(keyed, { id: X, lead: { id: L2 } }, GROUP)).toEqual({
      words: "X de",
      lead: {},
    });
  });

  it("reads a text held before the keying, by field name, as it was: on the instance there", () => {
    expect(heldOverlayOn({ words: "old de" }, { id: Y }, GROUP)).toEqual({
      words: "old de",
    });
  });

  it("keeps the text held for an instance put in another's place beside the new one's", () => {
    const before = { [X]: { words: "X de" } };
    const next = { [Y]: { words: "Y de" } };
    expect(withHeldElsewhere(next, before, { id: Y }, GROUP)).toEqual({
      [Y]: { words: "Y de" },
      [X]: { words: "X de" },
    });
    // The instance's own text is the save's, never the earlier one's.
    expect(
      withHeldElsewhere({ [X]: { words: "new" } }, before, { id: X }, GROUP)
    ).toEqual({ [X]: { words: "new" } });
    // A text held before the keying is the save's to replace.
    expect(
      withHeldElsewhere(next, { words: "old de" }, { id: Y }, GROUP)
    ).toEqual(next);
  });

  it("keeps, through a group with no id, the text held for an instance put in another's place inside it", () => {
    const before = { lead: { [L1]: { heading: "lead-1 de" } } };
    const next = { lead: { [L2]: { heading: "lead-2 de" } } };
    expect(
      withHeldElsewhere(next, before, { lead: { id: L2 } }, GROUP)
    ).toEqual({
      lead: {
        [L2]: { heading: "lead-2 de" },
        [L1]: { heading: "lead-1 de" },
      },
    });
  });

  // Broken by keying an ordinary group by a field it declares named `id`: changed in another
  // language, the pending text would be laid on nothing.
  it("keeps an ordinary group's text by field name, whatever its own `id` field holds", () => {
    const box: SharedStructureShape = {
      kind: "group",
      texts: ["label"],
      inner: {},
    };
    const { structure, overlay } = splitSharedStructure(
      { id: "1f0c2b5e-0000-4000-8000-0000000000cc", label: "Unsaved" },
      box
    );
    const kept = heldOverlayOf(overlay, structure, box);
    expect(kept).toEqual({ label: "Unsaved" });
    expect(
      heldOverlayOn(kept, { id: "1f0c2b5e-0000-4000-8000-0000000000dd" }, box)
    ).toEqual({ label: "Unsaved" });
  });

  // A held id is any non-empty text a client gave. Keyed by one spelled as a field's name, the
  // text would read back as kept by field name, and the entry laid as that field's text.
  it("keeps by field name the text of an instance whose id is spelled as a field's name", () => {
    const named = { id: "words", words: "W de" };
    const { structure, overlay } = splitSharedStructure(named, GROUP);
    const kept = heldOverlayOf(overlay, structure, GROUP);
    expect(kept).toEqual({ words: "W de" });
    expect(heldOverlayOn(kept, { id: "words" }, GROUP)).toEqual({
      words: "W de",
    });
    // Nothing held for an instance it replaced is kept beside it: the level is by field name.
    expect(
      withHeldElsewhere(
        kept,
        { [X]: { words: "X de" } },
        { id: "words" },
        GROUP
      )
    ).toEqual({ words: "W de" });
  });
});

describe("a language's held text of a row, naming the row's field group", () => {
  const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
  const Y = "1f0c2b5e-0000-4000-8000-0000000000bb";
  const hidden = { read: () => false };
  const line = (name: string, more: object = {}) => ({
    name,
    type: "text",
    ...more,
  });
  /** Each field group by slug: `quote` keeps its note back, `plain` and `card` nothing. */
  const GROUPS: Record<string, StructuredField[]> = {
    quote: [line("words"), line("note", { access: hidden })],
    plain: [line("words"), line("note")],
    // `meta` is a group in one and a text in the other; `lead` holds a quote or a plain one.
    deep: [
      { name: "meta", type: "group", fields: [line("note"), line("label")] },
      { name: "lead", type: "component", component: "quote" } as never,
    ],
    flat: [
      line("meta"),
      { name: "lead", type: "group", fields: [line("note"), line("label")] },
    ],
  };
  const shapeOf = (slugs: string[], repeatable = true) => {
    const field: object = {
      name: "items",
      type: "component",
      repeatable,
      ...(slugs.length === 1 ? { component: slugs[0] } : { components: slugs }),
    };
    return componentStructureShape(
      field as StructuredField,
      slug => GROUPS[slug]
    )!;
  };
  const row = (kind: string, more: object = {}) => ({
    id: X,
    _componentType: kind,
    ...more,
  });
  const heldOf = (value: unknown, shape: SharedStructureShape) => {
    const { structure, overlay } = splitSharedStructure(value, shape);
    return heldOverlayOf(overlay, structure, shape);
  };

  beforeEach(() => {
    for (const [slug, fields] of Object.entries(GROUPS)) {
      registerFieldFunctions("fieldGroup", slug, fields);
    }
  });
  afterEach(() => clearFieldFunctions());

  it("is laid on a row of that field group alone, and names it nowhere else", () => {
    const shape = shapeOf(["quote", "plain"]);
    const held = heldOf([row("quote", { words: "w", note: "n" })], shape);
    expect(held).toEqual({
      [X]: { _componentType: "quote", words: "w", note: "n" },
    });
    expect(heldOverlayOn(held, [row("quote")], shape)).toEqual({
      [X]: { words: "w", note: "n" },
    });
    expect(heldOverlayOn(held, [row("plain")], shape)).toEqual({ [X]: {} });
  });

  it("is told by the one field group its field offers, whatever a row says", () => {
    const plain = shapeOf(["plain"]);
    const held = heldOf([row("quote", { words: "w", note: "n" })], plain);
    expect(held).toEqual({
      [X]: { _componentType: "plain", words: "w", note: "n" },
    });
    // Held while the field offered both: of the one it no longer offers, laid on none of its rows.
    const both = shapeOf(["quote", "plain"]);
    const earlier = heldOf([row("quote", { words: "w", note: "n" })], both);
    for (const kind of ["quote", "plain"]) {
      expect(heldOverlayOn(earlier, [row(kind)], plain), kind).toEqual({
        [X]: {},
      });
    }
  });

  it("is laid by the field group of one instance without an id, and on the same one given an id", () => {
    const shape = shapeOf(["quote", "plain"], false);
    const { id: _id, ...named } = row("quote", { words: "w", note: "n" });
    const held = heldOf(named, shape);
    expect(heldOverlayOn(held, { _componentType: "quote" }, shape)).toEqual({
      words: "w",
      note: "n",
    });
    expect(heldOverlayOn(held, row("quote"), shape)).toEqual({
      words: "w",
      note: "n",
    });
    expect(heldOverlayOn(held, { _componentType: "plain" }, shape)).toEqual({});
    // One sent under the key itself is told by its field group all the same.
    const [key] = Object.keys(held as object);
    expect(
      heldOverlayOn(held, { id: key, _componentType: "plain" }, shape)
    ).toEqual({});
    // Its field offering one alone since: none of the other's text.
    const alone = shapeOf(["plain"], false);
    expect(
      heldOverlayOn(held, { _componentType: "plain" }, alone)
    ).not.toHaveProperty("note");
  });

  it("naming none, is laid but for each name another registered field group guards", () => {
    const old = { [X]: { words: "w", note: "n" } };
    // Whether or not the field offers the one that guards it.
    for (const slugs of [["plain"], ["quote", "plain"]]) {
      const shape = shapeOf(slugs);
      expect(heldOverlayOn(old, [row("plain")], shape), slugs.join()).toEqual({
        [X]: { words: "w" },
      });
    }
    const shape = shapeOf(["quote", "plain"]);
    expect(heldOverlayOn(old, [row("quote")], shape)).toEqual(old);
    // A row naming no field group is of none that guards it.
    expect(heldOverlayOn(old, [{ id: X }], shape)).toEqual({
      [X]: { words: "w" },
    });
    // With no read rule anywhere, all of it.
    clearFieldFunctions();
    expect(heldOverlayOn(old, [row("plain")], shape)).toEqual(old);
  });

  it("naming none, is not laid under a name whose value holds a guarded one, whatever type each has", () => {
    const shape = shapeOf(["deep", "flat"]);
    const old = {
      [X]: {
        meta: { note: "n", label: "l" },
        lead: { note: "n", label: "l" },
      },
    };
    expect(heldOverlayOn(old, [row("flat", { lead: {} })], shape)).toEqual({
      [X]: {},
    });
  });

  it("naming none, is held back by a rule that could keep it back, and by none written `true`", () => {
    const old = { [X]: { words: "w", note: "n" } };
    const shape = shapeOf(["plain"]);
    const laidUnder = (read: unknown) => {
      clearFieldFunctions();
      registerFieldFunctions("fieldGroup", "quote", [
        line("note", { access: { read } }),
      ]);
      return heldOverlayOn(old, [row("plain")], shape);
    };
    expect(laidUnder(true)).toEqual(old);
    // What a field inside one written `true` keeps back is kept back all the same.
    clearFieldFunctions();
    registerFieldFunctions("fieldGroup", "quote", [
      {
        name: "words",
        type: "group",
        access: { read: true },
        fields: [line("note", { access: { read: false } })],
      },
    ]);
    expect(heldOverlayOn(old, [row("plain")], shape)).toEqual({
      [X]: { words: "w" },
    });
    expect(laidUnder(false)).toEqual({ [X]: { words: "w" } });
    expect(laidUnder(() => true)).toEqual({ [X]: { words: "w" } });
  });

  it("naming none, is laid under a name holding a rich text document, whatever keys its nodes have", () => {
    const shape = shapeOf(["plain"]);
    const document = (more: object = {}) => ({
      root: {
        type: "root",
        children: [{ type: "link", note: "a node's own" }],
        ...more,
      },
    });
    const laid = (words: unknown) =>
      heldOverlayOn({ [X]: { words } }, [row("plain")], shape);
    expect(laid(document())).toEqual({ [X]: { words: document() } });
    // Anything else is read as the container it may be, one with a key beside its root included.
    for (const other of [
      { ...document(), note: "beside it" },
      document({ type: "group" }),
      document({ children: { row: { note: "n" } } }),
    ]) {
      expect(laid(other), JSON.stringify(other)).toEqual({ [X]: {} });
    }
    // The field's own name comes first: guarded, its document is held back as any text is.
    expect(
      heldOverlayOn({ [X]: { note: document() } }, [row("plain")], shape)
    ).toEqual({ [X]: {} });
    // A container kept as JSON text is read before it is searched.
    expect(laid(JSON.stringify({ note: "n" }))).toEqual({ [X]: {} });
  });

  describe("cleared, under a guarded name", () => {
    const paragraph = (...children: object[]) => ({
      type: "paragraph",
      children,
    });
    const doc = (...children: object[]) => ({
      root: { type: "root", children },
    });
    const words = (text: string) => ({ type: "text", text });
    const values: [string, unknown, boolean][] = [
      ["no text", "", true],
      ["null", null, true],
      ["a space", " ", false],
      ["zero", 0, false],
      ["false", false, false],
      ["an empty list", [], true],
      ["an empty record", {}, true],
      ["a record of blanks", { a: "", b: null }, true],
      ["a record of a blank and a text", { a: "", b: "x" }, false],
      ["rows by id of blanks", { [Y]: { a: "" } }, true],
      ["a rich text of no block", doc(), true],
      ["one of an empty paragraph", doc(paragraph()), true],
      ["one of an empty heading", doc({ type: "heading", children: [] }), true],
      [
        "one of an empty list item",
        doc({ type: "list", children: [{ type: "listitem", children: [] }] }),
        true,
      ],
      [
        "one of a line break and no text",
        doc(paragraph({ type: "linebreak" }, words(""))),
        true,
      ],
      ["one of a space", doc(paragraph(words(" "))), false],
      ["one of a picture", doc(paragraph({ type: "image", src: "/a" })), false],
      ["one of a button", doc({ type: "button-link", text: "" }), false],
      [
        "one of a node of another kind",
        doc({ type: "x", children: [] }),
        false,
      ],
    ];
    const cases = values.flatMap(([what, value, cleared]) => [
      { what, value, cleared },
      ...(typeof value === "object" && value !== null
        ? [
            {
              what: `${what}, as JSON text`,
              value: JSON.stringify(value),
              cleared,
            },
          ]
        : []),
    ]);

    it.each(cases)(
      "is laid where it is held by its row's id, and any text isn't: $what",
      ({ value, cleared }) => {
        const shape = shapeOf(["quote", "plain"]);
        const held = { [X]: { words: "w", note: value } };
        const laid = { words: "w", ...(cleared ? { note: value } : {}) };
        expect(heldOverlayOn(held, [row("plain")], shape)).toEqual({
          [X]: laid,
        });
        const one = shapeOf(["quote", "plain"], false);
        expect(heldOverlayOn(held, row("plain"), one)).toEqual(laid);
        // By field name it may be an earlier block's, whose clearing isn't this one's.
        expect(
          heldOverlayOn({ words: "w", note: value }, row("plain"), one)
        ).toEqual({ words: "w" });
      }
    );

    it("is told apart in a whole copy of one block, which says nothing later of whose it was", () => {
      const held = { [X]: { words: "w", note: "" } };
      expect(
        heldOverlayWhole(held, row("plain"), shapeOf(["quote", "plain"], false))
      ).toEqual({ words: "w", [UNPLACED]: { note: "" } });
      expect(
        heldOverlayWhole(held, [row("plain")], shapeOf(["quote", "plain"]))
      ).toEqual(held);
    });
  });

  it("kept as a list of rows, or as JSON text, is read as the text it holds", () => {
    const shape = shapeOf(["quote", "plain"]);
    const rows = [row("quote", { words: "w", note: "n" })];
    for (const held of [
      rows,
      JSON.stringify(rows),
      JSON.stringify(heldOf(rows, shape)),
    ]) {
      expect(heldOverlayOn(held, [row("plain")], shape)).toEqual({ [X]: {} });
      expect(heldOverlayOn(held, [row("quote")], shape)).toEqual({
        [X]: { words: "w", note: "n" },
      });
    }
    // Rows held whole naming another field group than the one their field offers now.
    expect(heldOverlayOn(rows, [row("plain")], shapeOf(["plain"]))).toEqual({
      [X]: {},
    });
  });

  it("keeps what is laid on nothing beside it, name by name, until a save writes that name", () => {
    const shape = shapeOf(["quote", "plain"]);
    const structure = [row("plain")];
    const old = { [X]: { words: "w", note: "n" } };
    const save = (values: object, before: unknown) =>
      withHeldElsewhere(
        heldOf([row("plain", values)], shape),
        before,
        structure,
        shape
      );
    const kept = save({ words: "new", note: null }, old);
    expect(kept).toEqual({
      [X]: {
        _componentType: "plain",
        words: "new",
        note: null,
        [UNPLACED]: { note: "n" },
      },
    });
    expect(heldOverlayOn(kept, structure, shape)).toEqual({
      [X]: { words: "new", note: null },
    });
    // Kept through the next save, one that wrote no text of the row among them.
    expect(save({}, kept)).toEqual({
      [X]: { _componentType: "plain", [UNPLACED]: { note: "n" } },
    });
    expect(save({ note: "typed" }, kept)).toEqual({
      [X]: { _componentType: "plain", note: "typed" },
    });
    // The text it has live, written back as it was read, is no change of it; another text is.
    const over = (note: string) =>
      withHeldElsewhere(
        heldOf([row("plain", { note })], shape),
        old,
        structure,
        shape,
        heldOf([row("plain", { note: "live" })], shape)
      );
    expect(over("live")).toEqual({
      [X]: { _componentType: "plain", note: "live", [UNPLACED]: { note: "n" } },
    });
    expect(over("typed")).toEqual({
      [X]: { _componentType: "plain", note: "typed" },
    });
    // Whole, for a copy: told apart still, the field group left out.
    expect(heldOverlayWhole(kept, structure, shape)).toEqual({
      [X]: { words: "new", note: null, [UNPLACED]: { note: "n" } },
    });
    expect(heldOverlayWhole(old, structure, shape)).toEqual({
      [X]: { words: "w", [UNPLACED]: { note: "n" } },
    });
    expect(heldOverlayWhole(kept, [row("quote")], shape)).toEqual({
      [X]: { [UNPLACED]: { words: "new", note: "n" } },
    });
  });

  // Broken by comparing what is inside a container with nothing: what it has live, written back as
  // it was read, would pass for a change of it.
  it("keeps it beside text written back as it was, inside a group and a repeater's row too", () => {
    const block = shapeOf(["quote", "plain"], false);
    const at = (kind: "group" | "repeater"): SharedStructureShape => ({
      kind,
      texts: [],
      inner: { block, items: shapeOf(["quote", "plain"]) },
    });
    const level = (note: string) => ({
      block: row("plain", { note }),
      items: [row("plain", { note })],
    });
    const old = {
      block: { [X]: { note: "n" } },
      items: { [X]: { note: "n" } },
    };
    const kept = {
      _componentType: "plain",
      note: "live",
      [UNPLACED]: { note: "n" },
    };
    const both = { block: { [X]: kept }, items: { [X]: kept } };
    for (const [kind, holding, held, after] of [
      ["group", (value: object) => value, old, both],
      [
        "repeater",
        (value: object) => [{ id: Y, ...value }],
        { [Y]: old },
        { [Y]: both },
      ],
    ] as const) {
      const shape = at(kind);
      const live = holding(level("live"));
      expect(
        withHeldElsewhere(
          heldOf(live, shape),
          held,
          live,
          shape,
          heldOf(live, shape)
        ),
        kind
      ).toEqual(after);
      const typed = holding(level("typed"));
      expect(
        JSON.stringify(
          withHeldElsewhere(
            heldOf(typed, shape),
            held,
            typed,
            shape,
            heldOf(live, shape)
          )
        ),
        kind
      ).not.toContain(UNPLACED);
    }
  });

  it("whole, tells one block's guarded text apart, its own field group's included", () => {
    const shape = shapeOf(["quote", "plain"], false);
    const quoted = row("quote", { words: "w", note: "n" });
    expect(heldOverlayWhole(heldOf(quoted, shape), quoted, shape)).toEqual({
      words: "w",
      [UNPLACED]: { note: "n" },
    });
    // A row's is kept by its id, where a reader asks every field group of it.
    const list = shapeOf(["quote", "plain"]);
    expect(heldOverlayWhole(heldOf([quoted], list), [quoted], list)).toEqual({
      [X]: { words: "w", note: "n" },
    });
  });

  it("leaves a key of its own that a value was sent under out of the structure and the text", () => {
    const shape = shapeOf(["quote", "plain"]);
    const { structure, overlay } = splitSharedStructure(
      [row("plain", { words: "w", [UNPLACED]: { note: "sent" } })],
      shape
    );
    expect(structure).toEqual([row("plain")]);
    expect(overlay).toEqual({ [X]: { words: "w" } });
  });

  it("keeps nothing inside a row that was held inside one of another field group", () => {
    GROUPS.outer = [
      { name: "lead", type: "component", components: ["quote", "plain"] },
      line("title"),
    ] as never;
    GROUPS.other = GROUPS.outer;
    const shape = shapeOf(["outer", "other"]);
    const inner = (id: string) => ({ id, _componentType: "plain", words: id });
    const before = heldOf([row("outer", { lead: inner(X) })], shape);
    const now = [row("other", { title: "t", lead: inner(Y) })];
    expect(withHeldElsewhere(heldOf(now, shape), before, now, shape)).toEqual(
      heldOf(now, shape)
    );
    // The same one put back finds it.
    const same = [row("outer", { title: "t", lead: inner(Y) })];
    expect(
      JSON.stringify(
        withHeldElsewhere(heldOf(same, shape), before, same, shape)
      )
    ).toContain(X.concat('":{'));
  });
});

describe("a container named as the shape names what a field offers", () => {
  it("is told apart from it where its text turns translated, a field group of that name too", () => {
    const text = (localized?: boolean) => ({
      name: "price",
      type: "text",
      ...(localized === undefined ? {} : { localized }),
    });
    const inBox = (localized?: boolean): StructuredField[] => [
      {
        name: "box",
        type: "group",
        fields: [
          { name: "label", type: "text" },
          { name: "offers", type: "repeater", fields: [text(localized)] },
        ],
      },
    ];
    expect(
      componentFieldsChangingTranslation("card", inBox(false), inBox())
    ).toEqual(["box"]);
    // Read through a field group by that slug: one whose own fields change says so.
    const placing: StructuredField[] = [
      {
        name: "lead",
        type: "component",
        components: ["offers", "card"],
      } as never,
    ];
    let reads = 0;
    expect(
      componentFieldsChangingTranslation("page", placing, placing, slug =>
        slug === "offers"
          ? [
              { name: "label", type: "text" },
              text(reads++ > 0 ? undefined : false),
            ]
          : [{ name: "label", type: "text" }]
      )
    ).toEqual(["lead"]);
  });
});
