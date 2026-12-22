/**
 * The refusal of a value that is no instance of a field group, in one wording wherever it is
 * judged: by the write that stores it in a table of its own, and inside a group or a repeater.
 *
 * @module shared/lib/not-an-instance
 */

import { currentFieldGroupTypeKey } from "../../domains/field-groups/storage/field-group-type-key";

/**
 * @param path The field the value was sent for.
 * @param kinds The field groups the field offers, where the instance has to say which one it is.
 */
export function notAnInstance(
  path: string,
  kinds?: readonly string[]
): { path: string; code: "INVALID_TYPE"; message: string } {
  return {
    path,
    code: "INVALID_TYPE",
    message: kinds
      ? `${path} must be one object naming its ${currentFieldGroupTypeKey}, one of: ${kinds.join(", ")}.`
      : `${path} must be an object.`,
  };
}
