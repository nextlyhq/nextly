/**
 * Which of the settings a Schema Builder definition leaves out are kept from the newest migration,
 * which mean the same as none, and which stay a change.
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import {
  settingsOf,
  type EntitySettingsRecord,
} from "../migrate-create/entity-settings";

import {
  entriesWithUnsaidSettings,
  keptSettingsLine,
  withUnsaidSettings,
} from "./unsaid-settings";

const FIELDS = [
  { name: "heading", type: "text", required: true },
] as UiSchemaEntity["fields"];
const entity = (over: Partial<UiSchemaEntity> = {}): UiSchemaEntity => ({
  slug: "pages",
  fields: FIELDS,
  ...over,
});
/** What the newest migration records of an entity declared so. */
const recordOf = (over: Partial<UiSchemaEntity>) =>
  settingsOf(entity(over), "builder");
const HOOKS = [
  {
    hookId: "auto-slug",
    hookType: "beforeCreate",
    enabled: true,
    config: {},
    order: 0,
  },
] as unknown as NonNullable<UiSchemaEntity["hooks"]>;

describe("withUnsaidSettings", () => {
  it("keeps every admin option and the hooks an entry without them leaves out", () => {
    const admin = { icon: "FileText", group: "Shop", order: 5, hidden: true };
    const read = withUnsaidSettings(
      entity(),
      recordOf({ admin, hooks: HOOKS })
    );
    expect(read.entity).toMatchObject({ admin, hooks: HOOKS });
    expect(read.kept.sort()).toEqual([
      "admin.group",
      "admin.hidden",
      "admin.icon",
      "admin.order",
      "hooks",
    ]);
  });

  it("keeps one option missing beside another the entry says", () => {
    const read = withUnsaidSettings(
      entity({ admin: { useAsTitle: "heading" } }),
      recordOf({
        admin: { useAsTitle: "heading", group: "Shop", icon: "Link" },
      })
    );
    expect(read.entity.admin).toEqual({
      useAsTitle: "heading",
      group: "Shop",
      icon: "Link",
    });
    expect(read.kept.sort()).toEqual(["admin.group", "admin.icon"]);
  });

  it("leaves a setting cleared with its empty value cleared", () => {
    const admin = { icon: "", group: "", hidden: false };
    const read = withUnsaidSettings(
      entity({ admin, hooks: [] }),
      recordOf({
        admin: { icon: "Link", group: "Shop", hidden: true },
        hooks: HOOKS,
      })
    );
    expect(read.kept).toEqual([]);
    expect(read.entity).toMatchObject({ admin, hooks: [] });
  });

  // The new-entity dialog records an icon nobody chose as "": there is nothing to say of it.
  it("reads an empty value only the record holds as the record has it, and names nothing", () => {
    const empty = { admin: { icon: "", hidden: false }, hooks: [] };
    const read = withUnsaidSettings(entity(), recordOf(empty));
    expect(read.entity).toMatchObject(empty);
    expect(read.kept).toEqual([]);
  });

  it("does not bring back an option naming a field the entry no longer has", () => {
    const read = withUnsaidSettings(
      entity(),
      recordOf({
        admin: { useAsTitle: "gone", defaultColumns: ["heading", "gone"] },
      })
    );
    expect(read.kept).toEqual([]);
    expect(read.entity.admin).toBeUndefined();
  });

  it("reads a default the entry spells out as the record leaves it, and the other way round", () => {
    const spelled = {
      description: "",
      status: false,
      localized: false,
      versions: false,
      revalidate: true,
      webhooks: true,
    };
    expect(withUnsaidSettings(entity(spelled), recordOf({})).entity).toEqual(
      entity()
    );
    expect(
      withUnsaidSettings(entity(), recordOf(spelled)).entity
    ).toMatchObject(spelled);
    expect(withUnsaidSettings(entity(spelled), recordOf({})).kept).toEqual([]);
  });

  it("reads a field's switched-off settings as none, at every depth", () => {
    const off = { required: false, unique: false, index: false };
    const nested = (extra: object) =>
      [
        {
          name: "rows",
          type: "repeater",
          ...extra,
          fields: [{ name: "line", type: "text", ...extra }],
        },
      ] as UiSchemaEntity["fields"];
    expect(
      withUnsaidSettings(
        entity({ fields: nested(off) }),
        recordOf({ fields: nested({}) })
      ).entity.fields
    ).toEqual(nested({}));
  });

  it("leaves every other difference a change", () => {
    const changed = entity({
      description: "New",
      versions: false,
      webhooks: false,
      fields: [
        { name: "heading", type: "text", required: false },
      ] as UiSchemaEntity["fields"],
    });
    const read = withUnsaidSettings(
      changed,
      recordOf({
        description: "Old",
        versions: true,
        versionsMaxPerDoc: 10,
        webhooks: true,
      })
    );
    expect(read).toEqual({ entity: changed, kept: [] });
  });

  it("keeps a limit on history that only the migration records out of the entry, as a change", () => {
    const read = withUnsaidSettings(
      entity({ versions: true }),
      recordOf({ versions: true, versionsMaxPerDoc: 10 })
    );
    expect(read.entity.versionsMaxPerDoc).toBeUndefined();
    expect(read.kept).toEqual([]);
  });

  it("leaves an entity no migration records as it is", () => {
    const said = entity({ admin: { icon: "Link" }, status: false });
    expect(withUnsaidSettings(said, undefined)).toEqual({
      entity: said,
      kept: [],
    });
  });
});

describe("entriesWithUnsaidSettings", () => {
  const recorded = (source: "builder" | "code"): EntitySettingsRecord => ({
    collections: {
      pages: { source, settings: recordOf({ admin: { icon: "Link" } }) },
    },
    singles: {},
    fieldGroups: {
      pages: { source, settings: recordOf({ admin: { icon: "Box" } }) },
    },
  });
  const entries = {
    collections: [entity()],
    singles: [entity()],
    components: [entity()],
  };

  it("reads each kind beside its own record", () => {
    const read = entriesWithUnsaidSettings(entries, recorded("builder"));
    expect(read.entries.collections[0]?.admin).toEqual({ icon: "Link" });
    expect(read.entries.singles[0]?.admin).toBeUndefined();
    expect(read.entries.components[0]?.admin).toEqual({ icon: "Box" });
    expect(read.kept).toEqual([
      { kind: "collection", slug: "pages", settings: ["admin.icon"] },
      { kind: "fieldGroup", slug: "pages", settings: ["admin.icon"] },
    ]);
  });

  it("adds nothing to the entity a save is writing, nor to one recorded as code", () => {
    const saved = entriesWithUnsaidSettings(entries, recorded("builder"), {
      kind: "collection",
      slug: "pages",
    });
    expect(saved.entries.collections[0]).toEqual(entity());
    expect(saved.kept.map(each => each.kind)).toEqual(["fieldGroup"]);
    expect(entriesWithUnsaidSettings(entries, recorded("code")).kept).toEqual(
      []
    );
  });
});

it("says what was kept, and the value that clears each", () => {
  const line = keptSettingsLine("./ui-schema.json", {
    kind: "single",
    slug: "home",
    settings: ["admin.icon", "admin.hidden", "admin.order", "hooks"],
  });
  expect(line).toContain("Single 'home'");
  expect(line).toContain("admin.icon, admin.hidden, admin.order, hooks");
  expect(line).toContain(
    '"icon": ""; "hidden": false; "order": 100, its place without one; "hooks": []'
  );
});
