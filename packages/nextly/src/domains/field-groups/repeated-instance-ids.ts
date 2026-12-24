/**
 * The one rule for a field holding several field group instances that names one id on more than
 * one of them, asked by a held save and by every write.
 *
 * @module domains/field-groups/repeated-instance-ids
 */
import { NextlyError } from "../../errors";

/**
 * Refuse a field holding several instances that names one id on more than one of them. Each id
 * names one instance: two sharing one would be written as one row, or, kept apart under new ids,
 * named differently by each language of a publish, so a language's text would go with the wrong
 * one. The editor never sends one: it gives every instance it adds, a duplicate's included, an id
 * of its own. An instance with no id is a new one and refuses nothing.
 */
export function refuseRepeatedInstanceIds(
  instances: readonly unknown[],
  fieldName: string
): void {
  const seen = new Set<string>();
  instances.forEach((instance, index) => {
    const id =
      instance !== null && typeof instance === "object"
        ? (instance as { id?: unknown }).id
        : undefined;
    if (typeof id !== "string" || id === "") return;
    if (!seen.has(id)) {
      seen.add(id);
      return;
    }
    throw NextlyError.validation({
      errors: [
        {
          path: `${fieldName}[${index}].id`,
          code: "ROW_ID_REPEATED",
          message: `'${fieldName}' names the id '${id}' on more than one entry. Each entry needs an id of its own: leave a new one's out and one is given.`,
        },
      ],
    });
  });
}
