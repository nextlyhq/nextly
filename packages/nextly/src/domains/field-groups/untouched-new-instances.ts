/**
 * A held change's new field-group instances that nobody filled in, left out of it.
 *
 * The editor sends a field group's one instance as its form seeds it, each field blank or at its
 * declared default, whether or not anyone opened it. Held, such an instance would be recorded,
 * given an id and published as an instance holding nothing, kept by part, while a document kept
 * whole published none. An instance nobody filled in counts as absent
 * (`untouchedOptionalInstance`), so where the field holds no live instance, the held change sets
 * the field back to what it held before: both layouts then publish nothing.
 *
 * New means in no stored row. One the change it replaces holds neither carries nobody's text:
 * another language's text can only sit on an instance the held change already holds (its structure
 * is the shared part's). One that change holds, filled in and emptied again before it went live,
 * goes back to live where no other language holds a change of its own, kept by part; otherwise it
 * stays, and the write judges it. An instance live, however empty, stays as it is sent.
 *
 * @module domains/field-groups/untouched-new-instances
 */
import type { FieldConfig } from "../../collections/fields/types";
import {
  NOT_AN_ENTRY_WRITE,
  refusedOnlyForRequired,
  untouchedOptionalInstance,
  validateEntryData,
  type ValidatableField,
} from "../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../shared/lib/field-defaults";
import {
  attachFieldValidators,
  getFieldFunctions,
} from "../../shared/lib/field-level-registry";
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

/** What the step is handed: the documents it compares, and how to read what it judges by. */
type DropArgs = {
  fields: readonly FieldConfig[];
  replaces: Record<string, unknown>;
  /** The live document; `undefined` where `replaces` is it. */
  live: (() => Promise<Record<string, unknown>>) | undefined;
  /**
   * Whether another language may hold text on an instance the change holds: kept by part, where
   * another language holds a change of its own. Kept whole, each language's change is its own
   * document, so none does.
   */
  othersMayHoldText: () => Promise<boolean>;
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
 * Whether an instance nobody filled in is refused for nothing but required fields it leaves empty,
 * judged by its field group's rules with its defaults filled, as a new instance's write judges it.
 * Only such an instance is left out: one its defaults satisfy is created as a direct save creates
 * it, and one another rule refuses (a list's minimum, say) is refused, whichever way it is saved.
 */
async function refusedForRequiredOnly(
  instance: Record<string, unknown>,
  slug: string,
  own: readonly ValidatableField[]
): Promise<boolean> {
  const filled = { ...instance };
  applyFieldDefaults(filled, own, getFieldFunctions("fieldGroup", slug));
  const issues = await validateEntryData(
    filled,
    attachFieldValidators("fieldGroup", slug, [...own]),
    // A row of its own, judged as a new one; no entry write is being judged here.
    { mode: "create", write: NOT_AN_ENTRY_WRITE, fieldGroupRow: true }
  );
  return refusedOnlyForRequired(issues);
}

/** What the held change's field is set back to: what it replaces, or what is live. */
type SetBackTo = "replaces" | "live";

/**
 * The field's name where the held change's instance there is one nobody filled in that only its
 * required fields refuse (`refusedForRequiredOnly`); `undefined` for any other.
 */
async function untouchedCandidate(
  field: FieldConfig,
  document: Record<string, unknown>,
  args: DropArgs
): Promise<string | undefined> {
  const name = (field as { name?: string }).name;
  if (name === undefined || !Object.hasOwn(document, name)) return undefined;
  const instance = instanceHeld(document[name]);
  if (!isPlainObject(instance)) return undefined;
  const slug = slugOf(field, instance);
  if (slug === undefined) return undefined;
  const own = await args.fieldsOf(slug);
  if (!own || !untouchedOptionalInstance(field, instance, own)) {
    return undefined;
  }
  return (await refusedForRequiredOnly(instance, slug, own)) ? name : undefined;
}

/**
 * Where the held change's instance in `field` is one nobody filled in and new (in no stored row),
 * what the field is set back to. One the change it replaces holds neither, nothing is lost by
 * setting it back to that. One that change holds but live does not (held, then emptied again
 * before it went live) goes back to live, where no other language may hold text on it. `live`
 * reads the live document once, and only for such a candidate.
 */
async function setBackTo(
  field: FieldConfig,
  document: Record<string, unknown>,
  args: DropArgs,
  live: () => Promise<Record<string, unknown> | undefined>
): Promise<SetBackTo | undefined> {
  const name = await untouchedCandidate(field, document, args);
  if (name === undefined) return undefined;
  const current = await live();
  if (current !== undefined && holdsInstance(current, name)) return undefined;
  if (!holdsInstance(args.replaces, name)) return "replaces";
  // Held before but not live: only where `replaces` is not live itself, and nobody else's text.
  if (current === undefined || (await args.othersMayHoldText())) {
    return undefined;
  }
  return "live";
}

/**
 * `document`, a held change after this save, with each new field-group instance nobody filled in
 * set back (`setBackTo`). `live` is read only where the change replaces a held one, which may hold
 * less than live does. Gives `document` back where nothing is left out.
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
    const to = await setBackTo(field, document, args, live);
    if (to === undefined) continue;
    const name = (field as { name: string }).name;
    const from = to === "replaces" ? args.replaces : ((await live()) ?? {});
    if (out === document) out = { ...document };
    if (Object.hasOwn(from, name)) out[name] = from[name];
    else delete out[name];
  }
  return out;
}
