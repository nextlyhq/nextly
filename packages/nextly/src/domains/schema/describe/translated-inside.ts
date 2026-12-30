/**
 * What of a collection's or a Single's fields has a value for each language, at
 * every depth, as its storage keeps them.
 *
 * Put together from the answers the reads and saves stand on, and judged by none
 * of its own: which of a document's own fields are translated whole
 * (`translatedAsStored`), what a group and a repeater keep one structure of and
 * translate inside (`containerShapesOf`), and what a field group's own fields
 * translate (`componentStructureShape`).
 *
 * @module domains/schema/describe/translated-inside
 */
import { getService } from "../../../di/service-access";
import { addressableFields } from "../../../shared/addressable-fields";
import { isFieldGroupFieldType } from "../../field-groups/storage/field-group-field-type";
import { containerShapesOf } from "../../i18n/runtime/component-shapes";
import {
  componentStructureShape,
  type SharedStructureShape,
} from "../../i18n/shared-structure";
import {
  translatedAsStored,
  translationColumnsOf,
} from "../../i18n/translated-as-stored";
import { resolveComponentSchemas } from "../../versions/restore-version";

/** What one level of fields translates: by name, the fields themselves, and what is inside them. */
export type TranslatedInside = Pick<
  SharedStructureShape,
  "texts" | "inner" | "byType"
>;

/** A level that is the same in every language. */
const NOTHING_TRANSLATED: TranslatedInside = { texts: [], inner: {} };

/**
 * What a document with `fields` translates. One not marked translated keeps its
 * own fields and its containers the same in every language, and holds a value for
 * each only in a field group that is marked so itself.
 */
export async function translatedInDocument(
  fields: readonly unknown[],
  localized: boolean
): Promise<TranslatedInside> {
  return {
    texts: localized
      ? [...translatedAsStored(translationColumnsOf(fields), fields).whole]
      : [],
    inner: {
      ...(localized ? Object.fromEntries(await containerShapesOf(fields)) : {}),
      ...(await translatedFieldGroups(fields, localized)),
    },
  };
}

/** What each field group placed in the document itself translates, by its field's name. */
async function translatedFieldGroups(
  fields: readonly unknown[],
  localized: boolean
): Promise<Record<string, SharedStructureShape>> {
  // Through a group with no name, which only lays fields out: a field group in
  // it is stored as one beside it is.
  const placing = addressableFields(fields).filter(
    (field): field is typeof field & { name: string; type: string } =>
      "name" in field &&
      typeof field.type === "string" &&
      isFieldGroupFieldType(field.type)
  );
  const schemas = await resolveComponentSchemas(
    placing as unknown as Parameters<typeof resolveComponentSchemas>[0]
  );
  // In a translated document, each as its storage keeps it (`localized` there);
  // in any other, only those marked translated themselves.
  const translated = new Set<string>();
  for (const [slug, schema] of schemas) {
    const own = localized
      ? schema.localized
      : (await getService("fieldGroupDataService").getComponentDefinition(slug))
          ?.localized === true;
    if (own) translated.add(slug);
  }
  const found: Record<string, SharedStructureShape> = {};
  for (const field of placing) {
    const shape = componentStructureShape(
      field,
      slug => {
        const schema = schemas.get(slug);
        return schema?.resolved === true ? schema.fields : undefined;
      },
      undefined,
      true,
      slug => translated.has(slug)
    );
    if (shape !== null) found[field.name] = shape;
  }
  return found;
}

/** What is translated inside the field `name` of a level. */
export function translatedInField(
  level: TranslatedInside,
  name: string
): TranslatedInside {
  return Object.hasOwn(level.inner, name)
    ? (level.inner[name] ?? NOTHING_TRANSLATED)
    : NOTHING_TRANSLATED;
}

/** What is translated in an item of a field that is the field group `slug`. */
export function translatedInMember(
  inside: TranslatedInside,
  slug: string
): TranslatedInside {
  if (inside.byType === undefined) return inside;
  return Object.hasOwn(inside.byType, slug)
    ? (inside.byType[slug] ?? NOTHING_TRANSLATED)
    : NOTHING_TRANSLATED;
}
