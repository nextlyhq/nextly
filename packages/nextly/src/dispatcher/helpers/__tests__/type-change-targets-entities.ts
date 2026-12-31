/**
 * The Schema Builder's type picker as the tests ask it: the list each kind's route answers with, and
 * the three kinds of entity a case is asked of, each with the Builder's own create and save.
 */
import { expect } from "vitest";

import type { TestNextly } from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { dispatchCollections } from "../../handlers/collection-dispatcher";
import { dispatchComponents } from "../../handlers/component-dispatcher";
import { dispatchSingles } from "../../handlers/single-dispatcher";

export const DB = {
  migrationsDir: "./migrations",
  uiSchemaFile: "./ui-schema.json",
};
export const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };

export type Field = Record<string, unknown>;
type Refusal = { code: string; reason: string; steps: string[] };
type Target = {
  type: string;
  blocked: string | null;
  outcome: string | null;
  refusal: Refusal | null;
};

/** The picker's answer, read as the admin reads it: a list whose total counts its items. */
async function itemsOf(answer: unknown): Promise<Target[]> {
  const body = (await (answer as Response).json()) as {
    items: Target[];
    meta: { total: number };
  };
  expect(body.meta.total).toBe(body.items.length);
  return body.items;
}

/** What the picker asks of a saved field, `type` being the type it is saved as. */
export async function targetsOf(
  slug: string,
  field: string[],
  type: string
): Promise<Target[]> {
  return itemsOf(
    await dispatchCollections(
      {} as ServiceContainer,
      "typeChangeTargets",
      { collectionName: slug },
      { field, type }
    )
  );
}

/** Where a case's change is asked and made: the picker's route and the Builder's own save. */
export interface Entity {
  kind: "collection" | "Single" | "field group";
  create(...fields: Field[]): Promise<void>;
  /** The picker's answer for `field` as saved, or for `inside`, a field `field` holds. */
  targets(field: Field, inside?: Field): Promise<Target[]>;
  save(...fields: Field[]): Promise<unknown>;
  /** Writes `data` in `locale` to the one entry a case keeps, made by its first write. */
  write(locale: string, data: Field): Promise<void>;
  /** The entry's values as `locale` reads them. */
  read(locale: string): Promise<Field>;
}

/** What the picker is asked of `field`, or of `inside`, a field it holds: its path and its saved type. */
function asked(field: Field, inside?: Field) {
  return {
    field: [field, ...(inside === undefined ? [] : [inside])].map(each =>
      String(each.name)
    ),
    type: String((inside ?? field).type),
  };
}

/** The one entry of the collection `slug`, made by its first write and read in each language. */
function entryOf(t: TestNextly, slug: string): Pick<Entity, "write" | "read"> {
  let id: string | undefined;
  return {
    write: async (locale, data) => {
      if (id === undefined) {
        const { item } = await t.nextly.create({
          collection: slug,
          locale,
          data: { title: "A", slug: "a", ...data },
        });
        id = String(item.id);
        return;
      }
      await t.nextly.update({
        collection: slug,
        id,
        locale,
        data: { ...data, _overwrite: true },
      });
    },
    read: async locale =>
      (await t.nextly.findByID({
        collection: slug,
        id: String(id),
        locale,
      })) as Field,
  };
}

export const collection = (t: TestNextly): Entity => ({
  kind: "collection",
  create: async (...fields) => {
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      { name: "tct_agree", label: "Post", fields }
    );
  },
  targets: (field, inside) => {
    const { field: path, type } = asked(field, inside);
    return targetsOf("tct_agree", path, type);
  },
  save: async (...fields) => {
    const [row] = await (
      t.adapter as unknown as {
        executeQuery<R>(statement: string): Promise<R[]>;
      }
    ).executeQuery<{ v: number | string | null }>(
      "SELECT schema_version AS v FROM dynamic_collections WHERE slug = 'tct_agree'"
    );
    return dispatchCollections(
      {} as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "tct_agree" },
      { fields, confirmed: true, schemaVersion: Number(row?.v ?? 1) }
    );
  },
  ...entryOf(t, "tct_agree"),
});

export const single = (t: TestNextly): Entity => ({
  kind: "Single",
  create: async (...fields) => {
    await dispatchSingles(
      "createSingle",
      {},
      { slug: "tct_home", label: "Home", fields }
    );
  },
  targets: async (field, inside) =>
    itemsOf(
      await dispatchSingles(
        "singleTypeChangeTargets",
        { slug: "tct_home" },
        asked(field, inside)
      )
    ),
  save: async (...fields) => {
    const stored = await t
      .getService("singleRegistryService")
      .getSingleBySlug("tct_home");
    return dispatchSingles(
      "applySingleSchemaChanges",
      { slug: "tct_home" },
      {
        fields,
        confirmed: true,
        schemaVersion: stored?.schemaVersion ?? 1,
      }
    );
  },
  write: async (locale, data) => {
    await t.nextly.updateSingle({
      slug: "tct_home",
      locale,
      data: { ...data, _overwrite: true },
      overrideAccess: true,
    });
  },
  read: async locale =>
    (await t.nextly.findSingle({
      slug: "tct_home",
      locale,
      overrideAccess: true,
    })) as Field,
});

export const fieldGroup = (t: TestNextly): Entity => ({
  kind: "field group",
  create: async (...fields) => {
    await dispatchComponents(
      "createComponent",
      {},
      { slug: "tct_box", label: "Box", fields }
    );
  },
  targets: async (field, inside) =>
    itemsOf(
      await dispatchComponents(
        "componentTypeChangeTargets",
        { slug: "tct_box" },
        asked(field, inside)
      )
    ),
  save: async (...fields) => {
    const { schemaVersion } = await t
      .getService("fieldGroupRegistryService")
      .getComponent("tct_box");
    return dispatchComponents(
      "applyComponentSchemaChanges",
      { slug: "tct_box" },
      { fields, confirmed: true, schemaVersion }
    );
  },
  ...boxOf(t),
});

/** The one box of `tct_box`, held by the entry of a collection made to use it. */
function boxOf(t: TestNextly): Pick<Entity, "write" | "read"> {
  const entry = entryOf(t, "tct_uses");
  let made = false;
  return {
    write: async (locale, data) => {
      if (!made) {
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          {
            name: "tct_uses",
            label: "Use",
            fields: [{ name: "box", type: "component", component: "tct_box" }],
          }
        );
        made = true;
      }
      await entry.write(locale, { box: data });
    },
    read: async locale => (await entry.read(locale)).box as Field,
  };
}
