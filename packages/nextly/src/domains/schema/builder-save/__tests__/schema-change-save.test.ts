// A field change's answers are matched to the field whose own column an event names, so a
// camelCase field (one a plugin or the API declared) is filled or made optional by its own name,
// and an answer naming another table or no field of the collection is refused.

import { describe, expect, it } from "vitest";

import type { UiSchemaManifest } from "../../../../schemas/_zod/ui-schema";
import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import {
  saveOfSchemaChange,
  type SchemaChangeAnswers,
} from "../schema-change-save";

const definition: UiSchemaManifest = {
  version: 1,
  collections: [],
  singles: [],
  components: [],
};

const fields = [
  { name: "firstName", type: "text", required: true },
  { name: "lastName", type: "text", required: true },
] as FieldDefinition[];

const change = (answers: SchemaChangeAnswers) =>
  saveOfSchemaChange({
    slug: "people",
    table: "dc_people",
    definition,
    row: { fields: [] },
    fields,
    localized: false,
    answers,
    junctions: { up: [], down: [] },
    keys: { before: [], after: [] },
  });

describe("a field change's answers", () => {
  it("fill and make optional a field inside a group with no name, a column of the row", () => {
    const { save, fields: saved } = saveOfSchemaChange({
      slug: "people",
      table: "dc_people",
      definition,
      row: { fields: [] },
      fields: [
        {
          type: "group",
          label: "Name",
          fields: [
            { name: "firstName", type: "text", required: true },
            { name: "lastName", type: "text", required: true },
          ],
        } as unknown as FieldDefinition,
      ],
      localized: false,
      answers: {
        eventResolutions: [
          {
            kind: "provide_default",
            eventId: "add_required_field_no_default:dc_people.first_name",
            value: "Ann",
          },
          {
            kind: "make_optional",
            eventId: "add_required_field_no_default:dc_people.last_name",
          },
        ],
      },
      junctions: { up: [], down: [] },
      keys: { before: [], after: [] },
    });

    expect(save.resolutions).toEqual([
      { column: "firstName", kind: "fill", value: "Ann" },
    ]);
    const inside = (
      saved[0] as unknown as { fields: { name: string; required: boolean }[] }
    ).fields;
    expect(inside.find(f => f.name === "lastName")?.required).toBe(false);
    expect(inside.find(f => f.name === "firstName")?.required).toBe(true);
  });

  it("fill a camelCase field, and make one optional, by the field's own name", () => {
    const { save, fields: saved } = change({
      eventResolutions: [
        {
          kind: "provide_default",
          eventId: "add_required_field_no_default:dc_people.first_name",
          value: "Ann",
        },
        {
          kind: "make_optional",
          eventId: "add_required_field_no_default:dc_people.last_name",
        },
      ],
    });

    expect(save.resolutions).toEqual([
      { column: "firstName", kind: "fill", value: "Ann" },
    ]);
    expect(saved.find(f => f.name === "lastName")?.required).toBe(false);
    expect(saved.find(f => f.name === "firstName")?.required).toBe(true);
  });

  it("refuse an answer naming another table, no field, or a malformed event", () => {
    for (const eventId of [
      "add_required_field_no_default:dc_pages.first_name",
      "add_required_field_no_default:dc_people.nickname",
      "not-an-event",
    ]) {
      expect(() =>
        change({
          eventResolutions: [{ kind: "provide_default", eventId, value: "x" }],
        })
      ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
  });

  it("take a drop's confirmation of a column no field declares, which writes nothing", () => {
    // A table made before its saves wrote migrations can hold a column the
    // registry no longer names; the Builder's prompt confirms its drop.
    const { save } = change({
      eventResolutions: [
        { kind: "confirm_drop", eventId: "destructive_drop:dc_people.extra" },
      ],
    });

    expect(save.resolutions ?? []).toEqual([]);
  });

  it("refuse a drop's confirmation naming another table, or a malformed event", () => {
    for (const eventId of ["destructive_drop:dc_pages.extra", "not-an-event"]) {
      expect(() =>
        change({ eventResolutions: [{ kind: "confirm_drop", eventId }] })
      ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
  });
});

// A collection the definition file does not list is read from its registry row, translation
// included: where its values are before the save decides where a removal counts them.
describe("a collection the definition lacks", () => {
  it("keeps the registry's translation in the entity before the save", () => {
    const fields = [
      { name: "title", type: "text" },
    ] as unknown as FieldDefinition[];
    const { save } = saveOfSchemaChange({
      slug: "people",
      table: "dc_people",
      definition,
      row: { fields, localized: true },
      fields,
      localized: true,
      answers: {},
    });

    expect(save.previous).toMatchObject({ slug: "people", localized: true });
  });
});

// The definition file refuses an entity whose title field or list columns name no field of its
// own, so a save that renames or removes one takes the options along.
describe("the admin options that name fields", () => {
  const named = (name: string) =>
    ({ name, type: "text", label: name }) as unknown as FieldDefinition;
  const rename = (fromColumn: string, toColumn: string) => ({
    tableName: "dc_people",
    fromColumn,
    toColumn,
    choice: "rename" as const,
  });
  const before = {
    icon: "Link",
    useAsTitle: "fullName",
    defaultColumns: ["fullName", "city", "note"],
    order: 5,
  };

  /** What `admin` a save leaves of `admin`, over the fields fullName, city and note. */
  const adminAfter = (
    fields: FieldDefinition[],
    answers: SchemaChangeAnswers = {},
    admin: Record<string, unknown> | null = before,
    kind: "collection" | "single" | "fieldGroup" = "collection"
  ) => {
    const entity = {
      slug: "people",
      fields: ["fullName", "city", "note"].map(named),
      ...(admin === null ? {} : { admin }),
    };
    return saveOfSchemaChange({
      kind,
      slug: "people",
      table: "dc_people",
      definition: {
        ...definition,
        [kind === "collection"
          ? "collections"
          : kind === "single"
            ? "singles"
            : "components"]: [entity],
      } as unknown as UiSchemaManifest,
      row: { fields: [] },
      fields,
      localized: false,
      answers,
    }).save.entity?.admin;
  };

  it.each(["collection", "single", "fieldGroup"] as const)(
    "follow a renamed field, by its own name rather than its column's (%s)",
    kind => {
      expect(
        adminAfter(
          ["wholeName", "city", "note"].map(named),
          { renameResolutions: [rename("full_name", "whole_name")] },
          before,
          kind
        )
      ).toEqual({
        ...before,
        useAsTitle: "wholeName",
        defaultColumns: ["wholeName", "city", "note"],
      });
    }
  );

  it.each(["collection", "single", "fieldGroup"] as const)(
    "let a removed field go, and keep the rest as it was, in its order (%s)",
    kind => {
      expect(adminAfter(["note", "city"].map(named), {}, before, kind)).toEqual(
        { icon: "Link", defaultColumns: ["city", "note"], order: 5 }
      );
    }
  );

  it("let a field go that moves into a group, named or not", () => {
    for (const name of [{ name: "about" }, {}]) {
      const group = {
        ...name,
        type: "group",
        label: "About",
        fields: [named("fullName")],
      } as unknown as FieldDefinition;
      expect(adminAfter([group, named("city"), named("note")])).toEqual({
        icon: "Link",
        defaultColumns: ["city", "note"],
        order: 5,
      });
    }
  });

  it("say no list columns at all once none is left, as a title field that went", () => {
    expect(adminAfter([named("added")])).toEqual({ icon: "Link", order: 5 });
  });

  it("follow the field through a rename onto the name of one removed in the same save", () => {
    expect(
      adminAfter(["city", "note"].map(named), {
        renameResolutions: [rename("full_name", "city")],
      })
    ).toEqual({
      ...before,
      useAsTitle: "city",
      defaultColumns: ["city", "note"],
    });
  });

  it("follow the field, not a new one that takes its old name", () => {
    expect(
      adminAfter(["wholeName", "fullName", "city", "note"].map(named), {
        renameResolutions: [rename("full_name", "whole_name")],
      })
    ).toEqual({
      ...before,
      useAsTitle: "wholeName",
      defaultColumns: ["wholeName", "city", "note"],
    });
  });

  it("stay as they are where the fields they name do, an empty one too", () => {
    const same = ["note", "fullName", "city", "added"].map(named);
    expect(adminAfter(same)).toEqual(before);
    const empty = { useAsTitle: "", defaultColumns: [] };
    expect(adminAfter(same, {}, empty)).toEqual(empty);
    expect(adminAfter(same, {}, null)).toBeUndefined();
  });

  it("keep a name no field had before the save either, for the file's own rule to refuse", () => {
    const unknown = { useAsTitle: "nowhere", defaultColumns: ["nowhere"] };
    expect(adminAfter([named("city")], {}, unknown)).toEqual(unknown);
  });
});
