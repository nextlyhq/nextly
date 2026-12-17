/**
 * What every language of a restored document must give alike of each field
 * group it stores directly: the values its instances do not keep per
 * language.
 *
 * A field group's instance lives in a row of its own, with its translated
 * values in a translation row per language. Each language's write of the
 * instance writes its row, so a value the instance shares written otherwise
 * in two languages would be left as the last language wrote it. The shape is
 * the one the write splits an instance by (`componentFieldShapesOf`): each
 * type's own translated fields where a field holds several (`byType`, read
 * for an instance through `shapeOfRow`), and the containers and field groups
 * inside an instance that keep text of their own (`inner`). A field group
 * that translates nothing has the empty shape: everything it holds is shared.
 *
 * @module domains/data/restore-write/field-group-shapes
 */
import {
  directComponentFields,
  type DirectField,
} from "../../field-groups/direct-component-fields";
import { componentFieldShapesOf } from "../../i18n/runtime/component-shapes";
import type { SharedStructureShape } from "../../i18n/shared-structure";

/** The shape of an instance that keeps nothing per language. */
const SHARED_WHOLE: SharedStructureShape = {
  kind: "group",
  texts: [],
  inner: {},
};

/**
 * The shape of each field-group field `fields` store directly, by its name,
 * the field groups' schemas read on `executor`.
 */
export async function fieldGroupShapes(
  fields: readonly DirectField[],
  executor: unknown
): Promise<Map<string, SharedStructureShape>> {
  const translating = await componentFieldShapesOf(fields, executor);
  const shapes = new Map<string, SharedStructureShape>();
  for (const field of directComponentFields(fields)) {
    if (field.name === undefined) continue;
    shapes.set(field.name, translating.get(field.name) ?? SHARED_WHOLE);
  }
  return shapes;
}
