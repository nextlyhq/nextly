/**
 * The field's path, as the drawer's header shows it beside its type: each
 * named container's name, then the field's own, joined by "›", for example
 * `authors › social › url`. The names are the ones the database and the API
 * use. A container or field with no name yet is left out, so an unsaved field
 * whose name is still empty shows the containers it sits in.
 */
import type { BuilderField } from "@admin/components/features/schema-builder/types";

export function fieldPath(
  ancestors: readonly Pick<BuilderField, "name">[],
  field: Pick<BuilderField, "name">
): string {
  return [...ancestors, field]
    .map(each => each.name)
    .filter(name => name !== "")
    .join(" › ");
}
