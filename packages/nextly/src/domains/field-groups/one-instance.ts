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

import type { FieldConfig } from "../../collections/fields/types";
import type { FieldGroupFieldConfig } from "../../collections/fields/types/component";
import { NextlyError } from "../../errors";
import { notAnInstance } from "../../shared/lib/not-an-instance";
import type { Logger } from "../../shared/types";

import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "./storage/field-group-field-type";
import {
  currentFieldGroupTypeKey,
  readFieldGroupType,
} from "./storage/field-group-type-key";

/** Whether `field` offers several field groups and holds one of them: the field this module is about. */
export function holdsOneOfSeveral(field: FieldConfig | undefined): boolean {
  if (field === undefined || !isFieldGroupFieldType(field.type)) return false;
  return (
    extractFieldGroupReferences(field).many !== undefined &&
    (field as { repeatable?: unknown }).repeatable !== true
  );
}

/**
 * The instance itself, or `null` for none (an empty list among them). A list of more than one is
 * given back as it came: it is no value of a field that holds one, which a save refuses.
 */
export function instanceHeld(value: unknown): unknown {
  return Array.isArray(value) && value.length <= 1 ? (value[0] ?? null) : value;
}

/**
 * `held`, a field's instance in a waiting change, with each value it does not name as `live`, the
 * same instance, holds it.
 *
 * A save writes every value it knows, one emptied on purpose as `null`. One that is not named at
 * all was never spoken of: alpha releases up to 103 left out those an update rule kept from the
 * person who saved. Its publish leaves such a value alone, so it is read as it is live; shown as
 * empty, the next save of the form would send it so. Only the instance's own fields are filled,
 * and `held` keeps its shape.
 */
export function withUnnamedFromLive(held: unknown, live: unknown): unknown {
  const instance = instanceHeld(held);
  const stored = instanceHeld(live);
  if (!isInstance(instance) || !isInstance(stored)) return held;
  if (isAnother(instance, stored)) return held;
  // Its own fields alone: a value it names is the change's as it is, whatever it holds, a JSON
  // value or a list among them, and is not filled from live by its shape.
  const filled = { ...stored, ...instance };
  return Array.isArray(held) ? [filled] : filled;
}

/**
 * Whether two values are field-group instances and not the same one: of another kind, or under
 * another id. One sent without an id is the stored one of its kind ({@link nameStoredInstance}).
 */
export function isAnother(held: unknown, live: unknown): boolean {
  const instance = instanceHeld(held);
  const stored = instanceHeld(live);
  if (!isInstance(instance) || !isInstance(stored)) return false;
  return !isStoredOne(
    instance,
    readFieldGroupType(instance),
    stored,
    readFieldGroupType(stored)
  );
}

const isInstance = (value: unknown): value is Record<string, unknown> =>
  readFieldGroupType(value) !== undefined;

/**
 * The field group an instance of a field offering several is written as, or `undefined` where
 * nothing is written for it.
 *
 * A field that holds one instance refuses a value it can't store: more than one, or one that names
 * no field group it offers. Passed over, the save would delete what is stored and answer that it
 * succeeded. Two things are written as nothing instead: no instance at all, which empties the
 * field, and a stored one of a field group the field offered once, sent back, which stays.
 *
 * @param storedOf The field's stored instances of one field group.
 */
export async function typeWritten(
  sent: {
    field: FieldGroupFieldConfig;
    fieldName: string;
    instance: { id?: string } | null | undefined;
    index: number;
    logger: Pick<Logger, "warn">;
  },
  storedOf: (slug: string) => Promise<readonly { id: string }[]>
): Promise<string | undefined> {
  const { field, fieldName, instance, index, logger } = sent;
  const offered = field.components ?? [];
  const type = readFieldGroupType(instance);
  if (type !== undefined && offered.includes(type)) return type;
  if (instance === null || instance === undefined) return undefined;
  if (field.repeatable) {
    logger.warn(
      `Multi-component instance names no ${currentFieldGroupTypeKey} its field offers`,
      { fieldName, index, componentType: type, allowed: offered }
    );
    return undefined;
  }
  const stays =
    type !== undefined &&
    instance.id !== undefined &&
    (await storedOf(type)).some(row => row.id === instance.id);
  if (stays) return undefined;
  throw NextlyError.validation({
    errors: [notAnInstance(fieldName, offered)],
  });
}

/**
 * Refuse a value of a field of one field group that is no instance, or a list of them where it is
 * repeatable: taken for one, a validator would look a field up in it and throw a TypeError. A field
 * offering several is judged by {@link typeWritten}, which knows what it offers.
 */
export function refuseNonObjects(
  field: FieldGroupFieldConfig,
  value: unknown
): void {
  if (field.components?.length) return;
  if (field.repeatable && !Array.isArray(value)) return;
  const sent: unknown[] = field.repeatable ? (value as unknown[]) : [value];
  const instances = sent.every(
    row => typeof row === "object" && row !== null && !Array.isArray(row)
  );
  if (!instances) {
    throw NextlyError.validation({ errors: [notAnInstance(field.name)] });
  }
}

/**
 * Give an instance sent without an id the stored one's, where its field holds one and it is of the
 * same field group (`tableName`): it is that one. Taken for a new one, it would replace it, and
 * every other language's text would go with the row it replaced.
 */
export function nameStoredInstance(
  field: FieldGroupFieldConfig,
  instance: { id?: string },
  tableName: string,
  stored: ReadonlyMap<string, { readonly tableName: string }>
): void {
  if (field.repeatable || instance.id) return;
  for (const [id, row] of stored) {
    if (isStoredOne(instance, tableName, { id }, row.tableName)) {
      instance.id = id;
    }
  }
}

/**
 * Whether an instance sent for a field that holds one is the stored one: of its field group, and
 * under its id or under none. The one answer every pass of a save gives, so that none takes for a
 * new instance what another updates in place.
 *
 * @param sentKind The sent instance's field group, as the caller names field groups.
 * @param storedKind The stored instance's, named the same way.
 */
export function isStoredOne(
  sent: { readonly id?: unknown },
  sentKind: string | undefined,
  stored: { readonly id?: unknown },
  storedKind: string | undefined
): boolean {
  return (
    sentKind !== undefined &&
    sentKind === storedKind &&
    (namesNoInstance(sent) || sent.id === stored.id)
  );
}

/**
 * Whether an instance is sent under no id: without one, or with an empty one, as a form sends an
 * instance it hasn't saved yet. For a field that holds one, it is then the stored one where it is
 * of the stored one's field group (`isStoredOne`).
 */
export function namesNoInstance(sent: { readonly id?: unknown }): boolean {
  return sent.id === undefined || sent.id === "";
}
