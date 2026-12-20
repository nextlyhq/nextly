/**
 * The one instance a field offering several field groups holds, where it is not repeatable.
 *
 * It travels in two shapes. A read gives it in a list, and so does every version and restore made
 * from one; the form, the generated types and the rows it is written from take the instance
 * itself. Both are the same value, and this is the one place that says so: every step that splits,
 * compares or stores such a value asks here, so none takes the list for a value that holds nothing.
 * What a read gives is left as it is, since sites are built on it.
 *
 * @module domains/field-groups/one-instance
 */

/**
 * The instance itself, or `null` for none (an empty list among them). A list of more than one is
 * given back as it came: it is no value of a field that holds one, which a save refuses.
 */
export function instanceHeld(value: unknown): unknown {
  return Array.isArray(value) && value.length <= 1 ? (value[0] ?? null) : value;
}
