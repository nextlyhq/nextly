/**
 * What of a stored snapshot may be resubmitted.
 *
 * Two of these are load-bearing for reasons that are not obvious from the call
 * site: nothing downstream removes a key the schema no longer has, and a
 * snapshot that names no locale carries per-locale values belonging to none.
 */
import { describe, it, expect } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import { UNPLACED } from "../../i18n/shared-structure";
import {
  buildRestorePayload,
  restoreLocaleIsUnknown,
} from "../restore-snapshot";

import {
  TEXTS_RECORDED_FIELDS,
  WITH_TEXTS,
  WITHOUT_TEXTS,
} from "./helpers/texts-recorded-cases";

const fields = [
  { name: "title", type: "text" },
  { name: "body", type: "richText" },
] as FieldConfig[];

/**
 * A component schema map. Components are unlocalized and resolvable unless a
 * test says otherwise; `unresolved` models a slug whose schema is gone.
 */
function componentSchemasOf(
  entries: Record<string, FieldConfig[]>,
  localized: string[] = [],
  unresolved: string[] = []
) {
  return new Map(
    Object.entries(entries).map(([slug, fields]) => [
      slug,
      {
        fields,
        localized: localized.includes(slug),
        resolved: !unresolved.includes(slug),
      },
    ])
  );
}

describe("buildRestorePayload", () => {
  it("keeps the values of fields the schema still has", () => {
    const { payload } = buildRestorePayload(
      { title: "Hello", body: { root: {} } },
      fields
    );

    expect(payload).toEqual({ title: "Hello", body: { root: {} } });
  });

  it.each([["checkbox"], ["boolean"]])(
    "reads a stored %s as true or false, and leaves any other value to validation",
    type => {
      const booleanFields = [
        { name: "locked", type },
        { name: "shown", type },
        { name: "odd", type },
        { name: "box", type: "group", fields: [{ name: "flag", type }] },
      ] as FieldConfig[];

      const { payload } = buildRestorePayload(
        { locked: 1, shown: "0", odd: "yes", box: { flag: 1 } },
        booleanFields
      );

      expect(payload).toEqual({
        locked: true,
        shown: false,
        odd: "yes",
        box: { flag: true },
      });
    }
  );

  it("does not report the first-publication marker as a dropped field", () => {
    // A versioned status-enabled document's snapshot carries the marker. It is a system column,
    // not a user field, so restoring must neither write it back nor count it as lost — a complete
    // restore reported as partial sends the operator looking for data that was never missing.
    const markerFields = [{ name: "title", type: "text" }] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      {
        title: "Hello",
        firstPublishedAt: "2026-01-01T00:00:00.000Z",
        first_published_at: "2026-01-01T00:00:00.000Z",
      },
      markerFields
    );

    expect(droppedFields).toEqual([]);
    expect("firstPublishedAt" in payload).toBe(false);
    expect("first_published_at" in payload).toBe(false);
  });

  it("drops a field the schema no longer has, and reports it", () => {
    // Validation walks the schema's fields rather than the payload's keys, so
    // it ignores this; the update then names the missing column in raw SQL.
    const { payload, droppedFields } = buildRestorePayload(
      { title: "Hello", subtitle: "Gone" },
      fields
    );

    expect(payload).toEqual({ title: "Hello" });
    expect(droppedFields).toEqual(["subtitle"]);
  });

  it("never resubmits identity or ownership", () => {
    // Stripped here rather than downstream so hooks are not handed a forged
    // createdBy, and because the singles path never strips it at all.
    const { payload } = buildRestorePayload(
      {
        id: "e1",
        createdAt: "2020-01-01",
        created_by: "someone-else",
        createdBy: "someone-else",
        updatedAt: "2020-01-02",
        title: "Hello",
      },
      fields
    );

    expect(payload).toEqual({ title: "Hello" });
  });

  it("keeps the columns every document carries", () => {
    // `title` and `slug` are synthesized as columns when the schema declares no
    // field of that name, so they are always writable even though the field
    // list does not mention them.
    const { payload, droppedFields } = buildRestorePayload(
      { title: "Hello", status: "draft", slug: "hello" },
      [{ name: "body", type: "text" }] as FieldConfig[]
    );

    expect(payload).toMatchObject({
      title: "Hello",
      slug: "hello",
      status: "draft",
    });
    expect(droppedFields).toEqual([]);
  });

  it("drops status when the entity no longer has it", () => {
    // Turning draft/published off drops the column, so a snapshot from before
    // still names it and sending it would fail the whole restore.
    const { payload, droppedFields } = buildRestorePayload(
      { title: "Hello", status: "draft" },
      fields,
      { hasStatus: false }
    );

    expect(payload).toEqual({ title: "Hello" });
    expect(droppedFields).toEqual(["status"]);
  });

  it("does not resubmit a container holding a password", () => {
    // Capture strips passwords wherever they are, including inside a group, and
    // the update replaces a container whole — so restoring this one would wipe
    // the stored credential with the snapshot's blank.
    const withSecret = [
      {
        name: "account",
        type: "group",
        fields: [
          { name: "label", type: "text" },
          { name: "secret", type: "password" },
        ],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { account: { label: "Primary" } },
      withSecret
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["account"]);
  });

  it("does not resubmit a field that is a password now", () => {
    // The snapshot may predate the field becoming a password — a text field
    // converted later leaves a readable value in old snapshots, and restoring
    // it would overwrite the live credential.
    const withSecret = [
      { name: "title", type: "text" },
      { name: "secret", type: "password" },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { title: "Hello", secret: "was-plain-text-back-then" },
      withSecret
    );

    expect(payload).toEqual({ title: "Hello" });
    expect(droppedFields).toEqual(["secret"]);
  });

  it("still restores a container with no password in it", () => {
    const plain = [
      {
        name: "address",
        type: "group",
        fields: [{ name: "city", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload } = buildRestorePayload(
      { address: { city: "Lisbon" } },
      plain
    );

    expect(payload).toEqual({ address: { city: "Lisbon" } });
  });

  it("keeps a value that was deliberately emptied", () => {
    // Update is a merge, so a field the snapshot holds as null must be sent to
    // restore the emptied state rather than leaving the current value.
    const { payload } = buildRestorePayload({ title: null }, fields);

    expect(payload).toEqual({ title: null });
  });

  it("yields nothing for a snapshot that is not an object", () => {
    expect(buildRestorePayload("corrupt", fields)).toEqual({
      payload: {},
      droppedFields: [],
      withoutTexts: [],
    });
  });
});

describe("buildRestorePayload — layered schemas", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("keeps the children of a presentational group", () => {
    // A nameless group lays fields out; its children are stored at the top
    // level, so treating the group as one key drops every field inside it.
    const grouped = [
      {
        name: "",
        type: "group",
        fields: [{ name: "city", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { city: "Lisbon" },
      grouped,
      ctx
    );

    expect(payload).toEqual({ city: "Lisbon" });
    expect(droppedFields).toEqual([]);
  });

  it("keeps children of a presentational group nested inside another", () => {
    // Layout groups nest, so flattening one level would leave a grandchild's
    // key looking like a field the schema no longer has.
    const nestedGroups = [
      {
        name: "",
        type: "group",
        fields: [
          {
            name: "",
            type: "group",
            fields: [{ name: "city", type: "text" }],
          },
        ],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { city: "Lisbon" },
      nestedGroups,
      ctx
    );

    expect(payload).toEqual({ city: "Lisbon" });
    expect(droppedFields).toEqual([]);
  });

  it("drops a system column the entity does not have", () => {
    // A plugin collection has `slug` only when it declares it; naming a column
    // the table lacks fails the whole restore.
    const { payload, droppedFields } = buildRestorePayload(
      { title: "Hello", slug: "hello" },
      [{ name: "title", type: "text" }] as FieldConfig[],
      { hasStatus: true, hasSlug: false, hasTitle: true }
    );

    expect(payload).toEqual({ title: "Hello" });
    expect(droppedFields).toEqual(["slug"]);
  });

  it("prunes a key removed from inside a container", () => {
    // Validation walks the schema's fields, not the value's keys, so a removed
    // nested key would be written back into the JSON column untouched.
    const nested = [
      {
        name: "settings",
        type: "group",
        fields: [{ name: "kept", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { settings: { kept: "yes", removedSince: "stale" } },
      nested,
      ctx
    );

    expect(payload).toEqual({ settings: { kept: "yes" } });
    expect(droppedFields).toEqual(["settings.removedSince"]);
  });

  it("prunes removed keys inside each row of a repeater", () => {
    const rows = [
      {
        name: "items",
        type: "repeater",
        fields: [{ name: "label", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { items: [{ label: "a", gone: 1 }, { label: "b" }] },
      rows,
      ctx
    );

    expect(payload).toEqual({ items: [{ label: "a" }, { label: "b" }] });
    expect(droppedFields).toEqual(["items[0].gone"]);
  });

  it("keeps a repeater row's saved id, at any depth, and still prunes a group's", () => {
    // A row's `id` is its identity, which the write keeps, so a restore brings
    // the rows back as the same rows. A group is not a row: a stray `id` there
    // is an unknown key like any other.
    const rows = [
      {
        name: "items",
        type: "repeater",
        fields: [
          { name: "label", type: "text" },
          {
            name: "meta",
            type: "group",
            fields: [
              { name: "note", type: "text" },
              {
                name: "tags",
                type: "repeater",
                fields: [{ name: "tag", type: "text" }],
              },
            ],
          },
        ],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      {
        items: [
          {
            id: "row-1",
            label: "a",
            meta: { id: "stray", note: "n", tags: [{ id: "t1", tag: "x" }] },
          },
        ],
      },
      rows,
      ctx
    );

    expect(payload).toEqual({
      items: [
        {
          id: "row-1",
          label: "a",
          meta: { note: "n", tags: [{ id: "t1", tag: "x" }] },
        },
      ],
    });
    expect(droppedFields).toEqual(["items[0].meta.id"]);
  });

  it("skips a component whose schema holds a password", () => {
    // A component names its schema by slug rather than carrying it, so without
    // the resolved fields the walk cannot see the password inside.
    const withComponent = [
      { name: "auth", type: "component", component: "credentials" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      credentials: [{ name: "secret", type: "password" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { auth: { _componentType: "credentials" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["auth"]);
  });

  it("names a block whose text holds something told apart, never the key it is under", () => {
    const { payload, droppedFields } = buildRestorePayload(
      { lead: { words: "w", [UNPLACED]: { note: "n" } } },
      [
        { name: "lead", type: "component", component: "banner" },
      ] as FieldConfig[],
      {
        ...ctx,
        componentSchemas: componentSchemasOf({
          banner: [
            { name: "words", type: "text" },
            { name: "note", type: "text" },
          ] as FieldConfig[],
        }),
      }
    );

    expect(payload).toEqual({ lead: { words: "w" } });
    expect(droppedFields).toEqual(["lead"]);
  });

  it("emits the RESOLVED type, not whichever discriminator the loop saw last", () => {
    // 🔴 A document can carry both spellings — hand-repaired, or partially rewritten. The reader
    // already applies precedence and rejects a non-string, and that verdict is what selected the
    // schema this row was pruned against. Copying each raw entry onto the write key as the loop
    // encounters it lets INSERTION ORDER override both, so a junk value under one spelling can
    // overwrite a good value under the other — and the save path then reads the row as untyped,
    // skips it, and deletes the live instance.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];
    const schemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload } = buildRestorePayload(
      {
        blocks: [
          {
            id: "row-1",
            _fieldGroupType: "banner",
            _componentType: 42,
            heading: "Hi",
          },
        ],
      },
      zone,
      { ...ctx, componentSchemas: schemas }
    );

    expect(payload).toEqual({
      blocks: [{ id: "row-1", _componentType: "banner", heading: "Hi" }],
    });
  });

  it("normalises a discriminator captured under the other spelling onto the write key", () => {
    // 🔴 A snapshot taken after the storage rename records the type under the OTHER spelling.
    // Recognising it is not enough — the pruning below keeps only what it recognises as row
    // metadata, so an unrecognised discriminator is DROPPED and the row arrives untyped. The
    // save path skips an untyped dynamic-zone row and then deletes the live instance that was
    // not in the incoming set, which turns a restore into a deletion.
    //
    // Emitting it under the CURRENT spelling rather than copying the key verbatim is what makes
    // the payload writable: the save path consumes exactly one spelling.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];
    const schemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ id: "row-1", _fieldGroupType: "banner", heading: "Hi" }] },
      zone,
      { ...ctx, componentSchemas: schemas }
    );

    expect(payload).toEqual({
      blocks: [{ id: "row-1", _componentType: "banner", heading: "Hi" }],
    });
    // The discriminator was carried, not quietly discarded as an unknown key.
    expect(droppedFields).toEqual([]);
  });

  it("keeps a component instance id so the row is updated, not replaced", () => {
    // The save path uses the id to update the existing row; without it a
    // restore deletes and reinserts instances, taking their per-locale
    // companion rows and other row-scoped state with them.
    const withComponent = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload } = buildRestorePayload(
      {
        blocks: [
          { id: "row-1", _componentType: "banner", heading: "Hi", gone: 1 },
        ],
      },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [{ id: "row-1", _componentType: "banner", heading: "Hi" }],
    });
  });

  it("drops a component instance whose type is no longer allowed", () => {
    // The save path skips an instance of a type the field no longer permits and
    // then deletes the live instances that were not incoming — so resubmitting
    // one would clear the field rather than leave it alone.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      {
        blocks: [
          { _componentType: "banner", heading: "Kept" },
          { _componentType: "retired", heading: "Gone" },
        ],
      },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [{ _componentType: "banner", heading: "Kept" }],
    });
    expect(droppedFields).toEqual(["blocks[1] (retired)"]);
  });

  it("drops the whole field when no instance is still allowed", () => {
    // Submitting an empty set would read as "remove everything", which is a
    // different and more destructive claim than "this part could not come back".
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ _componentType: "retired", heading: "Gone" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });

  it("keeps a component's type discriminator when pruning it", () => {
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload } = buildRestorePayload(
      { hero: { _componentType: "banner", heading: "Hi", gone: 1 } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      hero: { heading: "Hi" },
    });
  });
});

describe("buildRestorePayload with an unknown locale", () => {
  const ctx = {
    hasStatus: true,
    hasSlug: true,
    hasTitle: true,
    localeUnknown: true,
  };

  it("restores shared fields and reports the per-locale ones", () => {
    // `body` is richText, which localizes by default once the entity does, so
    // its snapshot value belongs to no locale. `views` is shared and applies.
    const mixed = [
      { name: "body", type: "richText" },
      { name: "views", type: "number" },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { body: { root: {} }, views: 12 },
      mixed,
      ctx
    );

    expect(payload).toEqual({ views: 12 });
    expect(droppedFields).toEqual(["body"]);
  });

  it("honors an explicit localized:false over the per-type default", () => {
    const shared = [
      { name: "sku", type: "text", localized: false },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { sku: "A-1" },
      shared,
      ctx
    );

    expect(payload).toEqual({ sku: "A-1" });
    expect(droppedFields).toEqual([]);
  });

  it("holds back status, which a localized entity also keeps per locale", () => {
    const shared = [{ name: "views", type: "number" }] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { status: "published", views: 3 },
      shared,
      ctx
    );

    expect(payload).toEqual({ views: 3 });
    expect(droppedFields).toEqual(["status"]);
  });

  it("holds back a component that stores its own values per locale", () => {
    // A localized component's tables carry per-locale rows, so an embedded
    // translatable field is no more placeable than a top-level one.
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf(
      { banner: [{ name: "heading", type: "text" }] as FieldConfig[] },
      ["banner"]
    );

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { _componentType: "banner", heading: "Hi" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["hero"]);
  });

  it("restores an unlocalized component embedded in a localized document", () => {
    // The component's own switch governs its tables. Classifying its fields by
    // the parent's switch would hold back values that are stored once and
    // restore perfectly well.
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { _componentType: "banner", heading: "Hi" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      hero: { heading: "Hi" },
    });
    expect(droppedFields).toEqual([]);
  });

  it("still applies everything when the locale is known", () => {
    const mixed = [
      { name: "body", type: "richText" },
      { name: "views", type: "number" },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { status: "published", body: { root: {} }, views: 12 },
      mixed,
      { hasStatus: true, hasSlug: true, hasTitle: true }
    );

    expect(payload).toEqual({
      status: "published",
      body: { root: {} },
      views: 12,
    });
    expect(droppedFields).toEqual([]);
  });
});

describe("buildRestorePayload with an empty component schema", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("rejects a no-longer-permitted type even when the component declares no fields", () => {
    // A component with no fields resolves to no children. Letting the value
    // through unpartitioned sends removed types to the save path, which skips
    // them and then deletes the live instances they failed to match.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ _componentType: "carousel", id: "c1" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["blocks[0] (carousel)", "blocks"]);
  });

  it("keeps a permitted instance of a component that declares no fields", () => {
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ _componentType: "banner", id: "b1" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [{ _componentType: "banner", id: "b1" }],
    });
    expect(droppedFields).toEqual([]);
  });
});

describe("restoreLocaleIsUnknown", () => {
  it("reports a known locale for an unlocalized document", () => {
    expect(restoreLocaleIsUnknown(false, null)).toBe(false);
    expect(restoreLocaleIsUnknown(false, "de")).toBe(false);
  });

  it("reports a known locale when the version names one", () => {
    expect(restoreLocaleIsUnknown(true, "de")).toBe(false);
  });

  it("reports an unknown locale when a localized version names none", () => {
    expect(restoreLocaleIsUnknown(true, null)).toBe(true);
  });
});

describe("buildRestorePayload — row metadata and retargeted components", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("drops a stale `id` key from an ordinary container", () => {
    // Row metadata is preserved for component instances because the save path
    // updates rows by id. A group is ordinary JSON, where a leftover key that
    // happens to be called `id` is exactly what this filter exists to remove.
    const withGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "caption", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { meta: { caption: "Hi", id: "left-over" } },
      withGroup,
      ctx
    );

    expect(payload).toEqual({ meta: { caption: "Hi" } });
    expect(droppedFields).toEqual(["meta.id"]);
  });

  it("still preserves the row id inside a component", () => {
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload } = buildRestorePayload(
      { hero: { _componentType: "banner", id: "row-1", heading: "Hi" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      hero: { id: "row-1", heading: "Hi" },
    });
  });

  it("drops a single-component value whose field was retargeted", () => {
    // Single-component rows are read back without `_componentType`, so the
    // allowed-slug partition cannot see the mismatch. A value that keeps no
    // field of the schema it is being restored into is the evidence.
    const withComponent = [
      { name: "hero", type: "component", component: "gallery" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      gallery: [{ name: "images", type: "json" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "row-1", heading: "Old banner heading" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("hero");
  });

  it("keeps a single-component value that still matches its schema", () => {
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "row-1", heading: "Hi" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ hero: { id: "row-1", heading: "Hi" } });
    expect(droppedFields).toEqual([]);
  });

  it("keeps a legitimately empty component instance", () => {
    // A component may declare no fields; an instance of one keeps nothing but
    // its metadata and must not be mistaken for a retargeted field.
    const withComponent = [
      { name: "spacer", type: "component", component: "divider" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      divider: [] as FieldConfig[],
    });

    const { payload } = buildRestorePayload(
      { spacer: { id: "row-1" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ spacer: { id: "row-1" } });
  });
});

describe("buildRestorePayload — schemas that no longer hold their old shape", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("drops a component whose schema no longer resolves", () => {
    // An unresolved schema cannot be inspected, so the subtree can neither be
    // pruned of keys the component has lost nor checked for a credential.
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf(
      { banner: [] as FieldConfig[] },
      [],
      ["banner"]
    );

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "row-1", heading: "Hi", token: "secret" } },
      withComponent,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["hero"]);
  });

  it("drops an undiscriminated row from a dynamic zone", () => {
    // The save path skips a row with no `_componentType` and then deletes every
    // live instance the incoming set did not name, so keeping it would clear
    // the zone. Snapshots taken while the field named a single component hold
    // exactly this shape.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ id: "row-1", heading: "Hi" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });

  it("keeps an undiscriminated value on a single-component field", () => {
    // The same shape is normal here: these rows are read back without a
    // discriminator, and this save path does not reconcile a set.
    const single = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "row-1", heading: "Hi" } },
      single,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ hero: { id: "row-1", heading: "Hi" } });
    expect(droppedFields).toEqual([]);
  });

  it("drops a container whose children have all been removed", () => {
    // Validation walks the schema's fields, not the value's keys, so the old
    // nested keys would be written straight back into the JSON column.
    const emptied = [
      { name: "meta", type: "group", fields: [] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { meta: { caption: "Removed since" } },
      emptied,
      ctx
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["meta"]);
  });

  it("still restores a scalar, which declares no child list at all", () => {
    const scalar = [{ name: "views", type: "number" }] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { views: 7 },
      scalar,
      ctx
    );

    expect(payload).toEqual({ views: 7 });
    expect(droppedFields).toEqual([]);
  });
});

describe("buildRestorePayload — per-locale content under an unlocalized parent", () => {
  const withComponent = [
    { name: "title", type: "text" },
    { name: "hero", type: "component", component: "banner" },
  ] as FieldConfig[];

  const componentSchemas = componentSchemasOf(
    { banner: [{ name: "heading", type: "text" }] as FieldConfig[] },
    ["banner"]
  );

  it("holds back the component but keeps the parent's own fields", () => {
    // The parent is not localized, so its text is stored once and restores
    // fine; the component keeps per-locale rows and cannot be placed.
    const { payload, droppedFields } = buildRestorePayload(
      { title: "Page", hero: { _componentType: "banner", heading: "Hallo" } },
      withComponent,
      {
        hasStatus: true,
        hasSlug: true,
        hasTitle: true,
        componentSchemas,
        documentLocalized: false,
        localeUnknown: true,
      }
    );

    expect(payload).toEqual({ title: "Page" });
    expect(droppedFields).toEqual(["hero"]);
  });
});

describe("buildRestorePayload — rolling a field back to empty", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  const componentSchemas = componentSchemasOf({
    banner: [{ name: "heading", type: "text" }] as FieldConfig[],
  });

  it("restores a cleared single component so the live row is removed", () => {
    // The component write paths read `null` as "delete the existing rows", so
    // this is a snapshot of a field that was cleared. Dropping it would leave
    // the live component in place and report a restore that rolled nothing
    // back.
    const single = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { hero: null },
      single,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ hero: null });
    expect(droppedFields).toEqual([]);
  });

  it("restores a cleared dynamic zone", () => {
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ blocks: [] });
    expect(droppedFields).toEqual([]);
  });

  it("still drops a zone whose every instance was filtered out", () => {
    // The opposite case, which looks identical after filtering: this value had
    // instances and lost them all, so submitting the empty result would delete
    // live content the snapshot never meant to clear.
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ _componentType: "carousel", id: "c1" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });
});

describe("buildRestorePayload — shared content under an unknown locale", () => {
  it("restores a group whose children are text on a localized document", () => {
    // A group is one JSON column on the main row, so it is shared unless the
    // group field itself is localized. Classifying it by its text children
    // would refuse content the write path applies without a locale.
    const withGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "caption", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { meta: { caption: "Shared" } },
      withGroup,
      {
        hasStatus: true,
        hasSlug: true,
        hasTitle: true,
        documentLocalized: true,
        localeUnknown: true,
      }
    );

    expect(payload).toEqual({ meta: { caption: "Shared" } });
    expect(droppedFields).toEqual([]);
  });

  describe("from a version that records no language", () => {
    const restored = (name: string, value: unknown) =>
      buildRestorePayload(
        { [name]: value },
        TEXTS_RECORDED_FIELDS as FieldConfig[],
        {
          hasStatus: true,
          hasSlug: true,
          hasTitle: true,
          documentLocalized: true,
          localeUnknown: true,
          recordsNoLanguage: true,
        }
      );

    it.each(WITHOUT_TEXTS)(
      "names $name as held without its texts, held as $value",
      ({ name, value }) => {
        const held: unknown =
          typeof value === "string" ? JSON.parse(value) : value;

        expect(restored(name, value)).toEqual({
          payload: { [name]: held },
          droppedFields: [],
          withoutTexts: [name],
        });
      }
    );

    it.each(WITH_TEXTS)("restores $name held as $value", ({ name, value }) => {
      const held: unknown =
        typeof value === "string" ? JSON.parse(value) : value;

      expect(restored(name, value)).toEqual({
        payload: { [name]: held },
        droppedFields: [],
        withoutTexts: [],
      });
    });
  });

  it("still holds back a group that contains a localized component", () => {
    const withGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "hero", type: "component", component: "banner" }],
      },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf(
      { banner: [{ name: "heading", type: "text" }] as FieldConfig[] },
      ["banner"]
    );

    const { payload, droppedFields } = buildRestorePayload(
      { meta: { hero: { _componentType: "banner", heading: "Hallo" } } },
      withGroup,
      {
        hasStatus: true,
        hasSlug: true,
        hasTitle: true,
        componentSchemas,
        documentLocalized: true,
        localeUnknown: true,
      }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toEqual(["meta"]);
  });

  it("keeps status when only an embedded component's locale is unknown", () => {
    // The document is not localized, so its status is a shared main-row value
    // that needs no locale. Holding it back would refuse a rollback that the
    // write path could apply.
    const withComponent = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];

    const componentSchemas = componentSchemasOf(
      { banner: [{ name: "heading", type: "text" }] as FieldConfig[] },
      ["banner"]
    );

    const { payload, droppedFields } = buildRestorePayload(
      { status: "draft", hero: { _componentType: "banner", heading: "Hi" } },
      withComponent,
      {
        hasStatus: true,
        hasSlug: true,
        hasTitle: true,
        componentSchemas,
        documentLocalized: false,
        localeUnknown: true,
      }
    );

    expect(payload).toEqual({ status: "draft" });
    expect(droppedFields).toEqual(["hero"]);
  });

  it("still holds back status on a localized document", () => {
    const fields = [{ name: "views", type: "number" }] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { status: "published", views: 3 },
      fields,
      {
        hasStatus: true,
        hasSlug: true,
        hasTitle: true,
        documentLocalized: true,
        localeUnknown: true,
      }
    );

    expect(payload).toEqual({ views: 3 });
    expect(droppedFields).toEqual(["status"]);
  });
});

describe("buildRestorePayload — dynamic zone rows keep their own schema", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  const zone = [
    { name: "blocks", type: "component", components: ["banner", "gallery"] },
  ] as FieldConfig[];

  // `banner` has lost `subtitle`; `gallery` still declares it.
  const componentSchemas = componentSchemasOf({
    banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    gallery: [
      { name: "heading", type: "text" },
      { name: "subtitle", type: "text" },
    ] as FieldConfig[],
  });

  it("drops a key the row's own component no longer declares", () => {
    // Pruning against every allowed component's fields at once would keep
    // `subtitle` because `gallery` still has it. The save path serializes
    // against `banner` and drops it silently, so the restore would claim to
    // have applied content it did not.
    const { payload, droppedFields } = buildRestorePayload(
      {
        blocks: [
          {
            _componentType: "banner",
            id: "b1",
            heading: "Hi",
            subtitle: "Gone from banner",
          },
        ],
      },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [{ _componentType: "banner", id: "b1", heading: "Hi" }],
    });
    expect(droppedFields).toContain("blocks[0].subtitle");
  });

  it("keeps the same key on a row whose component still declares it", () => {
    const { payload, droppedFields } = buildRestorePayload(
      {
        blocks: [
          {
            _componentType: "gallery",
            id: "g1",
            heading: "Hi",
            subtitle: "Still valid",
          },
        ],
      },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [
        {
          _componentType: "gallery",
          id: "g1",
          heading: "Hi",
          subtitle: "Still valid",
        },
      ],
    });
    expect(droppedFields).toEqual([]);
  });
});

describe("buildRestorePayload — a zone that permits nothing", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("reports instances of a zone stripped back to no allowed types", () => {
    // An empty allowlist permits nothing. Reading it as "permits anything"
    // admits every stored instance to a save path with no component to apply
    // them to, and the restore reports success having skipped the field.
    const zone = [
      { name: "blocks", type: "component", components: [] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [{ _componentType: "banner", id: "b1", heading: "Hi" }] },
      zone,
      ctx
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });

  it("reports a cleared value rather than pretending it was applied", () => {
    // Clearing looks applicable whatever the allowlist says, but the component
    // save path has no branch for a zone permitting nothing — so the clear
    // would never run and the live rows would survive a restore that reported
    // success.
    const zone = [
      { name: "blocks", type: "component", components: [] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [] },
      zone,
      ctx
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });

  it("leaves a non-component container unconstrained", () => {
    // The distinction is whether the field declares a component key at all —
    // a group names no components and must not be treated as permitting none.
    const withGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "caption", type: "text" }],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { meta: { caption: "Hi" } },
      withGroup,
      ctx
    );

    expect(payload).toEqual({ meta: { caption: "Hi" } });
    expect(droppedFields).toEqual([]);
  });
});

// A held Single's draft records a component nested in a group with its type,
// as a captured version does. What that record buys on restore, after the
// field is pointed at another component: the value is held back rather than
// written into the new component wherever a field name overlaps.
describe("buildRestorePayload — a retargeted component nested in a group", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  const componentSchemas = componentSchemasOf({
    gallery: [{ name: "heading", type: "text" }] as FieldConfig[],
  });

  // `layout.hero` named `banner` when the draft was held; it now names `gallery`.
  const layout = [
    {
      name: "layout",
      type: "group",
      fields: [{ name: "hero", type: "component", component: "gallery" }],
    },
  ] as FieldConfig[];

  it("holds back a value recorded under the component the field used to name", () => {
    const { payload, droppedFields } = buildRestorePayload(
      {
        layout: {
          hero: { _componentType: "banner", heading: "Old banner" },
        },
      },
      layout,
      { ...ctx, componentSchemas }
    );

    expect(JSON.stringify(payload)).not.toContain("Old banner");
    expect(droppedFields.join(" ")).toContain("layout");
  });

  it("admits the same value with no record, which is why the draft records it", () => {
    const { payload } = buildRestorePayload(
      { layout: { hero: { heading: "Old banner" } } },
      layout,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ layout: { hero: { heading: "Old banner" } } });
  });
});

describe("buildRestorePayload — a retargeted single component", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  const componentSchemas = componentSchemasOf({
    gallery: [{ name: "heading", type: "text" }] as FieldConfig[],
  });

  const field = [
    { name: "hero", type: "component", component: "gallery" },
  ] as FieldConfig[];

  it("reports a snapshot recorded under a different component", () => {
    // Snapshots now carry the component the field named when they were taken.
    // Without it, an overlapping field name would be pruned against the NEW
    // component and written into it — the old banner's heading landing in a
    // gallery row.
    const { payload, droppedFields } = buildRestorePayload(
      { hero: { _componentType: "banner", id: "b1", heading: "Old banner" } },
      field,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("hero");
  });

  it("restores a snapshot recorded under the component still named", () => {
    const { payload, droppedFields } = buildRestorePayload(
      { hero: { _componentType: "gallery", id: "g1", heading: "Hi" } },
      field,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      hero: { id: "g1", heading: "Hi" },
    });
    expect(droppedFields).toEqual([]);
  });

  it("still admits an older snapshot that recorded no component", () => {
    // Versions captured before the type was recorded cannot say, and refusing
    // them would break restores that work today. `retainsNothing` remains their
    // only guard, which is why the capture-side change matters.
    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "g1", heading: "Hi" } },
      field,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ hero: { id: "g1", heading: "Hi" } });
    expect(droppedFields).toEqual([]);
  });
});

describe("buildRestorePayload — clears the save path cannot apply", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };

  it("reports a cleared zone whose allowlist is now empty", () => {
    // The component save path has no branch for a zone permitting nothing, so
    // the clear would never be applied and the live rows would survive a
    // restore that reported success.
    const zone = [
      { name: "blocks", type: "component", components: [] },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [] },
      zone,
      ctx
    );

    expect(payload).toEqual({});
    expect(droppedFields).toContain("blocks");
  });

  it("still restores a clear the save path can apply", () => {
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];
    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { blocks: [] },
      zone,
      {
        ...ctx,
        componentSchemas,
      }
    );

    expect(payload).toEqual({ blocks: [] });
    expect(droppedFields).toEqual([]);
  });

  it("keeps an instance whose fields are all blank", () => {
    // A component read carries a key per column, so an instance with nothing
    // filled in is not metadata-only and must not be mistaken for one that
    // lost its schema.
    const single = [
      { name: "hero", type: "component", component: "banner" },
    ] as FieldConfig[];
    const componentSchemas = componentSchemasOf({
      banner: [{ name: "heading", type: "text" }] as FieldConfig[],
    });

    const { payload, droppedFields } = buildRestorePayload(
      { hero: { id: "r1", _componentType: "banner", heading: null } },
      single,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      hero: { id: "r1", heading: null },
    });
    expect(droppedFields).toEqual([]);
  });
});

describe("buildRestorePayload — the type marker does not reach the write", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };
  const componentSchemas = componentSchemasOf({
    banner: [{ name: "heading", type: "text" }] as FieldConfig[],
  });

  it("strips it from a component nested in a group", () => {
    // A group is one JSON column, written whole. A marker left inside would be
    // stored verbatim and then served by every ordinary read of the document.
    const insideGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "hero", type: "component", component: "banner" }],
      },
    ] as FieldConfig[];

    const { payload } = buildRestorePayload(
      { meta: { hero: { _componentType: "banner", heading: "Hi" } } },
      insideGroup,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ meta: { hero: { heading: "Hi" } } });
  });

  it("withholds the whole container when a nested component is refused", () => {
    // Dropping the marker from the payload must not stop it selecting the
    // schema this value is pruned against. And the container has to be held
    // back entirely: it is written as one JSON value, so submitting `meta`
    // without `hero` would delete the live nested component rather than report
    // that it could not be applied.
    const insideGroup = [
      {
        name: "meta",
        type: "group",
        fields: [
          { name: "summary", type: "text" },
          { name: "hero", type: "component", component: "banner" },
        ],
      },
    ] as FieldConfig[];

    const { payload, droppedFields } = buildRestorePayload(
      {
        meta: {
          summary: "Still here",
          hero: { _componentType: "gallery", heading: "Old" },
        },
      },
      insideGroup,
      { ...ctx, componentSchemas }
    );

    expect(payload.meta).toBeUndefined();
    expect(droppedFields).toContain("meta");
  });

  it("keeps it on a dynamic zone's rows, which the save path reads back", () => {
    const zone = [
      { name: "blocks", type: "component", components: ["banner"] },
    ] as FieldConfig[];

    const { payload } = buildRestorePayload(
      { blocks: [{ _componentType: "banner", id: "b1", heading: "Hi" }] },
      zone,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      blocks: [{ _componentType: "banner", id: "b1", heading: "Hi" }],
    });
  });
});

describe("buildRestorePayload — a component that declares no fields", () => {
  const ctx = { hasStatus: true, hasSlug: true, hasTitle: true };
  // A component may legitimately declare nothing, which leaves the walk with no
  // children to recurse into.
  const componentSchemas = componentSchemasOf({ empty: [] as FieldConfig[] });

  it("still strips the marker from one nested in a group", () => {
    const insideGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "inner", type: "component", component: "empty" }],
      },
    ] as FieldConfig[];

    const { payload } = buildRestorePayload(
      { meta: { inner: { _componentType: "empty" } } },
      insideGroup,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({ meta: { inner: {} } });
  });

  it("keeps it on an empty dynamic zone's rows", () => {
    const insideGroup = [
      {
        name: "meta",
        type: "group",
        fields: [{ name: "blocks", type: "component", components: ["empty"] }],
      },
    ] as FieldConfig[];

    const { payload } = buildRestorePayload(
      { meta: { blocks: [{ _componentType: "empty", id: "b1" }] } },
      insideGroup,
      { ...ctx, componentSchemas }
    );

    expect(payload).toEqual({
      meta: { blocks: [{ _componentType: "empty", id: "b1" }] },
    });
  });
});
