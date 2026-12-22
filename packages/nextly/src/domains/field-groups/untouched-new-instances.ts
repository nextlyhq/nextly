/**
 * A held change's new field-group instances that nobody filled in, left out of it.
 *
 * The editor sends a field group's one instance as its form seeds it, each field blank or at its
 * declared default, whether or not anyone opened it. Held, such an instance would be recorded,
 * given an id and published as an instance holding nothing, kept by part, while a document kept
 * whole published none. An instance nobody filled in counts as absent
 * (`untouchedOptionalInstance`), so where the field holds no instance in the change it replaces
 * nor live, the held change leaves the field as it found it: both layouts then publish nothing.
 *
 * Only a field holding no instance anywhere. Another language's text can only sit on an instance
 * the held change already holds (its structure is the shared part's), so an instance new to both
 * documents carries nobody's text, and dropping it loses none. An instance already held or live,
 * however empty, stays as it is sent, and the write judges it.
 *
 * @module domains/field-groups/untouched-new-instances
 */
import type { FieldConfig } from "../../collections/fields/types";
import {
  untouchedOptionalInstance,
  type ValidatableField,
} from "../../shared/lib/entry-validation";
import { isPlainObject } from "../../shared/lib/plain-copy";

import { directFieldGroupFields } from "./field-group-write-access";
import { instanceHeld } from "./one-instance";
import { extractFieldGroupReferences } from "./storage/field-group-field-type";
import { readFieldGroupType } from "./storage/field-group-type-key";

/** The field group an instance is of: the field's one, or of its several the one it names. */
function slugOf(field: FieldConfig, instance: object): string | undefined {
  const { single, many } = extractFieldGroupReferences(field);
  if (single !== undefined) return single;
  const named = readFieldGroupType(instance);
  return named !== undefined && many?.includes(named) ? named : undefined;
}

/** Whether a document holds an instance in a field: one at all, in either shape it travels in. */
const holdsInstance = (document: Record<string, unknown>, name: string) =>
  isPlainObject(instanceHeld(document[name]));

/**
 * `document`, a held change after this save, with each new field-group instance nobody filled in
 * set back to what the change replaces (`replaces`) holds there. `live` is read only where the
 * change replaces a held one, which may hold less than live does. Gives `document` back where
 * nothing is left out.
 */
type DropArgs = {
  fields: readonly FieldConfig[];
  replaces: Record<string, unknown>;
  /** The live document; `undefined` where `replaces` is it. */
  live: (() => Promise<Record<string, unknown>>) | undefined;
  /** A field group's own fields, by its slug. */
  fieldsOf: (
    slug: string
  ) =>
    | readonly ValidatableField[]
    | undefined
    | null
    | Promise<readonly ValidatableField[] | undefined | null>;
};

/**
 * Whether the held change's instance in `field` is new and nobody filled it in, so it is left
 * out. `live` reads the live document once, and only for such a candidate.
 */
async function leftOut(
  field: FieldConfig,
  document: Record<string, unknown>,
  args: DropArgs,
  live: () => Promise<Record<string, unknown> | undefined>
): Promise<boolean> {
  const name = (field as { name?: string }).name;
  if (name === undefined || !Object.hasOwn(document, name)) return false;
  const instance = instanceHeld(document[name]);
  if (!isPlainObject(instance) || holdsInstance(args.replaces, name)) {
    return false;
  }
  const slug = slugOf(field, instance);
  const own = slug === undefined ? undefined : await args.fieldsOf(slug);
  if (!own || !untouchedOptionalInstance(field, instance, own)) return false;
  const current = await live();
  return current === undefined || !holdsInstance(current, name);
}

/**
 * `document`, a held change after this save, with each new field-group instance nobody filled in
 * set back to what the change replaces (`replaces`) holds there. `live` is read only where the
 * change replaces a held one, which may hold less than live does. Gives `document` back where
 * nothing is left out.
 */
export async function withoutUntouchedNewInstances(
  document: Record<string, unknown>,
  args: DropArgs
): Promise<Record<string, unknown>> {
  let out = document;
  let read: Promise<Record<string, unknown>> | undefined;
  const live = () =>
    args.live ? (read ??= args.live()) : Promise.resolve(undefined);
  for (const field of directFieldGroupFields(args.fields)) {
    if (!(await leftOut(field, document, args, live))) continue;
    const name = (field as { name: string }).name;
    if (out === document) out = { ...document };
    if (Object.hasOwn(args.replaces, name)) out[name] = args.replaces[name];
    else delete out[name];
  }
  return out;
}
