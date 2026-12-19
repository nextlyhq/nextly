/**
 * The fields whose values sit at a document's own top level.
 *
 * @module shared/lib/top-level-fields
 */

/** What finding a document's top-level fields reads of one. */
export interface PlacedField {
  name?: string;
  type: string;
  fields?: unknown;
}

/**
 * Fields addressable at the document's top level, by name.
 *
 * A group with no name is presentational: it exists to lay fields out, and its
 * children are stored at this level rather than under the group. Treating it as
 * one key would drop every field inside it as unknown.
 */
export function topLevelFields<F extends PlacedField>(
  fields: readonly F[]
): Map<string, F> {
  const byName = new Map<string, F>();

  const walk = (list: readonly F[]): void => {
    for (const field of list) {
      if (typeof field.name === "string" && field.name.length > 0) {
        byName.set(field.name, field);
        continue;
      }

      // Presentational groups nest, so flattening one level would leave a
      // grandchild's key looking like a field the schema no longer has.
      if (field.type === "group" && Array.isArray(field.fields)) {
        walk(field.fields as F[]);
      }
    }
  };

  walk(fields);
  return byName;
}
