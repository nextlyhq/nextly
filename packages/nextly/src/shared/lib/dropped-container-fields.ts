/**
 * The fields a write drops with what holds them, for a field type that asked
 * to judge its value being emptied (`PluginFieldType.validateEmpty`).
 *
 * A repeater's rows, a group, and a component held inside either are written
 * whole, and validation walks only what a write sends: a row it leaves out, a
 * group it clears, a component instance it removes, a row, group or instance
 * written without the field, or a row of a repeater inside a row it keeps,
 * takes the field's stored value away without its validator ever running.
 * Such a type is told of each one here, as a write emptying the field is told
 * of it, with the value the newest stored form held there.
 *
 * The stored containers are read on the write's own connection (inside its
 * transaction where it has one), and only where the write sends a container
 * holding such a field: once for the write, or once for each site language
 * where a container shared by every language holds such a field kept per
 * language, since dropping its row takes that field's value in each. Rows and repeatable instances
 * are matched by their id, so one a write moves is kept. A container that
 * can't be read is reported as such, so the type refuses what it can't judge.
 * A component at the top level is stored in its own table and judged by its
 * own write (`removed-instance-fields`).
 *
 * @module shared/lib/dropped-container-fields
 */
import { instanceHeld } from "../../domains/field-groups/one-instance";
import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "../../domains/field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../domains/field-groups/storage/field-group-type-key";
import { getFieldType } from "../../domains/schema/field-types/field-type-registry";
import type {
  PluginDroppedValue,
  PluginStoredValue,
} from "../../plugins/contributions";
import { addressableFields } from "../addressable-fields";

import { storedAtThisLevel } from "./field-level-registry";
import {
  carryStoredPasswords,
  instanceFieldsFor,
  type NamedField,
} from "./password-fields";
import { assignRepeaterRowIds } from "./repeater-row-ids";
import { sameApartFromIds } from "./same-apart-from-ids";

/** A field as the walk reads it: the validation pass's own shape. */
export interface ContainedField {
  readonly name?: string;
  readonly type: string;
  readonly fields?: readonly ContainedField[];
  /** Whether the field keeps a value per language. */
  readonly localized?: boolean;
}

/** A component's fields by its slug, as validation resolves them. */
export type ComponentFieldsOf = (
  slug: string
) => readonly ContainedField[] | undefined;

/** A field a write drops, where it was, and what it held. */
export interface DroppedField<F extends ContainedField = ContainedField> {
  readonly field: F;
  /** Where the field is told: in the written value where its row is kept. */
  readonly path: string;
  /**
   * Where the field was stored: the same place in the stored value, which a
   * kept row that moved holds at another index. Its read rules are asked
   * there.
   */
  readonly origin: string;
  /**
   * Whether a row, group or instance holding it was removed, rather than the
   * field left out of one kept: a removal takes it in every language, a field
   * left out of a kept row only in the language written.
   */
  readonly structural: boolean;
  readonly dropped: PluginDroppedValue;
}

/** A place in the walk: where it is told, and where it was stored. */
interface Place {
  readonly path: string;
  readonly origin: string;
}

/** The place one level down, by a field name. */
function under(at: Place, name: string): Place {
  return { path: fieldPath(at.path, name), origin: fieldPath(at.origin, name) };
}

/** The place of a stored row: by its place in the written list where kept. */
function rowPlace(at: Place, storedIndex: number, keptAt: number): Place {
  return {
    path: `${at.path}[${keptAt === -1 ? storedIndex : keptAt}]`,
    origin: `${at.origin}[${storedIndex}]`,
  };
}

/** The stored containers, by top-level name, or `unreadable` where a read was refused. */
export type StoredContainers =
  | ReadonlyMap<string, PluginStoredValue>
  | "unreadable";

type Values = Record<string, unknown>;

const UNREADABLE: PluginDroppedValue = { readable: false };

/** What the walk resolves components with, and the slugs it is inside. */
interface Walk {
  readonly components: ComponentFieldsOf | undefined;
  readonly out: DroppedField[];
}

/** The component fields a row-id or row-equality walk follows. */
function reachOf(components: ComponentFieldsOf | undefined) {
  return {
    fieldsOf: (slug: string) =>
      components?.(slug) as readonly NamedField[] | undefined,
  };
}

/** Whether the field's type asked to judge its value being emptied. */
function judgesEmptying(field: ContainedField): boolean {
  const type = getFieldType(field.type);
  return type?.validateEmpty === true && type.validate !== undefined;
}

/** The fields at a level, through unnamed groups that store theirs there. */
function atLevel(fields: readonly ContainedField[]): ContainedField[] {
  return addressableFields(fields, {
    descendInto: storedAtThisLevel,
  }) as unknown as ContainedField[];
}

function isContainer(field: ContainedField): boolean {
  return field.type === "repeater" || field.type === "group";
}

/** The slugs a component field may hold an instance of. */
function slugsOf(field: ContainedField): string[] {
  const { single, many } = extractFieldGroupReferences(field);
  return [...(single === undefined ? [] : [single]), ...(many ?? [])];
}

/** The fields of the component a stored or written instance is. */
function instanceFields(
  field: ContainedField,
  instance: Values,
  components: ComponentFieldsOf | undefined
): readonly ContainedField[] | undefined {
  if (components === undefined) return undefined;
  const { single, many } = extractFieldGroupReferences(field);
  const typed = readFieldGroupType(instance);
  const slug =
    single ??
    (typed !== undefined && many?.includes(typed) ? typed : undefined);
  return slug === undefined ? undefined : components(slug);
}

/**
 * Whether `field` holds, at any depth through repeaters, groups and
 * components, a field judging its emptying. A component reached again inside
 * itself is not walked twice.
 */
function holdsJudged(
  field: ContainedField,
  components: ComponentFieldsOf | undefined,
  seen: ReadonlySet<string> = new Set()
): boolean {
  if (isContainer(field)) {
    return atLevel(field.fields ?? []).some(
      inner => judgesEmptying(inner) || holdsJudged(inner, components, seen)
    );
  }
  if (!isFieldGroupFieldType(field.type) || components === undefined) {
    return false;
  }
  return slugsOf(field).some(slug => {
    if (seen.has(slug)) return false;
    const inside = new Set([...seen, slug]);
    return atLevel(components(slug) ?? []).some(
      inner => judgesEmptying(inner) || holdsJudged(inner, components, inside)
    );
  });
}

function isValues(value: unknown): value is Values {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a plain record: one an object literal or JSON makes. */
function isPlainRecord(value: Values): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/** A stored value as it was written: JSON text a column keeps, parsed. */
function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

/**
 * The top-level repeaters and groups a write sends that hold a field judging
 * its emptying: the names one stored read is asked for. None, and nothing is
 * read.
 */
export function watchedContainers(
  data: Values,
  fields: readonly ContainedField[],
  components?: ComponentFieldsOf
): string[] {
  return watchedFields(data, fields, components).map(field => field.name!);
}

/**
 * Whether a container the write sends, of those {@link watchedContainers}
 * names (an unnamed group's included), is shared by every language and holds
 * a judging field kept per language ({@link holdsTranslatedJudged}): its drops
 * are then judged in every language.
 */
export function sendsTranslatedJudged(
  data: Values,
  fields: readonly ContainedField[],
  components?: ComponentFieldsOf
): boolean {
  return watchedFields(data, fields, components).some(field =>
    holdsTranslatedJudged(field, components)
  );
}

/**
 * The containers {@link watchedContainers} names, as fields. One sent as
 * `undefined` is not among them: the write leaves its column as stored, so
 * nothing in it is dropped. Inside a container written whole, a field sent
 * as `undefined` is still left out of what is stored, and judged so.
 */
function watchedFields(
  data: Values,
  fields: readonly ContainedField[],
  components: ComponentFieldsOf | undefined
): ContainedField[] {
  return atLevel(fields).filter(
    field =>
      isContainer(field) &&
      holdsJudged(field, components) &&
      data[field.name!] !== undefined &&
      Object.hasOwn(data, field.name!)
  );
}

/** The stored containers, by top-level name, each as the value it holds. */
export function storedDocument(
  stored: ReadonlyMap<string, PluginStoredValue>
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  for (const [name, held] of stored) {
    if (held.kind === "value") document[name] = parsed(held.value);
  }
  return document;
}

/**
 * Every field judging its emptying that the write drops, read against the
 * stored containers `watchedContainers` named.
 */
export function droppedFields<F extends ContainedField>(
  data: Values,
  fields: readonly F[],
  stored: StoredContainers,
  components?: ComponentFieldsOf,
  /**
   * The stored containers in the write's own language, where `stored` is
   * another language's: the sent rows are given their ids against these, as
   * the write stores them, so a row the write keeps is kept in every
   * language, whatever another language's text in it.
   */
  identityFrom?: StoredContainers
): DroppedField<F>[] {
  const walk: Walk = { components, out: [] };
  const watched = watchedFields(data, fields, components);
  const names = watched.map(field => field.name!);
  if (stored === "unreadable") {
    for (const field of watched) unreadableIn(field, field.name!, walk);
    return walk.out as DroppedField<F>[];
  }
  const before = heldValues(stored, names);
  const identity =
    identityFrom === undefined || identityFrom === "unreadable"
      ? before
      : { ...before, ...heldValues(identityFrom, names) };
  const sent = withStoredIdentity(data, identity, watched, components);
  for (const field of watched) {
    const name = field.name!;
    if (!Object.hasOwn(before, name)) continue;
    containerDrops(
      field,
      sent[name],
      before[name],
      { path: name, origin: name },
      walk
    );
  }
  return walk.out as DroppedField<F>[];
}

/** What each container named holds in `stored`, by name. */
function heldValues(
  stored: ReadonlyMap<string, PluginStoredValue>,
  names: readonly string[]
): Values {
  const held: Values = {};
  for (const name of names) {
    const value = stored.get(name);
    if (value?.kind === "value") held[name] = parsed(value.value);
  }
  return held;
}

/**
 * A copy of `value` as storage keeps it: its JSON form, so what storage
 * leaves out (a function on an object a hook built, a property set to
 * undefined) is left out of the comparison too, rather than failing it.
 */
function asStored(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? undefined : (JSON.parse(text) as unknown);
}

/**
 * A copy of the containers the write sends, each row and instance given the
 * id its write will store it under (`assignRepeaterRowIds`), so a row is
 * paired with the stored one exactly as the write pairs it: an unchanged row
 * sent without its id keeps the stored row's identity, and is kept here too.
 * The ids are worked out on the rows as the write holds them, since the
 * write's comparison runs on those, and the drops are paired from them as
 * they are: a value storage drops (a function a hook left on a row) fails
 * the write's comparison and mints a fresh id, and this check counts the row
 * dropped with it rather than kept.
 */
function withStoredIdentity(
  data: Values,
  before: Values,
  watched: readonly ContainedField[],
  components: ComponentFieldsOf | undefined
): Values {
  const sent: Values = {};
  for (const field of watched) {
    sent[field.name!] = rawClone(parsed(data[field.name!]));
  }
  // A password the write left out is carried forward from what is stored,
  // before the ids are worked out: the write pairs the row once its omitted
  // password holds the stored hash again, so this check pairs it the same
  // way, and a row sent back unchanged is not judged a fresh one.
  carryStoredPasswords(
    sent,
    before,
    watched as readonly NamedField[],
    reachOf(components)
  );
  // A row id no text keeps (`isMalformedRowId`) is kept here, as every write
  // that stores one keeps it: a restore keeps what its version holds, and a
  // save onto a held change keeps one the change holds. Whether the write may
  // keep it is its own walk's to judge, by its own policy; refused here, a
  // restore the write deliberately supports would fail before a drop was
  // judged at all.
  assignRepeaterRowIds(
    sent,
    before,
    watched as readonly NamedField[],
    reachOf(components),
    { malformedIds: "keep" }
  );
  return sent;
}

/**
 * A copy of `value` that shares nothing with it, keeping what storage drops
 * of it (a function a hook left on a row): the comparison the write pairs
 * rows by runs on the rows as they hold, so this check pairs a row as the
 * write pairs it. Only a plain record and a list are rebuilt: any other
 * object keeps what the write's comparison reads of it (`sameApartFromIds`),
 * a date its time, so a date sent where `{}` is stored is no stored value. A
 * value that is no object takes its JSON form, as the write's own comparison
 * holds it by then.
 */
function rawClone(value: unknown): unknown {
  if (typeof value === "function") return value;
  if (Array.isArray(value)) return value.map(rawClone);
  if (value instanceof Date) return new Date(value.getTime());
  if (!isValues(value)) return asStored(value);
  if (!isPlainRecord(value)) return value;
  const out: Values = {};
  for (const [key, child] of Object.entries(value)) {
    // Defined, not assigned: an own key named `__proto__` stays a key the row
    // holds, as the write's comparison reads it, rather than setting the
    // copy's prototype and leaving the key out.
    Object.defineProperty(out, key, {
      value: rawClone(child),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** What a written repeater, group or component drops of the stored one at `path`. */
function containerDrops(
  field: ContainedField,
  sentValue: unknown,
  storedValue: unknown,
  at: Place,
  walk: Walk
): void {
  // A container held as JSON text is read as the value it holds; a leaf
  // never reaches here, so its text stays as it is.
  const written = parsed(sentValue);
  const stored = parsed(storedValue);
  if (field.type === "group") {
    if (!isValues(stored)) return;
    if (isValues(written)) {
      levelDrops(field.fields ?? [], written, stored, at, walk);
    } else everythingIn(field.fields ?? [], stored, at, walk);
    return;
  }
  if (field.type === "repeater") {
    rowDrops(written, stored, at, walk, () => field.fields ?? []);
    return;
  }
  componentDrops(field, written, stored, at, walk);
}

/** What a written component drops of the instance or list stored at `path`. */
function componentDrops(
  field: ContainedField,
  written: unknown,
  stored: unknown,
  at: Place,
  walk: Walk
): void {
  // One instance, or a list of them, each judged by its own component's
  // fields.
  const fieldsOf = (instance: Values) =>
    instanceFields(field, instance, walk.components) ?? [];
  // A field holding one instance takes it whole or in a list of one, which
  // its write stores as the instance (`instanceHeld`): both sides are read so.
  const one = (field as { repeatable?: unknown }).repeatable !== true;
  const held = one ? instanceHeld(stored) : stored;
  const sent = one ? instanceHeld(written) : written;
  if (Array.isArray(held)) {
    rowDrops(sent, held, at, walk, fieldsOf);
    return;
  }
  if (!isValues(held)) return;
  const sameKind =
    isValues(sent) && readFieldGroupType(sent) === readFieldGroupType(held);
  if (sameKind) levelDrops(fieldsOf(held), sent, held, at, walk);
  else everythingIn(fieldsOf(held), held, at, walk);
}

/** Each stored row or instance the written list drops, or keeps with less. */
function rowDrops(
  written: unknown,
  stored: unknown,
  at: Place,
  walk: Walk,
  fieldsOf: (row: Values) => readonly ContainedField[]
): void {
  if (!Array.isArray(stored)) return;
  const rows = Array.isArray(written) ? written : [];
  // Each written row keeps one stored row at most: two stored rows an
  // authored id names alike are not both kept by the one written row. Rows
  // with an id are paired first, so a row sent back as an id-less one was
  // can't take the written row a stored row's id names.
  const taken = new Set<number>();
  const keptBy = new Map<number, number>();
  for (const named of [true, false]) {
    stored.forEach((row, index) => {
      if (!isValues(row) || hasRowId(row) !== named) return;
      const kept = rows.findIndex(
        (each, at) =>
          !taken.has(at) && sameRow(each, row, fieldsOf(row), walk.components)
      );
      if (kept === -1) return;
      taken.add(kept);
      keptBy.set(index, kept);
    });
  }
  stored.forEach((row, index) => {
    if (!isValues(row)) return;
    const kept = keptBy.get(index) ?? -1;
    const place = rowPlace(at, index, kept);
    if (kept === -1) everythingIn(fieldsOf(row), row, place, walk);
    else levelDrops(fieldsOf(row), rows[kept] as Values, row, place, walk);
  });
}

/**
 * Whether a written row is the stored one: by the id the write stores it
 * under, and of the same component where it is an instance. A stored row with
 * no id is kept only by a written row that holds the same apart from ids, so
 * one nothing can name counts as dropped unless it is sent back as it was.
 */
function sameRow(
  written: unknown,
  stored: Values,
  fields: readonly ContainedField[],
  components: ComponentFieldsOf | undefined
): boolean {
  if (!isValues(written)) return false;
  if (readFieldGroupType(written) !== readFieldGroupType(stored)) return false;
  if (hasRowId(stored)) return String(written.id) === String(stored.id);
  return sameApartFromIds(
    written,
    stored,
    fields,
    instanceFieldsFor(reachOf(components))
  );
}

/** Whether a stored row carries an id a written row can name it by. */
function hasRowId(row: Values): boolean {
  return typeof row.id === "string" || typeof row.id === "number";
}

/** What a written row, group or instance drops of the stored one, field by field. */
function levelDrops(
  fields: readonly ContainedField[],
  written: Values,
  stored: Values,
  place: Place,
  walk: Walk
): void {
  for (const field of atLevel(fields)) {
    const name = field.name!;
    const at = under(place, name);
    // Sent: a judging field is judged by its own validator as written. One
    // sent as `undefined` is stored as left out, so it is judged as dropped.
    if (Object.hasOwn(written, name) && written[name] !== undefined) {
      if (holdsJudged(field, walk.components)) {
        containerDrops(field, written[name], stored[name], at, walk);
      }
      continue;
    }
    // Left out of a row, group or instance written whole: dropped with what
    // it held. A field left out is the written language's alone; a container
    // left out takes its rows in every language.
    dropsOf(field, stored[name], at, walk, !judgesEmptying(field));
  }
}

/**
 * Whether `fields` hold, at any depth through repeaters, groups and the
 * components `components` resolves, a field judging its emptying: whether a
 * removal of what holds them is worth reading.
 */
export function holdsJudgedField(
  fields: readonly ContainedField[],
  components?: ComponentFieldsOf
): boolean {
  return atLevel(fields).some(
    field => judgesEmptying(field) || holdsJudged(field, components)
  );
}

/**
 * Every field judging its emptying that a removed instance or row held,
 * with what it held: a component instance a write removes whole.
 */
export function droppedWith<F extends ContainedField>(
  fields: readonly F[],
  stored: Record<string, unknown>,
  path: string,
  components?: ComponentFieldsOf
): DroppedField<F>[] {
  const walk: Walk = { components, out: [] };
  everythingIn(fields, stored, { path, origin: path }, walk);
  return walk.out as DroppedField<F>[];
}

/** A field's path under `path`, or its own name at the top. */
function fieldPath(path: string, name: string): string {
  return path === "" ? name : `${path}.${name}`;
}

/**
 * Whether a container shared by every language (not itself kept per
 * language) holds, at any depth, a judging field kept per language: dropping
 * one of its rows or clearing it takes that field's value in every language,
 * so each language's is judged.
 */
function holdsTranslatedJudged(
  field: ContainedField,
  components?: ComponentFieldsOf,
  seen: ReadonlySet<string> = new Set()
): boolean {
  if (field.localized === true) return false;
  const inside = (fields: readonly ContainedField[], at: ReadonlySet<string>) =>
    atLevel(fields).some(inner =>
      judgesEmptying(inner)
        ? inner.localized === true
        : holdsTranslatedJudged(inner, components, at)
    );
  if (isContainer(field)) return inside(field.fields ?? [], seen);
  if (!isFieldGroupFieldType(field.type) || components === undefined) {
    return false;
  }
  return slugsOf(field).some(
    slug =>
      !seen.has(slug) &&
      inside(components(slug) ?? [], new Set([...seen, slug]))
  );
}

/** Every judging field in a dropped row, group or instance. */
function everythingIn(
  fields: readonly ContainedField[],
  stored: Values,
  place: Place,
  walk: Walk
): void {
  for (const field of atLevel(fields)) {
    dropsOf(field, stored[field.name!], under(place, field.name!), walk);
  }
}

/** One field dropped whole: itself if it judges its emptying, or what it holds. */
function dropsOf(
  field: ContainedField,
  stored: unknown,
  at: Place,
  walk: Walk,
  structural = true
): void {
  if (judgesEmptying(field)) {
    // Nothing held, nothing dropped.
    if (!isEmpty(stored)) {
      walk.out.push({
        field,
        path: at.path,
        origin: at.origin,
        structural,
        dropped: { readable: true, stored },
      });
    }
    return;
  }
  if (!holdsJudged(field, walk.components)) return;
  // A repeater, group or component dropped whole drops everything it held.
  containerDrops(field, undefined, stored, at, walk);
}

/** Every judging field a container could hold, for one whose stored value can't be read. */
function unreadableIn(
  container: ContainedField,
  path: string,
  walk: Walk,
  seen: ReadonlySet<string> = new Set()
): void {
  const listed = container.type !== "group";
  const at = (name: string) => `${listed ? `${path}[]` : path}.${name}`;
  const levels: {
    fields: readonly ContainedField[];
    seen: ReadonlySet<string>;
  }[] = isContainer(container)
    ? [{ fields: container.fields ?? [], seen }]
    : slugsOf(container)
        .filter(slug => !seen.has(slug))
        .map(slug => ({
          fields: walk.components?.(slug) ?? [],
          seen: new Set([...seen, slug]),
        }));
  for (const level of levels) {
    for (const field of atLevel(level.fields)) {
      if (judgesEmptying(field)) {
        walk.out.push({
          field,
          path: at(field.name!),
          origin: at(field.name!),
          structural: true,
          dropped: UNREADABLE,
        });
      } else if (holdsJudged(field, walk.components, level.seen)) {
        unreadableIn(field, at(field.name!), walk, level.seen);
      }
    }
  }
}
