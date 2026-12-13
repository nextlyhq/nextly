/**
 * What every language of a restored document must give alike of each field
 * group it stores directly: the field group's values that are not kept per
 * language.
 *
 * A field group's instance lives in a row of its own, with its translated
 * values in a translation row per language. Each language's write of the
 * instance writes its row, so a value the instance shares written otherwise
 * in two languages would be left as the last language wrote it. The shape is
 * the one the field group's own translation table keeps: its translated
 * fields (`texts`), and the containers that keep one structure in every
 * language with their text inside (`inner`), resolved as its write resolves
 * them (`withComponentShapes`). Everything else in an instance is shared.
 *
 * @module domains/data/restore-write/field-group-shapes
 */
import type { SupportedDialect } from "../../../types/database";
import {
  directComponentFields,
  type DirectField,
} from "../../field-groups/direct-component-fields";
import { fieldGroupSlugList } from "../../field-groups/storage/field-group-field-type";
import {
  buildCompanionSchema,
  type CompanionFieldLike,
} from "../../i18n/runtime/companion-schema-build";
import { withComponentShapes } from "../../i18n/runtime/component-shapes";
import type { SharedStructureShape } from "../../i18n/shared-structure";

/** A field group's definition, as the field-group service reads it. */
export type FieldGroupDefinitionOf = (slug: string) => Promise<{
  localized: boolean;
  fields: readonly { name?: string; type: string; localized?: boolean }[];
} | null>;

/** The shape of one field group's instance: none where it keeps nothing per language. */
async function shapeOf(
  slug: string,
  definitionOf: FieldGroupDefinitionOf,
  dialect: SupportedDialect,
  executor: unknown
): Promise<SharedStructureShape | undefined> {
  const definition = await definitionOf(slug);
  if (!definition?.localized) return undefined;
  // Named apart from any table: only which of its fields it keeps per
  // language is read.
  const companion = buildCompanionSchema({
    slug,
    tableName: slug,
    fields: definition.fields as CompanionFieldLike[],
    dialect,
    status: false,
  });
  const refs = await withComponentShapes(
    companion?.localizedFields ?? [],
    executor
  );
  return {
    kind: "group",
    texts: refs.flatMap(ref =>
      ref.sharedStructure === undefined ? [ref.name] : []
    ),
    inner: Object.fromEntries(
      refs.flatMap(ref =>
        ref.sharedStructure === undefined
          ? []
          : [[ref.name, ref.sharedStructure] as const]
      )
    ),
  };
}

/**
 * The shape of each field-group field `fields` store directly, by its name:
 * the union of the shapes of the field groups it may hold, for a field that
 * holds more than one kind.
 */
export async function fieldGroupShapes(
  fields: readonly DirectField[],
  definitionOf: FieldGroupDefinitionOf,
  dialect: SupportedDialect,
  executor: unknown
): Promise<Map<string, SharedStructureShape>> {
  const shapes = new Map<string, SharedStructureShape>();
  for (const field of directComponentFields(fields)) {
    if (field.name === undefined) continue;
    // One after another, on the transaction's one connection.
    const held: SharedStructureShape[] = [];
    for (const slug of fieldGroupSlugList(field)) {
      const shape = await shapeOf(slug, definitionOf, dialect, executor);
      if (shape) held.push(shape);
    }
    shapes.set(field.name, {
      kind: "group",
      texts: [...new Set(held.flatMap(shape => shape.texts))],
      // The first a name is found in, as a field holds it.
      inner: Object.assign({}, ...[...held].reverse().map(s => s.inner)),
    });
  }
  return shapes;
}
