/**
 * The related entries inside a working draft's field groups, followed as a live read follows them.
 *
 * A draft carries its field-group values itself, each link by its id. Reading the field groups
 * again would put the live values in place of the pending ones, so the draft's own instances are
 * walked and only their relations are followed.
 *
 * @module domains/versions/draft-component-relations
 */
import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import { extractFieldGroupReferences } from "../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";

import type { ComponentSchemas } from "./restore-snapshot";

type Values = Record<string, unknown>;

/** Follows the relations one instance of the field group `slug` holds itself. */
type FollowInstance = (
  instance: Values,
  slug: string,
  fields: FieldConfig[]
) => Promise<Values>;

/** `draft` with the relations of each field-group instance it holds followed, nested ones too. */
export async function followDraftComponentRelations(
  draft: Values,
  fields: readonly FieldConfig[],
  schemas: ComponentSchemas | null,
  follow: FollowInstance
): Promise<Values> {
  if (!schemas) return draft;
  /** One value, or each of a list, by the field group its type or its field names. */
  const followed = async (
    value: unknown,
    field: FieldConfig
  ): Promise<unknown> => {
    if (Array.isArray(value)) {
      return Promise.all(value.map(item => followed(item, field)));
    }
    if (value === null || typeof value !== "object") return value;
    const instance = value as Values;
    const slug =
      readFieldGroupType(instance) ?? extractFieldGroupReferences(field).single;
    const schema = slug === undefined ? undefined : schemas.get(slug);
    if (slug === undefined || !schema?.resolved) return instance;
    return followDraftComponentRelations(
      await follow(instance, slug, schema.fields),
      schema.fields,
      schemas,
      follow
    );
  };
  const out = { ...draft };
  for (const field of addressableFields(fields) as unknown as FieldConfig[]) {
    const name = "name" in field ? field.name : undefined;
    if (!name || !isFieldGroupField(field) || !Object.hasOwn(out, name))
      continue;
    out[name] = await followed(out[name], field);
  }
  return out;
}
