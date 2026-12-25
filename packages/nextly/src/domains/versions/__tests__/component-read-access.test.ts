/**
 * Component read rules in history: which instances are judged, and which
 * top-level fields carry a rule when the rules cannot be evaluated.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { heldOverlayOf } from "../../i18n/held-text";
import {
  splitSharedStructure,
  type SharedStructureShape,
  UNPLACED,
} from "../../i18n/shared-structure";
import {
  forEachFieldGroupInstance,
  keepWhatAllKept,
} from "../../field-groups/field-group-instances";
import {
  applyComponentReadAccess,
  fieldsCarryingReadRules,
  nestedWithheldPaths,
  withholdUnplaced,
} from "../component-read-access";
import { computeVersionDiff } from "../diff/compute-diff";

afterEach(() => clearFieldFunctions());

const denied = { read: () => false };

function fields(...defs: Record<string, unknown>[]): FieldConfig[] {
  return defs as unknown as FieldConfig[];
}

const caller = {
  user: { id: "reader" },
  grants: () => Promise.resolve({ permissions: [], roles: [] }),
};

describe("applyComponentReadAccess", () => {
  it("judges a dynamic-zone block under either type key", async () => {
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    const entry = {
      blocks: [
        { _componentType: "card", title: "a", secret: "S-1" },
        // The spelling a migrated definition stores.
        { _fieldGroupType: "card", title: "b", secret: "S-2" },
      ],
    };

    await applyComponentReadAccess(
      entry,
      fields({ name: "blocks", type: "component", components: ["card"] }),
      new Map(),
      caller
    );

    expect(JSON.stringify(entry)).not.toMatch(/S-\d/);
    expect(JSON.stringify(entry)).toContain('"b"');
  });

  // Broken by judging a language's held text, kept by instance id, as one instance: no key is a
  // field's name, so the rule on `secret` would find nothing to remove.
  it("judges a held draft's text of a one-instance field, kept by instance id, entry by entry", async () => {
    const card = [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ];
    registerFieldFunctions("fieldGroup", "card", card);
    const entry = {
      hero: {
        "1f0c2b5e-0000-4000-8000-0000000000aa": { title: "a", secret: "S-1" },
        "1f0c2b5e-0000-4000-8000-0000000000bb": { title: "b", secret: "S-2" },
      },
    };

    await applyComponentReadAccess(
      entry,
      fields({ name: "hero", type: "component", component: "card" }),
      new Map([["card", fields(...card)]]),
      caller
    );

    expect(JSON.stringify(entry)).not.toMatch(/S-\d/);
    expect(entry.hero).toEqual({
      "1f0c2b5e-0000-4000-8000-0000000000aa": { title: "a" },
      "1f0c2b5e-0000-4000-8000-0000000000bb": { title: "b" },
    });
  });

  // Broken by a reader that tells held text kept by instance apart otherwise than its writer
  // keeps it: an instance id spelled like a shared field's name was kept by the writer as a key,
  // read by the walker as the instance, and the read-ruled text inside reached the reader.
  it("strips a read-ruled text held for an instance whose id is spelled like a field's name", async () => {
    const card = [
      { name: "rank", type: "number" },
      { name: "secret", type: "text", access: denied },
    ];
    registerFieldFunctions("fieldGroup", "card", card);
    const shape: SharedStructureShape = {
      kind: "group",
      texts: ["secret"],
      inner: {},
      fieldGroup: true,
    };
    const { structure, overlay } = splitSharedStructure(
      { id: "rank", rank: 1, secret: "HIDDEN" },
      shape
    );
    const entry = { hero: heldOverlayOf(overlay, structure, shape) };

    await applyComponentReadAccess(
      entry,
      fields({ name: "hero", type: "component", component: "card" }),
      new Map([["card", fields(...card)]]),
      caller
    );

    expect(JSON.stringify(entry)).not.toContain("HIDDEN");
  });

  it("judges a live single component by its declared component, whatever type it claims", async () => {
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    // `plain` declares no rule: a value retagged as it must not escape `card`.
    registerFieldFunctions("fieldGroup", "plain", [
      { name: "title", type: "text" },
    ]);
    const entry = {
      hero: { _componentType: "plain", title: "a", secret: "S-1" },
    };

    await applyComponentReadAccess(
      entry,
      fields({ name: "hero", type: "component", component: "card" }),
      new Map(),
      { ...caller, declaredComponentDecides: true }
    );

    expect(entry.hero).not.toHaveProperty("secret");
    expect(entry.hero.title).toBe("a");
  });

  it("withholds a live dynamic-zone block whose type the zone does not allow", async () => {
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    // Readable only while the block holds no `secret`: judged after `card`
    // removed it, it would allow what the block as stored denies.
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "secret", type: "text" },
      {
        name: "label",
        type: "text",
        access: {
          read: ({ data }: { data?: Record<string, unknown> }) =>
            !(data !== undefined && "secret" in data),
        },
      },
    ]);
    // `plain` declares no rule and the zone does not allow it.
    registerFieldFunctions("fieldGroup", "plain", [
      { name: "secret", type: "text" },
    ]);
    const entry = {
      blocks: [
        { title: "untagged", secret: "S-1", label: "L-1" },
        { _componentType: "ghost", secret: "S-2" },
        { _componentType: "plain", secret: "S-3" },
        // A type the zone allows is still judged by its own rules alone.
        { _componentType: "quote", secret: "kept" },
      ],
    };

    await applyComponentReadAccess(
      entry,
      fields({
        name: "blocks",
        type: "component",
        components: ["card", "quote"],
      }),
      new Map(),
      { ...caller, declaredComponentDecides: true }
    );

    expect(entry.blocks.slice(0, 3)).toEqual([{}, {}, {}]);
    expect(entry.blocks[3]).toEqual({
      _componentType: "quote",
      secret: "kept",
    });
  });

  it("judges the instances a container holds as JSON text, and keeps it text", async () => {
    // A hook may hand a group, a repeater or a field group back as JSON text,
    // the shape SQLite stores them in.
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    const entry: Record<string, unknown> = {
      meta: JSON.stringify({ hero: { title: "a", secret: "S-1" } }),
      rows: JSON.stringify([{ hero: { title: "b", secret: "S-2" } }]),
      hero: JSON.stringify({ title: "c", secret: "S-3" }),
    };
    const hero = { name: "hero", type: "component", component: "card" };

    await applyComponentReadAccess(
      entry,
      fields(
        { name: "meta", type: "group", fields: [hero] },
        { name: "rows", type: "repeater", fields: [hero] },
        hero
      ),
      new Map(),
      { ...caller, declaredComponentDecides: true }
    );

    expect(JSON.stringify(entry)).not.toMatch(/S-\d/);
    expect(typeof entry.meta).toBe("string");
    expect(JSON.parse(entry.meta as string)).toEqual({ hero: { title: "a" } });
    expect(JSON.parse(entry.hero as string)).toEqual({ title: "c" });
  });

  /** A zone offering `card`, whose `secret` is denied, and `quote`, which declares no rule. */
  function zone(more: Record<string, unknown> = {}) {
    const card = [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ];
    const quote = [
      { name: "title", type: "text" },
      // A group with no name keeps its fields on the block itself.
      { type: "group", fields: [{ name: "aside", type: "text" }] },
    ];
    registerFieldFunctions("fieldGroup", "card", card);
    registerFieldFunctions("fieldGroup", "quote", quote);
    return {
      schema: fields({
        name: "blocks",
        type: "component",
        components: ["card", "quote"],
        repeatable: true,
        ...more,
      }),
      groups: new Map([
        ["card", fields(...card)],
        ["quote", fields(...quote)],
      ]),
    };
  }

  it("judges a version's block that names no type by every type its zone offers", async () => {
    const { schema, groups } = zone();
    const entry = {
      blocks: [
        {
          id: "row-1",
          _order: 0,
          title: "untyped",
          aside: "a",
          secret: "S-1",
          unheard: "U-1",
        },
        // A type the zone does not offer is judged by its own rules alone.
        { _componentType: "plain", unheard: "b" },
      ],
    };
    const before = structuredClone(entry);

    await applyComponentReadAccess(entry, schema, groups, caller);

    expect(entry.blocks).toEqual([
      { id: "row-1", _order: 0, title: "untyped", aside: "a" },
      { _componentType: "plain", unheard: "b" },
    ]);
    expect([...nestedWithheldPaths(before, entry, schema, groups)]).toEqual([
      "blocks.0.secret",
      "blocks.0.unheard",
    ]);
  });

  it("leaves a block that names no type as it is, unvisited, in a walk that is no version's read", async () => {
    const { schema, groups } = zone();
    const entry = {
      blocks: [{ id: "row-1", title: "untyped", secret: "S-1", unheard: "U" }],
    };
    const before = structuredClone(entry);
    const visited: string[] = [];

    await forEachFieldGroupInstance(
      entry,
      schema,
      groups,
      ({ slug }) => {
        visited.push(slug);
        return Promise.resolve();
      },
      { declaredComponentDecides: false }
    );

    expect(visited).toEqual([]);
    expect(entry).toEqual(before);
  });

  it("judges a block that names no type in a container held as text, and one inside another", async () => {
    const { schema, groups } = zone({ name: "parts" });
    groups.set("holder", schema);
    const entry = {
      box: JSON.stringify({
        blocks: [
          {
            title: "outer",
            secret: "S-1",
            parts: JSON.stringify([
              { title: "inner", secret: "S-2", unheard: "U-1" },
            ]),
          },
        ],
      }),
    };

    await applyComponentReadAccess(
      entry,
      fields({
        name: "box",
        type: "group",
        fields: [
          {
            name: "blocks",
            type: "component",
            components: ["card", "holder"],
            repeatable: true,
          },
        ],
      }),
      groups,
      caller
    );

    expect(entry.box).toBe(
      JSON.stringify({
        blocks: [
          { title: "outer", parts: JSON.stringify([{ title: "inner" }]) },
        ],
      })
    );
  });

  it("judges a list's text kept by row id, row by row", async () => {
    const { schema, groups } = zone();
    const [cards] = fields({
      name: "cards",
      type: "component",
      component: "card",
      repeatable: true,
    });
    const shape = [...schema, cards];
    const row = "1f0c2b5e-0000-4000-8000-0000000000aa";
    const kept = () => ({ [row]: { title: "a", secret: "S-1" } });
    const entry = { blocks: kept(), cards: kept() };
    const before = structuredClone(entry);

    await applyComponentReadAccess(entry, shape, groups, caller);

    expect(entry).toEqual({
      blocks: { [row]: { title: "a" } },
      cards: { [row]: { title: "a" } },
    });
    expect([...nestedWithheldPaths(before, entry, shape, groups)]).toEqual([
      `blocks.${row}.secret`,
      `cards.${row}.secret`,
    ]);
  });

  it("withholds what the one group a field declares does not declare, where an instance names no type", async () => {
    const { groups } = zone();
    const schema = fields(
      { name: "card", type: "component", component: "card" },
      { name: "cards", type: "component", component: "card", repeatable: true }
    );
    const row = "1f0c2b5e-0000-4000-8000-0000000000aa";
    const entry = {
      card: { id: "row-1", title: "a", unheard: "U-1" },
      // Text by row id, one of them no UUID: read as one instance, no key of it a field's name.
      cards: { [row]: { title: "b" }, mine: { title: "c", secret: "S-1" } },
    };

    await applyComponentReadAccess(entry, schema, groups, caller);

    expect(entry).toEqual({ card: { id: "row-1", title: "a" }, cards: {} });
  });

  it("withholds a block that names no type where a type its zone offers is not known", async () => {
    const { schema, groups } = zone();
    groups.delete("quote");
    const entry = { blocks: [{ id: "row-1", title: "untyped" }] };

    await applyComponentReadAccess(entry, schema, groups, caller);

    expect(entry.blocks).toEqual([{}]);
  });

  it("withholds the field groups inside a version's block whose fields are not known", async () => {
    const price = () => ({
      _componentType: "price",
      label: "a",
      note: "S-1",
    });
    const entry = {
      blocks: [
        {
          _componentType: "card",
          caption: "c",
          box: { size: 1, price: price() },
          text: JSON.stringify({ size: 2, price: price() }),
          list: [price(), { size: 3 }],
          inner: price(),
        },
      ],
    };

    const schema = fields({
      name: "blocks",
      type: "component",
      components: ["hero"],
      repeatable: true,
    });
    const groups = new Map([["hero", fields({ name: "title", type: "text" })]]);
    const before = structuredClone(entry);

    await applyComponentReadAccess(entry, schema, groups, caller);

    expect(entry.blocks).toEqual([
      {
        _componentType: "card",
        caption: "c",
        box: { size: 1 },
        text: JSON.stringify({ size: 2 }),
        list: [{}, { size: 3 }],
      },
    ]);
    expect([...nestedWithheldPaths(before, entry, schema, groups)]).toEqual([
      "blocks.0.inner",
    ]);
  });

  it("judges a container a version holds as text like any other, at every depth", async () => {
    const { groups } = zone();
    const holder = fields({
      name: "held",
      type: "component",
      component: "card",
    });
    groups.set("holder", holder);
    const card = (title: string) => ({ title, secret: "S-1" });
    // Laid out by hand: text in which nothing is withheld is kept as it is, byte for byte.
    const untouched = '{ "held" : {"title":"kept"} }';
    const entry: Record<string, unknown> = {
      box: JSON.stringify({
        outer: JSON.stringify({ held: JSON.stringify(card("deep")) }),
      }),
      cards: JSON.stringify([card("one"), card("two")]),
      plain: untouched,
      title: '{"a": 1',
    };

    await applyComponentReadAccess(
      entry,
      fields(
        {
          name: "box",
          type: "group",
          fields: [{ name: "outer", type: "component", component: "holder" }],
        },
        {
          name: "cards",
          type: "component",
          component: "card",
          repeatable: true,
        },
        { name: "plain", type: "component", component: "holder" },
        { name: "title", type: "text" }
      ),
      groups,
      caller
    );

    expect(entry).toEqual({
      box: JSON.stringify({
        outer: JSON.stringify({ held: JSON.stringify({ title: "deep" }) }),
      }),
      cards: JSON.stringify([{ title: "one" }, { title: "two" }]),
      plain: untouched,
      title: '{"a": 1',
    });
  });

  it("judges a version's single component by the type it was captured under", async () => {
    // The field now names `plain`; the snapshot was captured under `card`,
    // whose rule still withholds what the snapshot holds.
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    registerFieldFunctions("fieldGroup", "plain", [
      { name: "title", type: "text" },
    ]);
    const snapshot = {
      hero: { _componentType: "card", title: "a", secret: "S-1" },
    };

    await applyComponentReadAccess(
      snapshot,
      fields({ name: "hero", type: "component", component: "plain" }),
      new Map(),
      caller
    );

    expect(snapshot.hero).not.toHaveProperty("secret");
    expect(snapshot.hero.title).toBe("a");
  });
});

describe("keepWhatAllKept", () => {
  it("keeps what every copy holds", () => {
    const value = { rows: [{ a: 1, b: 2, c: 3 }], box: { a: 1, b: 2 }, d: 4 };

    keepWhatAllKept(value, [
      { rows: [{ b: 2, c: 3 }], box: { a: 1, b: 2 }, d: 4 },
      { rows: JSON.stringify([{ a: 1, c: 3 }]), box: { a: 1, b: 2 }, d: 4 },
      { rows: [{ a: 1, b: 2, c: 3 }], box: { a: 1 } },
    ]);

    expect(value).toEqual({ rows: [{ c: 3 }], box: { a: 1 } });
  });

  it.each([
    ["a list with a copy that is an object", [{ a: 1 }], { a: 1 }, []],
    ["a list with a shorter copy", [{ a: 1 }, "b"], [{ a: 1 }], []],
    ["an object with a copy that is a list", { a: 1 }, [{ a: 1 }], {}],
    ["an object with a copy that is text", { a: 1 }, "a", {}],
    ["JSON text with a copy that is not JSON", '{"a":1}', "a", "{}"],
  ])("withholds %s", (_name, held, copy, left) => {
    for (const copies of [
      [copy, held],
      [held, copy],
    ]) {
      const value: Record<string, unknown> = { box: structuredClone(held) };
      keepWhatAllKept(
        value,
        copies.map(box => ({ box }))
      );
      expect(value).toEqual({ box: left });
    }
  });
});

describe("malformed and serialized values", () => {
  const card = { name: "hero", type: "component", component: "card" };

  it("withholds a live field-group value that is not an instance", async () => {
    // A hook may replace a field-group value, or one instance of a list, with
    // a value that is not an instance at all, such as a denied field copied
    // out of it. No field group's rules can judge that, so it is withheld.
    registerFieldFunctions("fieldGroup", "card", [
      { name: "title", type: "text" },
      { name: "secret", type: "text", access: denied },
    ]);
    const entry: Record<string, unknown> = {
      hero: "S-1",
      list: [{ title: "a", secret: "S-2" }, "S-3"],
      text: JSON.stringify("S-4"),
    };

    await applyComponentReadAccess(
      entry,
      fields(
        card,
        { ...card, name: "list", repeatable: true },
        { ...card, name: "text" }
      ),
      new Map(),
      { ...caller, declaredComponentDecides: true }
    );

    expect(JSON.stringify(entry)).not.toMatch(/S-\d/);
    expect(entry.list).toEqual([{ title: "a" }]);
  });

  it("reports a withheld path inside a container held as JSON text", () => {
    const before = {
      meta: JSON.stringify({ hero: { title: "a", secret: "S-1" } }),
    };
    const after = { meta: JSON.stringify({ hero: { title: "a" } }) };

    const paths = nestedWithheldPaths(
      before,
      after,
      fields({ name: "meta", type: "group", fields: [card] }),
      new Map([["card", fields({ name: "title" }, { name: "secret" })]])
    );

    expect([...paths]).toEqual(["meta.hero.secret"]);
  });

  it("names a list row by its index, and a single group or instance by none", () => {
    // The second row lost the field, the first kept it; a value that is not
    // a row still holds its place, so the row after it is index 2, as the
    // stored list and the admin's form both count it. A list held as JSON
    // text is counted the same way.
    const rows = (secret: boolean) => [
      { title: "a", secret: "S-1" },
      secret ? { title: "b", secret: "S-2" } : { title: "b" },
      "not a row",
      secret ? { title: "c", secret: "S-3" } : { title: "c" },
    ];
    const before = {
      items: rows(true),
      text: JSON.stringify(rows(true)),
      banner: { title: "a", secret: "S-4" },
    };
    const after = {
      items: rows(false),
      text: JSON.stringify(rows(false)),
      banner: { title: "a" },
    };
    const inner = [{ name: "title" }, { name: "secret" }];

    const paths = nestedWithheldPaths(
      before,
      after,
      fields(
        { name: "items", type: "repeater", fields: inner },
        { name: "text", type: "repeater", fields: inner },
        { name: "banner", type: "group", fields: inner }
      ),
      new Map()
    );

    expect([...paths].sort()).toEqual([
      "banner.secret",
      "items.1.secret",
      "items.3.secret",
      "text.1.secret",
      "text.3.secret",
    ]);
  });

  // A non-repeatable component populated from its own table arrives as a
  // one-element array, and still holds one value.
  const hero = { name: "hero", type: "component", component: "card" };
  const heroFields = new Map([
    [
      "card",
      fields({ name: "title", type: "text" }, { name: "secret", type: "text" }),
    ],
  ]);
  const heroBefore = { hero: [{ title: "a", secret: "S-1" }] };
  const heroAfter = { hero: [{ title: "a" }] };

  it("names a single component by none, even when it arrives as a one-element array", () => {
    expect([
      ...nestedWithheldPaths(heroBefore, heroAfter, fields(hero), heroFields),
    ]).toEqual(["hero.secret"]);
  });

  it("names a field where the comparison looks for it", () => {
    // The two read one path: what the redaction names, the comparison finds,
    // so the field is hidden in its place and the comparison says it is
    // incomplete, rather than leaving it out as a field never held.
    const withheld = nestedWithheldPaths(
      heroBefore,
      heroAfter,
      fields(hero),
      heroFields
    );
    const diff = computeVersionDiff(
      heroAfter,
      heroAfter,
      fields({
        ...hero,
        componentFields: heroFields.get("card"),
      }),
      {
        componentRulesApplied: true,
        withheldFrom: withheld,
        withheldTo: withheld,
      }
    );

    expect(JSON.stringify(diff.fields)).toContain('"kind":"hidden"');
    expect(diff.incomplete).toBe(true);
  });
});

describe("fieldsCarryingReadRules", () => {
  it("finds a rule in a component nested in another component's group", () => {
    registerFieldFunctions("fieldGroup", "inner", [
      { name: "secret", type: "text", access: denied },
    ]);
    const components = new Map<string, FieldConfig[]>([
      [
        "outer",
        fields({
          name: "box",
          type: "group",
          fields: [{ name: "inside", type: "component", component: "inner" }],
        }),
      ],
      ["inner", fields({ name: "secret", type: "text" })],
    ]);

    expect(
      fieldsCarryingReadRules(
        "collection",
        fields(
          { name: "title", type: "text" },
          { name: "hero", type: "component", component: "outer" }
        ),
        components,
        "posts"
      )
    ).toEqual(["hero"]);
  });

  it("finds a rule in a component held by the entity's own group", () => {
    registerFieldFunctions("fieldGroup", "inner", [
      { name: "secret", type: "text", access: denied },
    ]);
    const components = new Map<string, FieldConfig[]>([
      ["inner", fields({ name: "secret", type: "text" })],
    ]);

    expect(
      fieldsCarryingReadRules(
        "collection",
        fields(
          { name: "title", type: "text" },
          {
            name: "meta",
            type: "group",
            fields: [{ name: "card", type: "component", component: "inner" }],
          }
        ),
        components,
        "posts"
      )
    ).toEqual(["meta"]);
  });
});

describe("a container that reaches itself", () => {
  // Raw config a plugin contributes is checked for field types only, so an
  // unnamed container whose fields include itself reaches the history walks.
  function cyclic(): FieldConfig[] {
    const layout: Record<string, unknown> = { type: "row", fields: [] };
    const banner: Record<string, unknown> = {
      name: "banner",
      type: "component",
      component: "card",
    };
    layout.fields = [banner, layout];
    const group: Record<string, unknown> = { name: "meta", type: "group" };
    group.fields = [group];
    return fields(layout, group);
  }

  it("is walked once per path, by every history walk", async () => {
    registerFieldFunctions("fieldGroup", "card", [
      { name: "secret", type: "text", access: denied },
    ]);
    const shape = cyclic();
    const components = new Map([
      ["card", fields({ name: "secret", type: "text" })],
    ]);
    const entry = { banner: { secret: "S" }, meta: {} };
    const before = structuredClone(entry);

    await applyComponentReadAccess(entry, shape, components, caller);
    expect(entry.banner).toEqual({});
    expect([...nestedWithheldPaths(before, entry, shape, components)]).toEqual([
      "banner.secret",
    ]);
    expect(
      fieldsCarryingReadRules("collection", shape, components, "posts")
    ).toEqual(["banner"]);
  });
});

describe("applyComponentReadAccess over a language's held text", () => {
  const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
  const plain = [
    { name: "words", type: "text" },
    { name: "note", type: "text" },
    { name: "meta", type: "group", fields: [{ name: "note", type: "text" }] },
  ];
  const zone = fields({
    name: "items",
    type: "component",
    components: ["plain", "card"],
    repeatable: true,
  });
  const known = new Map([
    ["plain", plain as unknown as FieldConfig[]],
    ["card", plain as unknown as FieldConfig[]],
  ]);
  const read = async (entry: Record<string, unknown>) => {
    await applyComponentReadAccess(entry, zone, known, caller);
    return entry;
  };

  it("asks the rules of a field group the field doesn't offer where the text names none", async () => {
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "note", type: "text", access: denied },
    ]);
    expect(
      await read({
        items: { [X]: { words: "w", note: "n", meta: { note: "n" } } },
      })
    ).toEqual({ items: { [X]: { words: "w", meta: {} } } });
    clearFieldFunctions();
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "note", type: "text", access: { read: () => true } },
    ]);
    const whole = { items: { [X]: { words: "w", note: "n" } } };
    expect(await read(structuredClone(whole))).toEqual(whole);
  });

  it("judges text as naming no field group whichever it names, and leaves the name", async () => {
    registerFieldFunctions("fieldGroup", "card", [
      { name: "note", type: "text", access: denied },
    ]);
    for (const type of ["plain", "card", "gone"]) {
      const named = (values: Record<string, unknown>) => ({
        items: { [X]: { _componentType: type, words: "w", ...values } },
      });
      expect(await read(named({ note: "n", undeclared: "u" })), type).toEqual(
        named({})
      );
    }
  });

  // Kept without its row, whose values only a rule given them can read. The rules are of a field
  // group the field doesn't offer; those it offers leave the name open.
  describe("kept by its row's id", () => {
    type Rule = (asked: {
      id?: unknown;
      data?: Record<string, unknown>;
      user?: { id?: unknown };
    }) => boolean | Promise<boolean>;
    const shownBy = async (note: Rule) => {
      registerFieldFunctions("fieldGroup", "quote", [
        { name: "note", type: "text", access: { read: note } },
      ]);
      const entry = {
        items: { [X]: { note: "n", id: "a value", words: "old" } },
      };
      await read(entry);
      return "note" in entry.items[X];
    };

    it.each<[string, Rule]>([
      ["a value", ({ data }) => data?.rank !== 7],
      ["a value the text holds", ({ data }) => data?.words === "old"],
      ["whether one is there", ({ data }) => !("rank" in data!)],
      ["its keys", ({ data }) => Object.keys(data!).length < 9],
      ["a copy", ({ data }) => ({ ...data }).rank === undefined],
      [
        "a descriptor",
        ({ data }) => !Object.getOwnPropertyDescriptor(data, "rank"),
      ],
      ["its JSON", ({ data }) => !JSON.stringify(data).includes("rank")],
      [
        "a symbol",
        ({ data }) =>
          (data as Record<symbol, unknown>)[Symbol.iterator] === undefined,
      ],
      ["the row's id", ({ id }) => id !== "x"],
      [
        "a value, its error caught",
        ({ data }) => {
          try {
            return (data!.rank as { of: unknown }).of === undefined;
          } catch {
            return true;
          }
        },
      ],
      [
        "a value, later",
        async ({ data }) => {
          await Promise.resolve();
          return data?.rank === undefined;
        },
      ],
    ])("is kept back by a rule that reads %s", async (_what, rule) => {
      expect(await shownBy(rule)).toBe(false);
    });

    it.each<[string, Rule]>([
      ["allows by who asks", ({ user }) => user?.id === "reader"],
      [
        "allows who asks before it would read the row",
        ({ user, data }) => user?.id === "reader" || data?.rank === 1,
      ],
      [
        "is handed the row and reads nothing of it",
        ({ data }) => data !== null,
      ],
    ])("is shown by a rule that %s", async (_what, rule) => {
      expect(await shownBy(rule)).toBe(true);
    });

    it("is one value where it is a rich text, whatever its nodes hold", async () => {
      registerFieldFunctions("fieldGroup", "quote", [
        { name: "text", type: "text", access: denied },
        { name: "url", type: "text", access: denied },
      ]);
      // Made anew each time: what is read is changed in place.
      const body = (link: Record<string, unknown> = {}) => ({
        root: { type: "root", children: [{ type: "link", ...link }] },
      });
      const said = { url: "/u", text: "said" };
      const held = (words: unknown, note: unknown) => ({
        items: { [X]: { words, note } },
      });
      expect(
        await read(held(body(said), { ...body(said), text: "beside" }))
      ).toEqual(held(body(said), body()));
    });
  });
});

describe("withholdUnplaced", () => {
  const kept = { note: "n" };
  const without = (entry: Record<string, unknown>) => {
    withholdUnplaced(entry);
    return entry;
  };

  it.each<[string, unknown, unknown]>([
    ["at the top", { [UNPLACED]: kept, open: "o" }, { open: "o" }],
    [
      "in a list in a group",
      { of: [{ [UNPLACED]: kept }, { open: "o" }] },
      { of: [{}, { open: "o" }] },
    ],
    [
      "in JSON text, which stays text",
      JSON.stringify({ of: { [UNPLACED]: kept, open: "o" } }),
      JSON.stringify({ of: { open: "o" } }),
    ],
    [
      "in JSON text in JSON text",
      JSON.stringify([JSON.stringify({ [UNPLACED]: kept })]),
      JSON.stringify([JSON.stringify({})]),
    ],
  ])("removes what is laid on nothing: %s", (_where, value, left) => {
    expect(without({ value })).toEqual({ value: left });
  });

  it("leaves everything else as it is", () => {
    const entry = () => ({
      spaced: '{ "a" : 1 }',
      broken: `{"${UNPLACED}":`,
      named: `${UNPLACED}`,
      near: { "~unplaced ": kept },
      none: null,
      at: new Date(0),
    });
    expect(without(entry())).toEqual(entry());
    expect(without({ ...entry(), [UNPLACED]: kept })).toEqual(entry());
  });
});
