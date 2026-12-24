/**
 * The OpenAPI document's schemas for a site's own collections, Singles and
 * field groups: JSON Schema (as OpenAPI 3.1 reads it) rendered from the same
 * decisions `generate:types` renders as TypeScript, so the document and the
 * generated types can't disagree about an entry.
 *
 * What each field holds comes from `field-shape.ts`; an entity's members and
 * what a create or update sends of them come from `entity-members.ts`; the
 * schema names come from `generated-type-names.ts`, so `Posts` in the types
 * file is `Posts` here. Nothing here maps a field type of its own.
 *
 * @module api/rest-operations/entry-schemas
 */
import {
  collectionCreateInput,
  collectionMembers,
  type EntityMember,
  fieldGroupMembers,
  OVERWRITE,
  SINGLE_UPDATE_OMITS,
  singleMembers,
} from "../../domains/schema/services/entity-members";
import { fieldAdmitsNull } from "../../domains/schema/services/field-nullability";
import {
  type FieldShape,
  memberShapesOf,
} from "../../domains/schema/services/field-shape";
import {
  BUILT_IN_MEDIA_TYPE_NAME,
  fieldGroupTypeName,
  freeTypeName,
  referenceTarget,
  typeNameOfSlug,
} from "../../domains/schema/services/generated-type-names";
import type { DynamicCollectionRecord } from "../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../schemas/dynamic-singles/types";

/** A JSON Schema object, as OpenAPI 3.1 embeds it. */
export type JsonSchema = { readonly [keyword: string]: unknown };

/** The entities a site declares, as `generate:types` reads them. */
export interface EntityRecords {
  readonly collections: readonly DynamicCollectionRecord[];
  readonly singles: readonly DynamicSingleRecord[];
  readonly fieldGroups: readonly DynamicFieldGroupRecord[];
}

/** The schema names one collection's operations use. */
export interface CollectionSchemaNames {
  readonly entry: string;
  readonly create: string;
  readonly update: string;
}

/** The schema names one Single's operations use. */
export interface SingleSchemaNames {
  readonly document: string;
  readonly update: string;
}

/** What `entrySchemas` gives the document builder. */
export interface EntrySchemas {
  /** Every schema, by name, for the document's `components.schemas`. */
  readonly schemas: Readonly<Record<string, JsonSchema>>;
  /** Each collection's schema names, by slug. */
  readonly collections: ReadonlyMap<string, CollectionSchemaNames>;
  /** Each Single's schema names, by slug. */
  readonly singles: ReadonlyMap<string, SingleSchemaNames>;
}

/** A reference to the schema named `name` in `components.schemas`. */
function ref(name: string): JsonSchema {
  return { $ref: `#/components/schemas/${name}` };
}

/**
 * A schema that also admits null, as a field that isn't required may be
 * stored and read back. `{}` already admits anything, null included, so it is
 * left as it is, as the types leave `unknown`.
 */
function orNull(schema: JsonSchema): JsonSchema {
  if (Object.keys(schema).length === 0) return schema;
  if (Object.keys(schema).length === 1 && "description" in schema) {
    return schema;
  }
  return { anyOf: [schema, { type: "null" }] };
}

/** An object's schema from its properties and the names it must carry. */
function objectSchema(
  properties: Readonly<Record<string, JsonSchema>>,
  required: readonly string[]
): JsonSchema {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required: [...required] } : {}),
  };
}

/** Renders shapes as JSON Schema, naming references as the types file does. */
class SchemaRenderer {
  /** Names referenced that no entity here declares, which get a schema too. */
  readonly referenced = new Map<string, string>();

  constructor(
    private readonly collectionSlugs: ReadonlySet<string>,
    private readonly mediaName: string
  ) {}

  shape(shape: FieldShape): JsonSchema {
    switch (shape.kind) {
      case "string":
      case "number":
      case "boolean":
        return { type: shape.kind };
      case "unknown":
        return {};
      case "literals":
        return { type: "string", enum: [...shape.values] };
      case "list":
        return { type: "array", items: this.shape(shape.of) };
      case "reference": {
        // The target row's id, or the row itself where the read populates it.
        const item: JsonSchema = {
          anyOf: [
            { type: "string" },
            ...shape.targets.map(target => ref(this.targetName(target))),
          ],
        };
        return shape.many ? { type: "array", items: item } : item;
      }
      case "rows": {
        const row = this.members(memberShapesOf(shape.fields));
        const properties = shape.rowId
          ? { id: { type: "string" }, ...row.properties }
          : row.properties;
        return {
          type: "array",
          items: objectSchema(properties, row.required),
        };
      }
      case "group": {
        const group = this.members(memberShapesOf(shape.fields));
        return objectSchema(group.properties, group.required);
      }
      case "record":
        return { type: "object" };
      case "fieldGroups": {
        const refs = shape.slugs.map(slug => ref(fieldGroupTypeName(slug)));
        const one = refs.length === 1 ? refs[0] : { anyOf: refs };
        return shape.repeatable ? { type: "array", items: one } : one;
      }
      case "contributed":
        // A plugin's field type states only a TypeScript expression, which no
        // JSON Schema can be read from: unconstrained, the expression named.
        return {
          description: `A plugin's field type, typed in TypeScript as: ${shape.tsType}`,
        };
    }
  }

  /** The properties and required names of an object's field members. */
  members(members: ReturnType<typeof memberShapesOf>): {
    properties: Record<string, JsonSchema>;
    required: string[];
  } {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const member of members) {
      const schema = this.shape(member.shape);
      // A field that isn't required may be absent and may be null, as the
      // generated type's `?` and `| null` say together.
      if (fieldAdmitsNull(member.field)) {
        properties[member.name] = orNull(schema);
      } else {
        properties[member.name] = schema;
        required.push(member.name);
      }
    }
    return { properties, required };
  }

  /** An entity's members: the system's and its fields', in order. */
  entity(members: readonly EntityMember[]): {
    properties: Record<string, JsonSchema>;
    required: string[];
  } {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const member of members) {
      if (member.kind === "fields") {
        const own = this.members(memberShapesOf(member.fields));
        Object.assign(properties, own.properties);
        required.push(...own.required);
      } else {
        properties[member.name] = this.shape(member.shape);
        if (!member.optional) required.push(member.name);
      }
    }
    return { properties, required };
  }

  private targetName(slug: string): string {
    const target = referenceTarget(slug, candidate =>
      this.collectionSlugs.has(candidate)
    );
    const name = target.kind === "media" ? this.mediaName : target.name;
    if (target.kind !== "collection") this.referenced.set(name, slug);
    return name;
  }
}

/** `properties` without the names in `left`. */
function without(
  properties: Readonly<Record<string, JsonSchema>>,
  left: readonly string[]
): Record<string, JsonSchema> {
  return Object.fromEntries(
    Object.entries(properties).filter(([name]) => !left.includes(name))
  );
}

/**
 * The schemas for every collection's entry and its create and update bodies,
 * every Single's document and update body, and every field group's value.
 *
 * One difference from the generated types is deliberate. A collection's
 * update body has no `id`: over REST the entry's id is in the path, where the
 * Direct API's `UpdateInput` carries it in the body.
 */
export function entrySchemas(records: EntityRecords): EntrySchemas {
  const collectionSlugs = new Set(records.collections.map(c => c.slug));
  const declared = new Set([
    ...records.collections.map(c => typeNameOfSlug(c.slug)),
    ...records.singles.map(s => typeNameOfSlug(s.slug)),
    ...records.fieldGroups.map(g => fieldGroupTypeName(g.slug)),
  ]);
  const render = new SchemaRenderer(
    collectionSlugs,
    freeTypeName(BUILT_IN_MEDIA_TYPE_NAME, declared)
  );
  const schemas: Record<string, JsonSchema> = {};
  const collections = new Map<string, CollectionSchemaNames>();
  const singles = new Map<string, SingleSchemaNames>();
  const overwrite = { [OVERWRITE.name]: render.shape(OVERWRITE.shape) };

  for (const group of records.fieldGroups) {
    const value = render.entity(fieldGroupMembers(group));
    schemas[fieldGroupTypeName(group.slug)] = objectSchema(
      value.properties,
      value.required
    );
  }

  for (const collection of records.collections) {
    const name = typeNameOfSlug(collection.slug);
    const entry = render.entity(collectionMembers(collection));
    schemas[name] = objectSchema(entry.properties, entry.required);

    // A create leaves out what the system writes; the status, where there is
    // one, comes back as optional, since its column has a default.
    const { omits, optionalStatus } = collectionCreateInput(collection);
    const createProperties = without(entry.properties, omits);
    if (optionalStatus && "status" in entry.properties) {
      createProperties.status = entry.properties.status;
    }
    schemas[`${name}CreateInput`] = objectSchema(
      createProperties,
      entry.required.filter(member => !omits.includes(member))
    );

    // An update sends any of the entry's members, and its overwrite choice.
    schemas[`${name}UpdateInput`] = objectSchema(
      { ...without(entry.properties, ["id"]), ...overwrite },
      []
    );
    collections.set(collection.slug, {
      entry: name,
      create: `${name}CreateInput`,
      update: `${name}UpdateInput`,
    });
  }

  for (const single of records.singles) {
    const name = typeNameOfSlug(single.slug);
    const document = render.entity(singleMembers(single));
    schemas[name] = objectSchema(document.properties, document.required);
    schemas[`${name}UpdateInput`] = objectSchema(
      { ...without(document.properties, SINGLE_UPDATE_OMITS), ...overwrite },
      []
    );
    singles.set(single.slug, { document: name, update: `${name}UpdateInput` });
  }

  // A reference to what no entity here declares (the built-in user and media
  // rows, a collection this site doesn't have) still names a schema, so the
  // document stays whole; its operations describe the row itself.
  for (const [name, slug] of render.referenced) {
    schemas[name] ??= {
      type: "object",
      description: `A row of "${slug}", as its own operations describe it.`,
    };
  }

  return { schemas, collections, singles };
}
