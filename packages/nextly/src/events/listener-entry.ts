/**
 * An entry as an in-process content event hands it to its listeners: a copy of
 * their own, holding what a read of the entry may return. A password field is
 * left out at every depth, its key with its value, since an empty value would
 * read as no password being set.
 *
 * The emitters take this type alone, and only {@link entryForListeners} makes
 * one, so an event added later is given its entry the same way.
 *
 * @module events/listener-entry
 */

import {
  stripPasswordFieldValues,
  type FieldGroupReach,
  type NamedField,
} from "../shared/lib/password-fields";

declare const FOR_LISTENERS: unique symbol;

/** A listener's own copy of an entry, with no password in it. */
export type ListenerEntry = Record<string, unknown> & {
  readonly [FOR_LISTENERS]: true;
};

/** A reach that knows no field group, so an instance held inline is withheld whole. */
const UNKNOWN_REACH: FieldGroupReach = { fieldsOf: () => undefined };

/**
 * A listener's copy of a value, so what it does to it reaches neither the
 * write's caller nor its hooks. A value the structured clone refuses (one
 * holding a function, say) is copied one level deep instead, which still keeps
 * a listener from replacing or removing its fields.
 */
export function detachedForListeners<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return value !== null && typeof value === "object" ? { ...value } : value;
  }
}

/**
 * `row` as a listener is handed it: detached at this call, before anything is
 * awaited, and with every password left out by the rule a read uses.
 *
 * `reach` finds the field groups held inline. Where it fails, each of those
 * instances is withheld rather than handed on unexamined: the write has
 * committed, so a failed lookup may cost a listener a value, never the write
 * its answer.
 */
export async function entryForListeners(
  row: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: () => Promise<FieldGroupReach>
): Promise<ListenerEntry> {
  const copy = detachedForListeners(row);
  stripPasswordFieldValues(
    copy,
    fields,
    await reach().catch(() => UNKNOWN_REACH)
  );
  return copy as ListenerEntry;
}
