/**
 * The document-level field-group pass a promotion and a held draft run: which
 * operation each instance is judged by.
 *
 * An instance in its own table that the live document does not hold is new,
 * so the save will create it, and the field groups held inline inside it are
 * created with it: the pass must ask them the create question the save asks.
 *
 * Also the opener a save judges its read rules through: the document the rules
 * are served must be the one an ordinary read serves.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../schema/field-types/field-type-registry";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import {
  applyFieldGroupWriteAccessToDocument,
  keptPairs,
  openStoredDocumentBuilder,
} from "../field-group-write-access";
import type { FieldGroupFieldsBySlug } from "../field-group-instances";

afterEach(() => {
  clearFieldFunctions();
  clearFieldTypes();
});

const noFieldGroups: FieldGroupFieldsBySlug = { get: () => undefined };

function fields(...defs: Record<string, unknown>[]): FieldConfig[] {
  return defs as unknown as FieldConfig[];
}

const CHECKED = {
  overrideAccess: false,
  user: { id: "u1" },
  grants: () => Promise.resolve({ permissions: [], roles: [] }),
};

describe("applyFieldGroupWriteAccessToDocument", () => {
  it("judges a field group held inline in a new instance as created", async () => {
    // `secret` may be changed by any update but set by no create.
    registerFieldFunctions("fieldGroup", "innerx", [
      { name: "secret", access: { create: () => false } },
    ]);
    const schemas = new Map<string, readonly FieldConfig[]>([
      [
        "outerx",
        fields(
          { name: "heading", type: "text" },
          {
            name: "box",
            type: "group",
            fields: [{ name: "inner", type: "component", component: "innerx" }],
          }
        ),
      ],
      ["innerx", fields({ name: "secret", type: "text" })],
    ]);
    const document: Record<string, unknown> = {
      one: { heading: "h", box: { inner: { secret: "S" } } },
    };

    await applyFieldGroupWriteAccessToDocument({
      document,
      fields: fields({ name: "one", type: "component", component: "outerx" }),
      fieldGroupFields: schemas,
      access: CHECKED,
      // Live holds no instance, so `one` is new.
      live: {},
    });

    expect(document).toEqual({ one: { heading: "h", box: { inner: {} } } });
  });

  it("does not take an instance in one field for one stored in another", async () => {
    // Fields `a` and `b` hold the same field group. A new instance in `b`
    // sent with the id of `a`'s stored instance is still new: the save looks
    // for it among `b`'s own rows, finds none, and creates it.
    registerFieldFunctions("fieldGroup", "notey", [
      { name: "secret", access: { create: () => false } },
    ]);
    const schemas = new Map<string, readonly FieldConfig[]>([
      ["notey", fields({ name: "secret", type: "text" })],
    ]);
    const list = (name: string) => ({
      name,
      type: "component",
      component: "notey",
      repeatable: true,
    });
    const document: Record<string, unknown> = {
      a: [],
      b: [{ id: "x-1", secret: "S" }],
    };

    await applyFieldGroupWriteAccessToDocument({
      document,
      fields: fields(list("a"), list("b")),
      fieldGroupFields: schemas,
      access: CHECKED,
      live: { a: [{ id: "x-1", secret: "stored" }], b: [] },
    });

    expect(document.b).toEqual([{ id: "x-1" }]);
  });
});

describe("the opener a save judges its rules through", () => {
  it("preserves an object-valued scalar the schema stores as a value", () => {
    // A date the row carries as a Date: an ordinary read serves it as the
    // Date it is, never as the empty object a record descent would rebuild
    // out of an object with no enumerable keys of its own.
    const when = new Date("2026-12-05T10:00:00.000Z");
    const fields = [
      { name: "when", type: "date" },
      {
        name: "card",
        type: "group",
        fields: [{ name: "note", type: "text" }],
      },
    ] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )({
      when,
      card: { note: "n" },
    });
    expect(opened.when).toBe(when);
    expect(opened.card).toEqual({ note: "n" });
  });

  it("reads a legacy bare component reference as the one-item list a read serves", () => {
    // A component many-to-many column that still carries a single legacy id:
    // the text is opened, and the reference reads as the one-element list an
    // ordinary read serves, not as the string the column held.
    const fields = [
      {
        name: "tags",
        type: "relationship",
        relationTo: "tag-targets",
        options: { relationType: "manyToMany" },
      },
    ] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )({
      tags: '"t1"',
    });
    expect(opened.tags).toEqual(["t1"]);
  });

  it("opens a declared JSON storage primitive's text for the rules", () => {
    // A plugin type whose storage primitive is JSON: its stored text reaches
    // the rules as the document it holds, as an ordinary read serves it.
    registerFieldType({
      type: "payloadjson",
      storage: "json",
      component: "@test/payloadjson/admin#Payload",
    });
    const fields = [
      { name: "payload", type: "payloadjson" },
    ] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )({
      payload: '{"key":"value"}',
    });
    expect(opened.payload).toEqual({ key: "value" });
  });

  it("keeps a text field's stored text, and text it holds that parses", () => {
    const fields = [{ name: "note", type: "text" }] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )({
      note: '{"key":"value"}',
    });
    expect(opened.note).toBe('{"key":"value"}');
  });

  it("keeps a contributed hasMany field's scalar as the storage stores it", () => {
    // A contributed type's hasMany option names nothing about its storage:
    // the storage classifier keeps the scalar its primitive declares, and an
    // ordinary read serves the scalar, so the save judges it as one — the
    // stored text stays the text it is, beside the container its rule hides.
    registerFieldType({
      type: "taglist",
      storage: "text",
      component: "@test/taglist/admin#TagList",
    });
    const fields = [
      { name: "taglist", type: "taglist", hasMany: true },
      {
        name: "card",
        type: "group",
        fields: [{ name: "note", type: "text" }],
      },
    ] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )({
      taglist: '{"key":"value"}',
      card: { note: "n", secret: "s" },
    });
    expect(opened.taglist).toBe('{"key":"value"}');
    expect(opened.card).toEqual({ note: "n", secret: "s" });
  });

  it("rebuilds a stored __proto__ key as the key it is, not a prototype", () => {
    // A JSON document can carry "__proto__" as an own key (JSON.parse makes
    // one), so the rebuilt container must hold it as a key, with the
    // accumulator's prototype untouched.
    const fields = [
      {
        name: "card",
        type: "group",
        fields: [{ name: "note", type: "text" }],
      },
    ] as unknown as FieldConfig[];
    const opened = openStoredDocumentBuilder(
      fields,
      noFieldGroups
    )(JSON.parse('{"card":{"note":"n","__proto__":{"polluted":true}}}'));
    const card = opened.card as Record<string, unknown>;
    expect(Object.getPrototypeOf(card)).toBe(Object.prototype);
    expect(Object.keys(card)).toContain("__proto__");
    expect(card.note).toBe("n");
  });
});

describe("the stored instance each sent instance updates in place", () => {
  const list = { holdsOne: false, zone: false, slugOf: () => "card" };

  it("pairs a list's instances by id and occurrence: a repeat past the stored ones pairs with none", () => {
    // A copy sent under a stored instance's id is a new instance: paired with nothing, it takes
    // nothing of the stored one, a value its writer may not change least of all.
    const stored = { id: "a", words: "one", secret: "S" };
    const first = { id: "a", words: "one" };
    const copy = { id: "a", words: "copy" };
    expect(keptPairs([first, copy], [stored], list)).toEqual([[first, stored]]);
    // Two stored under one id pair in turn, and the third sent pairs with none.
    const again = { id: "a", words: "two", secret: "T" };
    expect(
      keptPairs([first, copy, { id: "a" }], [stored, again], list)
    ).toEqual([
      [first, stored],
      [copy, again],
    ]);
  });

  it("pairs a field's one instance with the stored one whatever id it is sent with", () => {
    const stored = { id: "a", secret: "S" };
    const sent = { words: "no id" };
    expect(keptPairs(sent, [stored], { ...list, holdsOne: true })).toEqual([
      [sent, stored],
    ]);
  });
});
