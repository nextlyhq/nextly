/**
 * The values of a field group's instances, each under the name its field declares.
 *
 * An instance directly on a document, or directly in another such instance, is a row of its field
 * group's own table, whose columns a body may name (`card_note` for `cardNote`). Field rules,
 * validation, password hashing and hooks look a field up by its declared name, so a value is moved
 * to that name before any of them reads it: whoever may set the field stores it, whoever may not is
 * judged as for its name.
 *
 * What a group or a list holds is JSON, with no column in it: a key there is stored as it is sent,
 * and nothing inside one is looked at here, an instance a list holds included.
 *
 * @module domains/field-groups/declared-names-inside
 */

import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import {
  openNestedContainer,
  storedAtThisLevel,
} from "../../shared/lib/field-level-registry";
import { resolveComponentFieldMap } from "../versions/tag-component-types";

import { columnApartFrom, columnsNamedApart } from "./columns-named-apart";
import {
  fieldGroupOfInstance,
  isRecord,
  nameOf,
  type FieldGroupFieldsBySlug,
} from "./field-group-instances";
import { lookupOncePerFieldGroup } from "./live-read-access";
import type { FieldGroupDataService } from "./services/field-group-data-service";

/** The named fields stored at the level `fields` are declared for, a group with no name opened. */
function fieldsAt(
  fields: readonly FieldConfig[]
): { name: string; field: FieldConfig }[] {
  const declared = addressableFields(fields, {
    descendInto: storedAtThisLevel,
  }) as unknown as FieldConfig[];
  return declared.flatMap(field => {
    const name = nameOf(field);
    return name === undefined ? [] : [{ name, field }];
  });
}

/**
 * Which of an instance's two values stands, where one is under a column's name and one under the
 * declared name: whether the first is the field's. Asked only of a column of another name's.
 */
type Takes = (args: {
  slug: string;
  name: string;
  /** Whether the declared name is there too. */
  beside: boolean;
  /** Whether the column's name stands after it, so the row would be left with its value. */
  last: boolean;
}) => "take" | "drop" | "leave";

/**
 * What a caller sends: a value under a column's name is the field's where the declared name is not
 * there, and none where it is, whatever that holds. Taken out then, so what a hook is handed holds
 * no column's name a caller gave.
 */
const SENT: Takes = ({ beside }) => (beside ? "drop" : "take");

/**
 * What the hooks leave: the site's own values. One for a field kept per language is stored by its
 * column's name, over the declared one where it stands after it; the save leaves out any other,
 * and so does this.
 */
const leftByHooks =
  (translated: ReadonlyMap<string, ReadonlySet<string>>): Takes =>
  ({ slug, name, beside, last }) => {
    if (translated.get(slug)?.has(name) !== true) return "leave";
    return !beside || last ? "take" : "drop";
  };

/** What the walk is given: the field groups' fields, and which value stands. */
interface Walk {
  groups: FieldGroupFieldsBySlug;
  takes: Takes;
}

/**
 * The fields of a field group stored under a column of another name, each with that column; one
 * whose column is itself a field's declared name is left out, since the name says that field.
 */
function namedApartIn(
  own: readonly FieldConfig[]
): { name: string; column: string }[] {
  const names = new Set(fieldsAt(own).map(({ name }) => name));
  return [...names].flatMap(name => {
    const column = columnApartFrom(name);
    return column === undefined || names.has(column) ? [] : [{ name, column }];
  });
}

/**
 * One instance's own values, each under a column's name put under the declared one as `takes`
 * decides; the instance itself where nothing changes.
 */
function ownValuesNamed(
  instance: Record<string, unknown>,
  slug: string,
  own: readonly FieldConfig[],
  takes: Takes
): Record<string, unknown> {
  const order = Object.keys(instance);
  // A copy, which keeps what is under a symbol too.
  const named = { ...instance };
  let changed = false;
  for (const { name, column } of namedApartIn(own)) {
    if (!Object.hasOwn(named, column)) continue;
    const taken = takes({
      slug,
      name,
      beside: Object.hasOwn(instance, name),
      last: order.indexOf(column) > order.indexOf(name),
    });
    if (taken === "leave") continue;
    if (taken === "take") named[name] = named[column];
    delete named[column];
    changed = true;
  }
  return changed ? named : instance;
}

/**
 * One instance with its own values named ({@link ownValuesNamed}) and the instances placed
 * directly in it the same; itself where nothing changes.
 */
function namedInstance(
  instance: unknown,
  field: FieldConfig,
  walk: Walk
): unknown {
  if (!isRecord(instance)) return instance;
  const slug = fieldGroupOfInstance(field, instance);
  const own = slug === undefined ? undefined : walk.groups.get(slug);
  // An instance of no field group its field offers has no fields to name: its save refuses it.
  if (slug === undefined || own === undefined) return instance;
  return instancesNamed(
    ownValuesNamed(instance, slug, own, walk.takes),
    own,
    walk
  );
}

/** `value` with the instances its own field-group fields hold named ({@link namedInstance}). */
function instancesNamed(
  value: Record<string, unknown>,
  fields: readonly FieldConfig[],
  walk: Walk
): Record<string, unknown> {
  let out = value;
  for (const { name, field } of fieldsAt(fields)) {
    if (!isFieldGroupField(field) || !Object.hasOwn(value, name)) continue;
    const held = value[name];
    const named = Array.isArray(held)
      ? held.map(each => namedInstance(each, field, walk))
      : namedInstance(held, field, walk);
    const same = Array.isArray(held)
      ? (named as unknown[]).every((each, index) => each === held[index])
      : named === held;
    if (same) continue;
    if (out === value) out = { ...value };
    out[name] = named;
  }
  return out;
}

/** Every key `value` holds, at any depth, a container sent as its JSON text opened as well. */
function keysInside(value: unknown, into: Set<string>): Set<string> {
  if (typeof value === "string") {
    if (openNestedContainer(value) !== null) {
      keysInside(JSON.parse(value) as unknown, into);
    }
  } else if (Array.isArray(value)) {
    for (const held of value) keysInside(held, into);
  } else if (isRecord(value)) {
    for (const [key, held] of Object.entries(value)) {
      into.add(key);
      keysInside(held, into);
    }
  }
  return into;
}

/**
 * `data` with every value of its field groups' instances under the name its field declares, the
 * caller's own object left as it was; `data` itself where nothing moved. The document's own keys
 * are left to `declaredBodyOf` and `writableBodyOf`.
 *
 * Asked of what a caller sends (`from`), before a rule, a validator or a hook reads it, and again
 * of what the last hook leaves, never of what is stored: a value put under its field's name here
 * is judged as the field's by the same write.
 *
 * The field groups are read, once each, through the registry's own row cache or the write's
 * transaction (`executor`), and not at all where no key is a column's name of any of them, as in
 * an ordinary save.
 */
export async function withDeclaredNamesInside(params: {
  data: Record<string, unknown>;
  fields: readonly FieldConfig[];
  source: FieldGroupDataService | undefined;
  executor?: unknown;
  from: "caller" | "hooks";
}): Promise<Record<string, unknown>> {
  const { data, fields, source, executor, from } = params;
  const placed = fieldsAt(fields).filter(({ field }) =>
    isFieldGroupField(field)
  );
  const keys = new Set<string>();
  for (const { name } of placed) keysInside(data[name], keys);
  if (source === undefined || keys.size === 0) return data;
  // Not asked with a transaction's handle: the definitions are read on it, as the write reads them.
  const columns =
    executor === undefined ? await source.getColumnsNamedApart() : undefined;
  if (columns !== undefined && !columns.some(column => keys.has(column))) {
    return data;
  }
  const groups = await resolveComponentFieldMap(
    placed.map(({ field }) => field),
    lookupOncePerFieldGroup({
      getComponentFields: slug => source.getComponentFields(slug, executor),
    })
  );
  if (from === "caller") {
    return instancesNamed(data, fields, { groups, takes: SENT });
  }
  const translated = new Map<string, ReadonlySet<string>>();
  for (const [slug, own] of groups) {
    if (!columnsNamedApart(own).some(column => keys.has(column))) continue;
    const names = await source.getTranslatedFieldNames(slug, executor);
    if (names) translated.set(slug, names);
  }
  return instancesNamed(data, fields, {
    groups,
    takes: leftByHooks(translated),
  });
}
