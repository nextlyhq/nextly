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
 * Whether one is left out is the instance write's answer, not a second judgment: each candidate is
 * put through the validate-only write with the held write's own caller, language and context, as
 * a new instance, and only those that write leaves absent (required fields it leaves empty are
 * all that refuse it; `SaveComponentDataParams.absent`) are left out. One its defaults satisfy is
 * kept and created; one another rule refuses is refused, as a published save refuses it.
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
  /**
   * The validate-only instance write over `candidates` (each a new instance, by its field's
   * name), with the held write's caller, language and context: the names it left absent.
   */
  judgeAbsent: (
    candidates: Record<string, unknown>
  ) => Promise<ReadonlySet<string>>;
};

/** What the held change's field is set back to: what it replaces, or what is live. */
type SetBackTo = "replaces" | "live";

/** Whether the held change's instance in `field` holds nothing anyone filled in. */
async function untouchedIn(
  field: FieldConfig,
  instance: Record<string, unknown>,
  args: DropArgs
): Promise<boolean> {
  const slug = slugOf(field, instance);
  if (slug === undefined) return false;
  const own = await args.fieldsOf(slug);
  return own != null && untouchedOptionalInstance(field, instance, own);
}

/**
 * Where the held change's instance in `field` is one nobody filled in and new (in no stored row),
 * what the field would be set back to, should the write leave it absent. One the change it
 * replaces holds neither, nothing is lost by setting it back to that. One that change holds but
 * live does not (held, then emptied again before it went live) goes back to live, where no other
 * language may hold text on it. `live` reads the live document once, and only for a candidate.
 */
async function setBackTo(
  field: FieldConfig,
  name: string,
  instance: Record<string, unknown>,
  args: DropArgs,
  live: () => Promise<Record<string, unknown> | undefined>
): Promise<SetBackTo | undefined> {
  if (!(await untouchedIn(field, instance, args))) return undefined;
  const current = await live();
  if (current !== undefined && holdsInstance(current, name)) return undefined;
  // New to both documents: only one sent without an id, as the instance write leaves absent only
  // such a one; an id a caller sends names an instance, which is judged.
  if (!holdsInstance(args.replaces, name)) {
    return instance.id === undefined ? "replaces" : undefined;
  }
  // Held before but not live: only where `replaces` is not live itself, and nobody else's text.
  if (current === undefined || (await args.othersMayHoldText())) {
    return undefined;
  }
  return "live";
}

/**
 * An instance as a new one, without the id a held change gave it, for the write to judge: a deep
 * copy, so the write's preparation of nested groups and lists never reaches the held change.
 */
function asNew(instance: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(instance);
  delete copy.id;
  return copy;
}

/**
 * Each field of the held change whose instance is a candidate (`setBackTo`), with what it would be
 * set back to and the instance, as new, for the write to judge.
 */
async function candidatesIn(
  document: Record<string, unknown>,
  args: DropArgs,
  live: () => Promise<Record<string, unknown> | undefined>
): Promise<{ to: Map<string, SetBackTo>; judged: Record<string, unknown> }> {
  const to = new Map<string, SetBackTo>();
  const judged: Record<string, unknown> = {};
  for (const field of directFieldGroupFields(args.fields)) {
    const name = (field as { name?: string }).name;
    if (name === undefined || !Object.hasOwn(document, name)) continue;
    const instance = instanceHeld(document[name]);
    if (!isPlainObject(instance)) continue;
    const back = await setBackTo(field, name, instance, args, live);
    if (back === undefined) continue;
    to.set(name, back);
    judged[name] = asNew(instance);
  }
  return { to, judged };
}

/**
 * `document`, a held change after this save, with each new field-group instance nobody filled in
 * that the instance write leaves absent set back (`setBackTo`). `live` is read only where the
 * change replaces a held one, which may hold less than live does. Gives `document` back where
 * nothing is left out.
 */
export async function withoutUntouchedNewInstances(
  document: Record<string, unknown>,
  args: DropArgs
): Promise<Record<string, unknown>> {
  let read: Promise<Record<string, unknown>> | undefined;
  const live = () =>
    args.live ? (read ??= args.live()) : Promise.resolve(undefined);
  const { to, judged } = await candidatesIn(document, args, live);
  if (to.size === 0) return document;
  const absent = await args.judgeAbsent(judged);
  const out = { ...document };
  for (const [name, back] of to) {
    if (!absent.has(name)) continue;
    const from = back === "replaces" ? args.replaces : ((await live()) ?? {});
    if (Object.hasOwn(from, name)) out[name] = from[name];
    else delete out[name];
  }
  return absent.size === 0 ? document : out;
}

/** A step of a path naming an instance's place in a list rather than a field. */
const INSTANCE_PLACE = /^\d+$/;

/**
 * Leaves out of a held change, in place, each field group placed directly in an instance that the
 * instance write left absent (`SaveComponentDataParams.absent`, a path such as `card.badge`, or
 * `cards.1.badge` for the second instance of a field holding a list): the instance holding it is
 * written without it, so going live the held change is judged as the direct write stored it. A
 * path through anything but those instances names nothing here and is passed over.
 */
export function leaveOutAbsentNested(
  document: Record<string, unknown>,
  paths: ReadonlySet<string>
): void {
  // Each field changed is copied whole first, so no other document sharing its values changes.
  const copied = new Set<string>();
  for (const path of paths) {
    const steps = path.split(".");
    if (steps.length < 2) continue;
    const last = steps.pop() as string;
    const top = steps[0];
    if (!copied.has(top) && Object.hasOwn(document, top)) {
      document[top] = structuredClone(document[top]);
      copied.add(top);
    }
    let holder: unknown = document;
    steps.forEach((step, at) => {
      if (Array.isArray(holder)) {
        // A place in a list, as the write numbered its instances.
        holder = INSTANCE_PLACE.test(step) ? holder[Number(step)] : undefined;
        return;
      }
      const value = isPlainObject(holder) ? holder[step] : undefined;
      // A list keeps its shape where a place in it comes next; a field's one instance is read in
      // either shape it is held in.
      holder = INSTANCE_PLACE.test(steps[at + 1] ?? "")
        ? value
        : instanceHeld(value);
    });
    if (isPlainObject(holder)) delete holder[last];
  }
}

/**
 * The held change's values, for the instance write to judge (never to write): each field's one
 * field-group instance without the id the save gave it, where the writer (`sent`) sent that
 * instance with none.
 *
 * A held change keys a language's text to the instance the save replaced, so an instance sent with
 * no id takes that instance's id (`withRowIds`). The instance write reads an id as a writer naming
 * an instance and judges it in full, so an untouched instance judged with the id the save gave it
 * had its empty required fields refused at a held save, where only the publish refuses them. Judged
 * as the writer sent it, it is judged as any instance sent with no id. The held change itself keeps
 * the id. An instance the writer sent with an id, a list of instances, and a field it did not send
 * are given back as they are.
 */
export function judgedAsTheWriterSentIt(
  values: Record<string, unknown>,
  sent: Readonly<Record<string, unknown>>,
  fields: readonly FieldConfig[]
): Record<string, unknown> {
  let judged: Record<string, unknown> | undefined;
  for (const field of directFieldGroupFields(fields)) {
    const name = (field as { name?: string }).name;
    if (
      name === undefined ||
      (field as { repeatable?: unknown }).repeatable === true
    )
      continue;
    const given = instanceHeld(values[name]);
    const own = instanceHeld(sent[name]);
    if (!isPlainObject(given) || given.id === undefined) continue;
    if (!isPlainObject(own) || own.id !== undefined) continue;
    const withoutId = { ...given };
    delete withoutId.id;
    judged ??= { ...values };
    // Kept in the shape the field holds it in.
    judged[name] = Array.isArray(values[name]) ? [withoutId] : withoutId;
  }
  return judged ?? values;
}
