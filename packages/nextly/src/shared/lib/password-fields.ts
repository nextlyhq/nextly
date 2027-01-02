/**
 * Password-field value handling for the entry write/read paths.
 *
 * `password`-type fields hold secrets, so they get the same treatment as
 * user credentials: bcrypt-hashed before storage and never serialized back
 * to clients. Verification against a stored hash goes through
 * `verifyPassword` from `auth/password`.
 *
 * Password fields can live at any depth — directly on a collection, or
 * nested inside a `group` or `repeater` container — so every helper here
 * descends into container values. A nested password must never be stored
 * in plaintext or returned in a response.
 *
 * @module shared/lib/password-fields
 */

import { hashPassword } from "../../auth/password";
import { keepWhatAllKept } from "../../domains/field-groups/field-group-instances";
import { extractFieldGroupReferences } from "../../domains/field-groups/storage/field-group-field-type";
import {
  isFieldGroupTypeKey,
  readFieldGroupType,
} from "../../domains/field-groups/storage/field-group-type-key";
import {
  isTextByInstance,
  recordsIn,
  withTextsRead,
} from "../../domains/i18n/held-text";
import { UNPLACED } from "../../domains/i18n/shared-structure";
import { hiddenColumnNames } from "../../domains/schema/extension/active-schema";
import { NextlyError } from "../../errors";
import { systemColumnNames } from "../../lib/system-columns";
import { addressableFields } from "../addressable-fields";

import { toCamelCase, toSnakeCase } from "./case-conversion";
import { parsedValue } from "./json-column-value";
import { isPlainObject } from "./plain-copy";
import { pairRowsById, rowId, storedIndexOf } from "./row-pairing";
import { sameApartFromIds, type InstanceFieldsOf } from "./same-apart-from-ids";

/**
 * The minimal field shape both FieldConfig and FieldDefinition satisfy.
 * Exported for the other walks over the same values (`repeater-row-ids`).
 */
export interface NamedField {
  name?: string;
  // `string`, not the strict field-type union: these helpers accept both
  // code-first FieldConfig[] and runtime FieldDefinition[], whose `type`
  // unions differ, so `string` is their only common supertype.
  type: string;
  /** Nested fields for `group` / `repeater` container types. */
  fields?: NamedField[];
}

/** A `group` value is one object; a `repeater` value is an array of rows. */
function containerRows(
  value: unknown,
  type: string
): Record<string, unknown>[] {
  if (type === "group") {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? [value as Record<string, unknown>]
      : [];
  }
  if (type === "repeater") {
    return Array.isArray(value)
      ? value.filter(
          (row): row is Record<string, unknown> =>
            row !== null && typeof row === "object" && !Array.isArray(row)
        )
      : [];
  }
  return [];
}

/**
 * Resolve a container field value to its descendable rows. On SQLite a
 * `group` / `repeater` is stored as a JSON string, so the raw value must be
 * parsed before its nested passwords are reachable. `serialize()` writes the
 * (mutated) container back in the original shape — a string when the input
 * was a string, so the column type is preserved. Returns null when a string
 * value is not valid JSON (nothing to descend into).
 */
function openContainer(
  value: unknown,
  type: string
): { rows: Record<string, unknown>[]; serialize: () => unknown } | null {
  const wasString = typeof value === "string";
  let container: unknown = value;
  if (wasString) {
    try {
      container = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return {
    rows: containerRows(container, type),
    serialize: () => (wasString ? JSON.stringify(container) : container),
  };
}

/**
 * Where the walk below may follow a field-group reference: the fields of the
 * field group a slug names, and whether to follow one placed directly on the
 * entry.
 *
 * A field group held INLINE, inside a group, a repeater or another field
 * group's container, is stored in that container's value, so its passwords
 * sit there too and only this walk reaches them. One placed directly on the
 * entry is stored in its own table, and hashed and withheld by the save and
 * the read that handle that table; an entry-level walk leaves it alone, or a
 * hash would be hashed again. A snapshot holds every instance inline, so it
 * follows both (`direct`).
 */
export interface FieldGroupReach {
  /** The fields of the field group `slug` names, or `undefined` when unknown. */
  fieldsOf(slug: string): readonly NamedField[] | undefined;
  /** Follow a field group placed directly on the entry as well. */
  direct?: boolean;
  /**
   * Whether a field of the entry holds a value per language, keyed by code:
   * a read of every translation returns each translated field that way, so
   * the walk descends into each language's value in turn.
   */
  keyedByLanguage?: (field: NamedField) => boolean;
  /**
   * Every registered field group's password fields (`passwordFieldsIn`), which a snapshot's text is
   * judged by where whose it is isn't known: what a language's waiting change keeps beside a row
   * (`UNPLACED`), kept back whole where this is absent, and a text by instance id of a field group
   * `fieldsOf` doesn't know. `"keep"` leaves all such text as it is, for a walk that changes what
   * is stored: whether a value there is a password isn't certain.
   */
  everyPassword?: readonly NamedField[] | "keep";
}

/**
 * The reach of fields that hold no field group inline. A walk given it that
 * meets one anyway treats it as unknown: a write refuses and a read withholds
 * it, so a caller that wrongly passes this fails visibly, never by leaking.
 */
export const NO_FIELD_GROUPS: FieldGroupReach = { fieldsOf: () => undefined };

/**
 * An instance the walk meets but cannot read: one whose field group it has no
 * fields for. Returns whether to withhold that instance from the value.
 */
type OnUnknown = (slug: string | undefined) => boolean;

/** What one walk does at each level, and with an instance it cannot read. */
interface PasswordWalk {
  reach: FieldGroupReach;
  /**
   * The fields declared directly at one level of the value: the entry, a
   * container row, or an inline field-group instance.
   */
  level: (
    level: Record<string, unknown>,
    fields: readonly NamedField[]
  ) => void;
  onUnknown: OnUnknown;
  /**
   * An untyped row of a dynamic zone: judged by every candidate's fields at
   * once, which over-strips rather than leaks, or treated as unknown where
   * guessing its schema would damage it.
   */
  untypedZoneRows: "union" | "unknown";
}

/**
 * Visit every level of `value` that can hold a password, at any depth: the
 * value itself, through layout containers, groups and repeaters (held as
 * JSON text on SQLite, and written back in that shape), and through the field
 * groups they hold inline.
 *
 * The one traversal password handling has: the write's hash, the read's
 * strip and a snapshot's strip are each this walk with a different `level`,
 * so they cannot disagree about where a password can be. Bounded by the data,
 * which is finite, rather than by the schema, which may reference itself.
 */
function walkPasswordLevels(
  value: unknown,
  fields: readonly NamedField[],
  walk: PasswordWalk,
  atEntry = true,
  open: WeakSet<object> = new WeakSet()
): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const row of value) walkPasswordLevels(row, fields, walk, atEntry);
    return;
  }
  const level = value as Record<string, unknown>;
  walk.level(level, fields);
  for (const field of fields) walkLevelField(level, field, walk, atEntry, open);
}

/** {@link walkPasswordLevels} through one field of a level. */
function walkLevelField(
  level: Record<string, unknown>,
  field: NamedField,
  walk: PasswordWalk,
  atEntry: boolean,
  open: WeakSet<object>
): void {
  if (!field.name) {
    // A layout container keeps its fields on this level. `open` holds the
    // ones open on this path, so one that reaches itself terminates.
    if (!field.fields || open.has(field)) return;
    open.add(field);
    walkPasswordLevels(level, field.fields, walk, atEntry, open);
    open.delete(field);
    return;
  }
  if (!(field.name in level)) return;
  if (atEntry && walk.reach.keyedByLanguage?.(field) === true) {
    walkEachLanguage(level, field.name, field, walk);
  } else {
    walkNamedField(level, field.name, field, walk, atEntry);
  }
}

/** {@link walkPasswordLevels} through the value one named field holds. */
function walkNamedField(
  level: Record<string, unknown>,
  name: string,
  field: NamedField,
  walk: PasswordWalk,
  atEntry: boolean
): void {
  // A container first: a reference rewritten into one (`expandComponentFields`)
  // keeps the slug it named, and its fields already say what it holds.
  if (field.fields && (field.type === "group" || field.type === "repeater")) {
    walkContainer(level, name, field.type, field.fields, walk);
    return;
  }
  const { single, many } = extractFieldGroupReferences(field);
  if (single !== undefined || many !== undefined) {
    if (atEntry && walk.reach.direct !== true) return;
    walkFieldGroupValue(level, name, { single, many }, walk);
  }
}

/** {@link walkPasswordLevels} through the rows of one group or repeater. */
function walkContainer(
  level: Record<string, unknown>,
  name: string,
  type: string,
  fields: readonly NamedField[],
  walk: PasswordWalk
): void {
  const opened = openContainer(level[name], type);
  if (!opened) return;
  for (const row of opened.rows) walkPasswordLevels(row, fields, walk, false);
  level[name] = opened.serialize();
}

/**
 * {@link walkNamedField} for a field holding one value per language: each
 * language's value walked as the field's own, and written back, or left out
 * where the walk withheld it.
 */
function walkEachLanguage(
  level: Record<string, unknown>,
  name: string,
  field: NamedField,
  walk: PasswordWalk
): void {
  const byLanguage = level[name];
  if (
    byLanguage === null ||
    typeof byLanguage !== "object" ||
    Array.isArray(byLanguage)
  ) {
    walkNamedField(level, name, field, walk, true);
    return;
  }
  const values = byLanguage as Record<string, unknown>;
  for (const code of Object.keys(values)) {
    const holder: Record<string, unknown> = { [name]: values[code] };
    walkNamedField(holder, name, field, walk, true);
    if (name in holder) values[code] = holder[name];
    else delete values[code];
  }
}

/**
 * {@link walkPasswordLevels} through the instances one field-group field
 * holds: one object, or a list of them. An instance the walk cannot read is
 * withheld where `onUnknown` says so: a list keeps the rest, and a single
 * instance leaves the field.
 */
function walkFieldGroupValue(
  holder: Record<string, unknown>,
  name: string,
  references: { single?: string; many?: string[] },
  walk: PasswordWalk
): void {
  rewriteValue(holder, name, value => {
    const { direct, everyPassword } = walk.reach;
    const texts =
      direct === true && everyPassword !== "keep" && textsByInstance(value);
    if (texts) {
      return Object.fromEntries(
        texts.filter(([, text]) => keepsInstance(text, references, walk, true))
      );
    }
    const isList = Array.isArray(value);
    const rows = isList ? (value as unknown[]) : [value];
    const kept = rows.filter(row => keepsInstance(row, references, walk));
    if (isList) return kept;
    return kept.length === 0 ? WITHHELD : kept[0];
  });
}

/** The entries of a language's held text kept by instance id; none for any other value. */
function textsByInstance(value: unknown): [string, unknown][] | undefined {
  return isPlainObject(value) && isTextByInstance(value)
    ? Object.entries(value)
    : undefined;
}

/** Walks `text`, whose field group isn't known, by `everyPassword` at any depth, in JSON text too. */
function walkByEveryPassword(
  text: Record<string, unknown>,
  everyPassword: readonly NamedField[],
  level: PasswordWalk["level"]
): void {
  const read = withTextsRead(text) as Record<string, unknown>;
  for (const held of recordsIn(read)) level(held, everyPassword);
  keepWhatAllKept(text, [read]);
}

/** {@link walkPasswordLevels} through what a snapshot's `instance` keeps that is laid on nothing. */
function walkUnplaced(
  instance: Record<string, unknown>,
  { reach: { direct, everyPassword }, level }: PasswordWalk
): void {
  if (direct !== true || everyPassword === "keep") return;
  const text = instance[UNPLACED];
  if (everyPassword !== undefined && isPlainObject(text)) {
    walkByEveryPassword(text, everyPassword, level);
  } else {
    delete instance[UNPLACED];
  }
}

/** What {@link rewriteValue} is told to leave out of the holder. */
const WITHHELD = Symbol("withheld");

/**
 * Rewrite one value of `holder` through `rewrite`, parsing it first where it
 * is held as JSON text and writing it back in that shape; a value that is not
 * valid JSON is left alone. Exported so every walk over a container's value
 * opens and writes it back one way.
 */
export function rewriteValue(
  holder: Record<string, unknown>,
  name: string,
  rewrite: (value: unknown) => unknown
): void {
  const wasString = typeof holder[name] === "string";
  let value: unknown = holder[name];
  if (wasString) {
    try {
      value = JSON.parse(value as string);
    } catch {
      return;
    }
  }
  const next = rewrite(value);
  if (next === WITHHELD) {
    delete holder[name];
    return;
  }
  holder[name] = wasString ? JSON.stringify(next) : next;
}

/**
 * Walk one instance a field-group field holds, and say whether it stays:
 * anything that is not an instance stays as it is, and one whose fields are
 * not known stays only where `onUnknown` does not withhold it. `held` says it is a language's held
 * text, judged by every password there is where its field group is not known.
 */
function keepsInstance(
  row: unknown,
  references: { single?: string; many?: string[] },
  walk: PasswordWalk,
  held = false
): boolean {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    return true;
  }
  const instance = row as Record<string, unknown>;
  walkUnplaced(instance, walk);
  const fields = instanceFields(instance, references, walk);
  if (fields === undefined) {
    const { everyPassword } = walk.reach;
    if (held && everyPassword !== undefined && everyPassword !== "keep") {
      walkByEveryPassword(instance, everyPassword, walk.level);
      return true;
    }
    return !walk.onUnknown(references.single ?? readFieldGroupType(instance));
  }
  walkPasswordLevels(instance, fields, walk, false);
  return true;
}

/**
 * The fields one instance is judged by: its field group's, or for a dynamic
 * zone's row the field group its type names. `undefined` when they are not
 * known. Exported so every walk reads an inline instance by the same fields.
 *
 * Generic in the field shape `reach` holds, so a walk whose fields are richer
 * than `NamedField` (the relationship walk's) is handed back its own shape
 * rather than having to cast the answer up again.
 */
export function instanceFields<F extends NamedField = NamedField>(
  instance: Record<string, unknown>,
  { single, many }: { single?: string; many?: string[] },
  {
    reach,
    untypedZoneRows,
  }: Pick<PasswordWalk, "untypedZoneRows"> & {
    reach: Pick<FieldGroupReach, "direct"> & {
      fieldsOf(slug: string): readonly F[] | undefined;
    };
  }
): readonly F[] | undefined {
  const typed = readFieldGroupType(instance);
  // A snapshot (`direct`) is the server's own record of an instance, and
  // tags it with the field group it held when captured, which the field
  // may have been pointed away from since: it is read by that one. A live
  // value's tag is the writer's to set, so there it names only one of the
  // field's own field groups.
  if (reach.direct === true && typed !== undefined) {
    return reach.fieldsOf(typed);
  }
  if (single !== undefined) return reach.fieldsOf(single);
  const candidates = many ?? [];
  if (typed !== undefined) {
    return candidates.includes(typed) ? reach.fieldsOf(typed) : undefined;
  }
  if (untypedZoneRows === "unknown") return undefined;
  // In the caller's field shape, so the generic answer above holds here too.
  const union: F[] = [];
  for (const slug of candidates) {
    const found = reach.fieldsOf(slug);
    if (found === undefined) return undefined;
    union.push(...found);
  }
  return union;
}

/** The password fields among `fields`, at any depth. */
export function passwordFieldsIn(fields: readonly NamedField[]): NamedField[] {
  return fields.flatMap(field => [
    ...(field.type === "password" ? [field] : []),
    ...passwordFieldsIn(field.fields ?? []),
  ]);
}

/** The password fields declared directly among `fields`, by name. */
function passwordNames(fields: readonly NamedField[]): string[] {
  return fields.flatMap(field =>
    field.type === "password" && field.name ? [field.name] : []
  );
}

/** A write cannot hash what it cannot read, so it refuses rather than store it. */
const refuseUnknown: OnUnknown = slug => {
  throw NextlyError.internal({
    logContext: {
      reason: "password-field-group-unresolved",
      fieldGroup: slug ?? null,
    },
  });
};

/**
 * Give each group, repeater row and inline field-group instance of `data` that
 * holds a password, at any depth, an object of its own in `data`, so what a
 * write then puts into it reaches neither the object its caller passed nor
 * another place that holds the same one.
 *
 * Only those on the way to a password: every other value, and `data` itself,
 * stays the very object it was. A new one holds all the old one held, its
 * symbol keys and their order included. An instance of a class is not rebuilt,
 * which would lose what the class keeps in it, and is written into as given.
 */
export function ownPasswordContainers(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach
): void {
  ownLevel(data, fields, reach, true);
}

/** {@link ownPasswordContainers} at one level, whose object is the write's own already. */
function ownLevel(
  level: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  atEntry: boolean,
  open: WeakSet<object> = new WeakSet()
): void {
  for (const field of fields) {
    if (!field.name) {
      // A layout container keeps its fields on this level. `open` holds the
      // ones open on this path, so one that reaches itself terminates.
      if (!field.fields || open.has(field)) continue;
      open.add(field);
      ownLevel(level, field.fields, reach, atEntry, open);
      open.delete(field);
      continue;
    }
    if (!Object.hasOwn(level, field.name)) continue;
    const fieldsOf = heldFieldsOf(field, reach, atEntry);
    if (fieldsOf === undefined) continue;
    const held = level[field.name];
    const own = ownValue(held, fieldsOf, reach);
    if (own !== held) level[field.name] = own;
  }
}

/** What one field holds, rebuilt where a password is on the way: the very value otherwise. */
function ownValue(
  held: unknown,
  fieldsOf: (held: unknown) => readonly NamedField[] | undefined,
  reach: FieldGroupReach
): unknown {
  if (!Array.isArray(held)) return ownHeld(held, fieldsOf(held), reach);
  const own = held.map(one => ownHeld(one, fieldsOf(one), reach));
  return held.every((one, at) => one === own[at]) ? held : own;
}

/** The fields of one row, group or inline instance `field` holds; undefined for a field that holds none. */
function heldFieldsOf(
  field: NamedField,
  reach: FieldGroupReach,
  atEntry: boolean
): ((held: unknown) => readonly NamedField[] | undefined) | undefined {
  const { fields, type } = field;
  if (fields && (type === "group" || type === "repeater")) return () => fields;
  const references = extractFieldGroupReferences(field);
  if (references.single === undefined && references.many === undefined) {
    return undefined;
  }
  // One placed directly on the entry is stored, and hashed, in its own table.
  if (atEntry && reach.direct !== true) return undefined;
  // Read as a save reads a live value, whose type its writer sets: a field of
  // one field group holds that one whatever type the value claims. One of
  // several with no type may be any of them.
  const lookup = {
    reach: { fieldsOf: (slug: string) => reach.fieldsOf(slug) },
    untypedZoneRows: "union" as const,
  };
  return held =>
    isPlainRecord(held) ? instanceFields(held, references, lookup) : undefined;
}

/** `held` as an object of its own where its fields reach a password, and otherwise as it is. */
function ownHeld(
  held: unknown,
  fields: readonly NamedField[] | undefined,
  reach: FieldGroupReach
): unknown {
  if (!isPlainObject(held) || fields === undefined) return held;
  const isPassword = (field: NamedField) => field.type === "password";
  if (!reachesFrom(fields, reach, isPassword, new Set(), false)) return held;
  const own: Record<string, unknown> =
    Object.getPrototypeOf(held) === null
      ? Object.assign(Object.create(null) as Record<string, unknown>, held)
      : { ...held };
  ownLevel(own, fields, reach, false);
  return own;
}

/**
 * Hash every provided password-field value in `data`, at every depth (see
 * {@link walkPasswordLevels}): in place on `data` itself, and inside its
 * containers in objects of their own ({@link ownPasswordContainers}).
 *
 * Semantics per value:
 * - non-empty string → replaced with its bcrypt hash (always; pre-hashed
 *   detection heuristics are deliberately avoided)
 * - `null` → kept, clearing the stored value
 * - empty or whitespace-only string, or non-string → key removed; on update
 *   that means "keep the stored hash", on create it means "store nothing"
 *   (matches how entry validation treats whitespace-only as empty, so an
 *   optional password of spaces can't silently replace the stored hash)
 *
 * `keep` names values that are already stored hashes, put back where a field
 * rule denied changing them: hashed again, a hash would never verify the
 * password it was made from.
 */
export async function hashPasswordFieldValues(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  keep?: ReadonlySet<string>
): Promise<void> {
  ownPasswordContainers(data, fields, reach);
  const toHash = (value: unknown): value is string =>
    typeof value === "string" && value.trim() !== "" && !keep?.has(value);
  // Hashing is asynchronous and the walk is not: it writes a JSON-text
  // container back as it leaves it. So the values are read first, from a
  // copy, hashed, and only then put in place by a second walk, while each
  // container it rewrites is still open. Each occurrence gets a hash of its
  // own, with its own salt, so two fields holding one password store
  // different hashes and don't show that they match.
  const plain: string[] = [];
  walkPasswordLevels(detachForReading(data), fields, {
    reach,
    onUnknown: refuseUnknown,
    untypedZoneRows: "unknown",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) {
        const value = level[name];
        if (toHash(value)) plain.push(value);
      }
    },
  });
  const hashed = new Map<string, string[]>();
  for (const value of plain) {
    const hash = await hashPassword(value);
    const queue = hashed.get(value);
    if (queue) queue.push(hash);
    else hashed.set(value, [hash]);
  }
  walkPasswordLevels(data, fields, {
    reach,
    onUnknown: refuseUnknown,
    untypedZoneRows: "unknown",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) {
        if (!(name in level)) continue;
        const value = level[name];
        if (value === null) continue;
        if (typeof value !== "string" || value.trim() === "") {
          delete level[name];
        } else if (toHash(value)) {
          level[name] = hashed.get(value)?.shift();
        }
      }
    },
  });
}

/**
 * Remove password-field values from an entry about to be serialized to a
 * client, at every depth (see {@link walkPasswordLevels}). Stored hashes are
 * write-only: exposing them enables offline cracking, and the plaintext must
 * never round-trip through the admin.
 *
 * An inline field-group instance whose fields are not known is withheld: what
 * it holds cannot be told apart from a password.
 */
export function stripPasswordFieldValues(
  entry: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach
): void {
  walkPasswordLevels(entry, fields, {
    reach,
    onUnknown: () => true,
    untypedZoneRows: "union",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) delete level[name];
    },
  });
}

/**
 * Strip password values out of a snapshot, which holds every field-group
 * instance inline, through every reference (see {@link walkPasswordLevels}).
 * `onUnknown` is told the slug of an instance whose fields are not known;
 * absence is missing information, never permission, so the default refuses.
 */
export function stripSnapshotPasswords(
  snapshot: unknown,
  fields: readonly NamedField[],
  fieldsOf: (slug: string) => readonly NamedField[] | undefined,
  onUnknown: (slug: string) => void,
  /** See {@link FieldGroupReach.everyPassword}. */
  everyPassword?: FieldGroupReach["everyPassword"]
): void {
  walkPasswordLevels(snapshot, fields, {
    reach: { fieldsOf, direct: true, everyPassword },
    onUnknown: slug => {
      onUnknown(slug ?? "");
      return false;
    },
    untypedZoneRows: "union",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) delete level[name];
    },
  });
}

/**
 * The password values `data` holds at every depth, as stored: the hashes a
 * write may put back where a rule denied changing them.
 */
export function storedPasswordValues(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach
): Set<string> {
  const found = new Set<string>();
  walkPasswordLevels(detachForReading(data), fields, {
    reach,
    onUnknown: () => false,
    untypedZoneRows: "union",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) {
        const value = level[name];
        if (typeof value === "string" && value !== "") found.add(value);
      }
    },
  });
  return found;
}

/**
 * Put back in `data` the stored hash of each password an update leaves out of
 * a container it writes whole, or sends blank, and return those hashes, which
 * the hashing pass then keeps rather than hashing again (`keep` in
 * {@link hashPasswordFieldValues}).
 *
 * A group, a repeater, or a field group held inline in one is stored as one
 * value and written whole, so a password the update does not resend would
 * otherwise be dropped with the rest of the old value. Reads never return a
 * stored password, so every edit that does not set one sends its container
 * without it. A password left out at the entry's own level is a column the
 * update does not write, and is kept already. `null` still clears the stored
 * value, and a new value replaces it.
 *
 * `stored` is the row as stored, hashes included, never a read shape: those
 * withhold passwords. Repeater rows, and the instances of a list of field
 * groups, pair with stored ones as the field-rule carry-forward pairs them
 * (`passwordCandidates`): by id where rows carry one, so a reordered row keeps its
 * own, and a new row, or one repeating an id, takes none.
 *
 * Put into containers of `data`'s own ({@link ownPasswordContainers}).
 */
export function carryStoredPasswords(
  data: Record<string, unknown>,
  stored: Record<string, unknown> | undefined,
  fields: readonly NamedField[],
  reach: FieldGroupReach
): Set<string> {
  const kept = new Set<string>();
  if (stored) {
    ownPasswordContainers(data, fields, reach);
    carryLevel(data, stored, fields, reach, true, kept);
  }
  return kept;
}

/** {@link carryStoredPasswords} at one level of the value. */
function carryLevel(
  level: Record<string, unknown>,
  stored: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  atEntry: boolean,
  kept: Set<string>,
  // Where `level` sits in the document, as a path prefix ("lines.1."), so a
  // refusal names the row it means.
  at = ""
): void {
  for (const field of fields) {
    carryField(level, stored, field, reach, atEntry, kept, at);
  }
}

/** {@link carryLevel} through one field of a level. */
function carryField(
  level: Record<string, unknown>,
  stored: Record<string, unknown>,
  field: NamedField,
  reach: FieldGroupReach,
  atEntry: boolean,
  kept: Set<string>,
  at: string
): void {
  if (!field.name) {
    // A layout container keeps its fields on this level.
    if (field.fields) {
      carryLevel(level, stored, field.fields, reach, atEntry, kept, at);
    }
    return;
  }
  if (field.type === "password") {
    // At the entry's own level, a password left out is a column the update
    // does not write, and is kept already.
    if (!atEntry) carryPassword(level, field.name, stored[field.name], kept);
    return;
  }
  // Own keys only: a field may be named like a member every object inherits.
  if (Object.hasOwn(level, field.name)) {
    carryHeld(level, stored, field.name, field, reach, atEntry, kept, at);
  }
}

/** {@link carryField} through the value a group, repeater or reference holds. */
function carryHeld(
  level: Record<string, unknown>,
  stored: Record<string, unknown>,
  name: string,
  field: NamedField,
  reach: FieldGroupReach,
  atEntry: boolean,
  kept: Set<string>,
  at: string
): void {
  const previous = parsedValue(stored[name]);
  const held = field.fields;
  const path = `${at}${name}`;
  if (held && (field.type === "group" || field.type === "repeater")) {
    rewriteValue(level, name, value => {
      carryContainer(value, previous, field, held, reach, kept, path);
      return value;
    });
    return;
  }
  const references = extractFieldGroupReferences(field);
  if (references.single === undefined && references.many === undefined) {
    return;
  }
  // One placed directly on the entry is stored, and kept, in its own table.
  if (atEntry && reach.direct !== true) return;
  rewriteValue(level, name, value => {
    carryInstances(value, previous, references, reach, kept, path);
    return value;
  });
}

/** Put back one password the update left out or sent blank. */
function carryPassword(
  level: Record<string, unknown>,
  name: string,
  previous: unknown,
  kept: Set<string>
): void {
  // Left out as the hashing pass reads it: anything but `null`, which
  // clears, or a password to store. A blank, a missing key or a non-string
  // would be dropped there, and with it the stored hash.
  const value = Object.hasOwn(level, name) ? level[name] : undefined;
  const leftOut =
    value !== null && !(typeof value === "string" && value.trim() !== "");
  if (!leftOut || typeof previous !== "string" || previous === "") return;
  level[name] = previous;
  kept.add(previous);
}

/** {@link carryLevel} through a group's value, or a repeater's paired rows. */
function carryContainer(
  value: unknown,
  previous: unknown,
  container: NamedField,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  kept: Set<string>,
  path: string
): void {
  if (container.type === "group") {
    if (isPlainRecord(value) && isPlainRecord(previous)) {
      carryLevel(value, previous, fields, reach, false, kept, `${path}.`);
    }
    return;
  }
  const rows = Array.isArray(value) ? value : [];
  forEachPairedRow(value, previous, "sent", (row, storedRow) => {
    const index = rows.indexOf(row);
    const carried = kept.size;
    carryLevel(row, storedRow, fields, reach, false, kept, `${path}.${index}.`);
    refuseAmbiguousCarry(row, storedRow, kept.size > carried, {
      fields,
      instanceFields: instanceFieldsFor(reach),
      path,
      index,
    });
  });
}

/**
 * Refuse a row sent without its id that kept a stored password but no longer
 * holds what that stored row does. Such a row is matched to the stored row at
 * its place only by position, and a reorder or an insertion by a writer that
 * sends no ids would hand that row's password to another. A row the system
 * has given an id can be sent with it, so the write is refused with how to
 * fix it, rather than the password moved or silently dropped. Rows stored
 * before rows had ids carry none to send, and pair by position as before.
 */
function refuseAmbiguousCarry(
  row: Record<string, unknown>,
  storedRow: Record<string, unknown>,
  carriedAPassword: boolean,
  where: {
    fields: readonly NamedField[];
    instanceFields: InstanceFieldsOf;
    path: string;
    index: number;
  }
): void {
  if (!carriedAPassword || hasRowId(row) || !hasRowId(storedRow)) return;
  // Compared with the carried passwords in place, so only the row's other
  // values can tell it apart from the stored row.
  if (sameApartFromIds(row, storedRow, where.fields, where.instanceFields)) {
    return;
  }
  throw NextlyError.validation({
    errors: [
      {
        path: `${where.path}.${where.index}`,
        code: "ROW_ID_REQUIRED",
        message: `Row ${where.index + 1} of '${where.path}' changed without its id, so its saved password can't be kept safely. Send each row's id (from the last read), or send the password again.`,
      },
    ],
  });
}

/** {@link carryLevel} through the instances a field-group field holds. */
function carryInstances(
  value: unknown,
  previous: unknown,
  references: { single?: string; many?: string[] },
  reach: FieldGroupReach,
  kept: Set<string>,
  path: string
): void {
  const list = Array.isArray(value) ? value : undefined;
  const carryInstance = (
    instance: Record<string, unknown>,
    storedInstance: Record<string, unknown>
  ) => {
    // An untyped zone row's schema is a guess, so nothing is carried into it.
    const lookup = { reach, untypedZoneRows: "unknown" as const };
    const fields = instanceFields(instance, references, lookup);
    if (fields === undefined) return;
    if (instanceFields(storedInstance, references, lookup) !== fields) return;
    const at =
      list === undefined ? `${path}.` : `${path}.${list.indexOf(instance)}.`;
    carryLevel(instance, storedInstance, fields, reach, false, kept, at);
  };
  if (list !== undefined) {
    forEachPairedRow(list, previous, "both", carryInstance);
  } else if (
    isPlainRecord(value) &&
    isPlainRecord(previous) &&
    sameInstance(value, previous)
  ) {
    carryInstance(value, previous);
  }
}

/**
 * The stored row whose password each sent row may keep: the row it names by id (`pairRowsById`),
 * or, for a row sent without an id, the stored row at its place that no sent row names. That one
 * is a candidate only, never a pairing: the walk keeps its password where the row comes back
 * unchanged, which makes it that row, and refuses the save where it changed
 * (`refuseAmbiguousCarry`), so no password moves to another row.
 */
function passwordCandidates(
  value: readonly unknown[],
  previous: readonly unknown[]
): (index: number) => number | undefined {
  const pairs = pairRowsById(previous, value);
  const named = storedIndexOf(pairs);
  const unnamed = new Set(pairs.deleted);
  return index => {
    const at = named(index);
    if (at !== undefined || rowId(value[index]) !== undefined) return at;
    return unnamed.has(index) ? index : undefined;
  };
}

/**
 * Each row of `value` with the stored row `passwordCandidates` gives it.
 * `identifiedBy` says whose ids make the list one paired by id: "both"
 * sides', or, for a repeater's rows, the "sent" rows' alone.
 */
function forEachPairedRow(
  value: unknown,
  previous: unknown,
  identifiedBy: "both" | "sent",
  visit: (row: Record<string, unknown>, stored: Record<string, unknown>) => void
): void {
  if (!Array.isArray(value) || !Array.isArray(previous)) return;
  const pairOf = passwordCandidates(value, previous);
  // Whether the list is paired by id. A repeater's is asked of the sent
  // rows alone: every write stores its rows with ids (`assignRepeaterRowIds`),
  // so asking the stored side too would leave a writer that never sends ids
  // unable to keep any password it leaves out.
  const identified = (
    identifiedBy === "sent" ? value : [...value, ...previous]
  ).some(hasRowId);
  value.forEach((row, index) => {
    const sentId = hasRowId(row);
    // A field-group instance without an id, among ones with, is new. A
    // repeater row without one takes the stored row at its place that no
    // sent row names (`passwordCandidates`), so an unchanged row keeps its password
    // and a changed one is refused (`refuseAmbiguousCarry`), never dropped.
    if (identified && !sentId && identifiedBy === "both") return;
    const at = pairOf(index);
    const storedRow = at === undefined ? undefined : previous[at];
    // Paired by id only, on both sides: an id the stored rows never carried
    // pairs by position, which names no record.
    if (identified && sentId && !hasRowId(storedRow)) return;
    if (isPlainRecord(row) && isPlainRecord(storedRow)) visit(row, storedRow);
  });
}

/**
 * Read a stored value's passwords for {@link storedPlainPasswords} and
 * {@link hashStoredPlainPasswords}: each one `isHashed` doesn't recognise, in
 * the order the walk meets them. A blank value is not a password, as a write
 * reads one. An instance of a field group `reach` has no fields for, or an
 * untyped zone row, is left as it is, since its passwords cannot be told
 * from its other values.
 */
function visitStoredPlainPasswords(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  isHashed: (value: string) => boolean,
  visit: (level: Record<string, unknown>, name: string, value: string) => void
): void {
  walkPasswordLevels(data, fields, {
    reach,
    onUnknown: () => false,
    untypedZoneRows: "unknown",
    level: (level, levelFields) => {
      for (const name of passwordNames(levelFields)) {
        const value = level[name];
        if (typeof value !== "string" || value.trim() === "") continue;
        if (!isHashed(value)) visit(level, name, value);
      }
    },
  });
}

/**
 * Whether a single instance is the stored one: the same id, or none on
 * either side. One with another id replaces it and takes none of its values.
 * Exported so the row-id walk pairs a single instance the way this one does.
 */
export function sameInstance(
  instance: Record<string, unknown>,
  stored: Record<string, unknown>
): boolean {
  if (!hasRowId(instance) && !hasRowId(stored)) return true;
  return hasRowId(instance) && instance.id === stored.id;
}

/** Whether a row carries an id of its own. */
function hasRowId(row: unknown): boolean {
  return rowId(row) !== undefined;
}

// Kept beside the JSON-column encoding, which imports nothing, so a pure reader of stored values
// takes it without this module's dependencies; re-exported for this module's importers.
export { parsedValue };

/** A non-null, non-array object: one level of a value, or one row. */
export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The passwords `data` holds as given, at every depth: one entry for each
 * value `isHashed` does not recognise as a hash. What
 * {@link hashStoredPlainPasswords} would hash, without changing anything.
 */
export function storedPlainPasswords(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  isHashed: (value: string) => boolean
): string[] {
  const found: string[] = [];
  visitStoredPlainPasswords(
    detachForReading(data),
    fields,
    reach,
    isHashed,
    (_level, _name, value) => found.push(value)
  );
  return found;
}

/**
 * Hash in place each password {@link storedPlainPasswords} finds in `data`, so
 * it still verifies, and return how many. Each occurrence gets a hash, and a
 * salt, of its own. A container held as JSON text is written back as text.
 */
export async function hashStoredPlainPasswords(
  data: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  isHashed: (value: string) => boolean
): Promise<number> {
  // Hashing is asynchronous and the walk is not, so the values are read
  // first and hashed, then put in place by a second walk, as
  // `hashPasswordFieldValues` does.
  const plain = storedPlainPasswords(data, fields, reach, isHashed);
  if (plain.length === 0) return 0;
  const hashes: string[] = [];
  for (const value of plain) hashes.push(await hashPassword(value));
  let next = 0;
  visitStoredPlainPasswords(data, fields, reach, isHashed, (level, name) => {
    level[name] = hashes[next++];
  });
  return plain.length;
}

/** A copy to walk, so reading what a value holds never rewrites it. */
function detachForReading(
  data: Record<string, unknown>
): Record<string, unknown> {
  return structuredClone(data);
}

/**
 * Whether `fields` declare a password at any depth, through the field groups
 * `reach` follows: lets a read skip the strip for the common case with none.
 */
export function reachesPasswordField(
  fields: readonly NamedField[],
  reach: FieldGroupReach
): boolean {
  return reachesFieldWhere(fields, reach, field => field.type === "password");
}

/**
 * Whether `fields` declare a field `test` accepts at any depth, through the
 * field groups `reach` follows, as {@link reachesPasswordField} asks it for a
 * password: one question, so a walk asking it for another field type follows
 * field groups exactly as the password walk does.
 */
export function reachesFieldWhere(
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  test: (field: NamedField) => boolean
): boolean {
  return reachesFrom(fields, reach, test, new Set(), true);
}

/**
 * {@link reachesFieldWhere} at one level, following field groups where the
 * walk does: one placed directly on the entry is left to its own read, as the
 * walk leaves it, and one held inline that `reach` has no fields for counts,
 * since the strip withholds it and so has to run.
 */
function reachesFrom(
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  test: (field: NamedField) => boolean,
  seen: ReadonlySet<string>,
  atEntry: boolean
): boolean {
  return fields.some(field => {
    if (test(field)) return true;
    // A layout container keeps its fields on this level; a group or
    // repeater holds a level of its own.
    if (
      field.fields &&
      reachesFrom(field.fields, reach, test, seen, atEntry && !field.name)
    ) {
      return true;
    }
    const { single, many } = extractFieldGroupReferences(field);
    if (atEntry && reach.direct !== true) return false;
    const slugs = [...(single === undefined ? [] : [single]), ...(many ?? [])];
    return slugs.some(slug => {
      if (seen.has(slug)) return false;
      const inner = reach.fieldsOf(slug);
      return (
        inner === undefined ||
        reachesFrom(inner, reach, test, new Set([...seen, slug]), false)
      );
    });
  });
}

/**
 * Whether any field in the set (at any depth) is a password field — lets
 * read paths skip the per-entry strip loop entirely for the common
 * no-password case without missing a nested password.
 */
export function hasPasswordField(fields: NamedField[]): boolean {
  return fields.some(
    field =>
      field.type === "password" ||
      (Boolean(field.fields) && hasPasswordField(field.fields!))
  );
}

/** The fields of `fields` that the first name of a query key addresses. */
export function fieldsQueriedBy<F extends NamedField>(
  fields: readonly F[],
  key: string
): F[] {
  // Compared as columns, which is how a name in any spelling finds its value.
  const column = toSnakeCase(key.split(".")[0] ?? key);
  return (addressableFields(fields) as unknown as F[]).filter(
    ({ name }) => Boolean(name) && toSnakeCase(name!) === column
  );
}

/**
 * Whether a query key ends on a password or passes over a field holding one, at
 * any depth and through the field groups `fieldsOf` knows, in any spelling the
 * key may arrive in. A field group it doesn't know counts as holding one.
 *
 * Wider than {@link isPasswordFieldName} on purpose: a filter on a group or
 * repeater is judged by everything it holds. A key into a field group with rows
 * of its own (`seo.title`) is judged by that field group's fields, so one naming
 * a field beside its password stays usable, and so does one asking which kind it
 * is. Matched against the fields a query can address, so a password inside an
 * unnamed container, which is a column of the table, is found by its own name.
 */
export function queriesPassword(
  fields: readonly NamedField[],
  key: string,
  fieldsOf: FieldGroupReach["fieldsOf"]
): boolean {
  const inside = key.split(".").slice(1).join(".");
  return fieldsQueriedBy(fields, key).some(field => {
    const { single, many } = extractFieldGroupReferences(field);
    const slugs = single !== undefined ? [single] : (many ?? []);
    if (inside === "" || field.fields || slugs.length === 0) {
      return reachesPasswordField([field], { fieldsOf, direct: true });
    }
    if (isFieldGroupTypeKey(inside)) return false;
    return slugs.some(slug => {
      const own = fieldsOf(slug);
      return own === undefined || queriesPassword(own, inside, fieldsOf);
    });
  });
}

/**
 * Whether a name addresses a password field, in any spelling it may arrive in.
 *
 * A caller naming one is asking for a value this module exists to make sure
 * never leaves the server, so the answer has to hold wherever such a name can
 * reach a column. `stripPasswordFieldValues` protects a ROW; an aggregate
 * returns no rows, so a grouped read that selected the column directly would
 * publish the stored hashes as bucket labels with nothing on that path to
 * clear them.
 *
 * Every spelling is compared because the resolvers that turn a name into a
 * column try more than one, so matching only the incoming string would leave
 * an alias around this check.
 */
export function isPasswordFieldName(
  fields: NamedField[],
  name: string
): boolean {
  // TOP LEVEL only, unlike `hasPasswordField` beside it. A nested name is
  // scoped to its container -- a password called `code` inside a group says
  // nothing about a readable top-level column also called `code` -- and the
  // caller asks this about a name it resolved against the PARENT table, where
  // only top-level fields have columns. Descending would refuse a valid read
  // because an unrelated child shares its name.
  const wanted = new Set([name, toCamelCase(name), toSnakeCase(name)]);
  return fields.some(
    field =>
      field.type === "password" &&
      Boolean(field.name) &&
      wanted.has(field.name!)
  );
}

/**
 * The system columns that never leave the server, in every spelling.
 *
 * A projection of `strippedFromResponses` rather than a list of its own, so a column added with
 * that policy is removed here without an edit.
 */
const RESPONSE_STRIPPED_KEYS: readonly string[] = systemColumnNames(
  column => column.strippedFromResponses
);

/**
 * Remove every column that must not leave the server from a response row, in
 * place: the system owner column, and any column a schema hook contributed to
 * this table.
 *
 * The owner column holds the creator's stable user id. Owner-only access
 * filters on it in SQL, so its value never needs to leave the server; returning
 * it would leak a stable user id to any caller who can read a collection whose
 * rows were created by other users. Callers strip it on the read/mutation
 * response boundary, the same place password values are cleared.
 *
 * Contributed columns are stripped at the same boundary because they arrive
 * the same way: a column `extendTable` added to an entity is a real column on
 * a real table, so `db.select()` returns it in every row. It is on the table
 * deliberately — absent, the next push would propose dropping it — and it is
 * no field of the entity, so it belongs in no response, no version snapshot
 * and no webhook payload.
 *
 * Takes the TABLE, which is why this is not a list of its own: a contributed
 * name is not namespaced, and a global set would strip a legitimate field
 * from a different entity that happened to share the name.
 */
export function stripServerOnlyColumns(
  entry: Record<string, unknown>,
  /** The SQL table this row was read from. */
  tableName: string
): void {
  for (const key of RESPONSE_STRIPPED_KEYS) {
    if (key in entry) delete entry[key];
  }
  const isHidden = hiddenColumnMatcher(tableName);
  for (const key of Object.keys(entry)) {
    if (isHidden(key)) delete entry[key];
  }
}

/**
 * Whether a key names a column a schema hook contributed to `tableName` as
 * hidden, in either spelling.
 *
 * The one answer both directions of the entry API use: responses remove what
 * it matches, and writes drop what it matches before the row is built, so a
 * column cannot be hidden from reads yet writable, or the reverse.
 *
 * Either spelling because a row reaches the response boundary snake_cased from
 * some paths and camelCased from others, and a write payload is snake_cased
 * before the drop on some paths and after it on others. The hidden list holds
 * SQL names, so a key matches when its snake_case form is one.
 */
export function hiddenColumnMatcher(
  /** The SQL table the row is read from or written to. */
  tableName: string
): (key: string) => boolean {
  const hidden = new Set(hiddenColumnNames(tableName));
  if (hidden.size === 0) return () => false;
  return key => hidden.has(key) || hidden.has(toSnakeCase(key));
}

/**
 * How the row comparison opens an inline field-group instance in one write:
 * by the field groups `reach` follows, as the walks here read instances. An
 * untyped zone row's schema is a guess, so it is not opened.
 */
export function instanceFieldsFor(reach: FieldGroupReach): InstanceFieldsOf {
  const lookup = { reach, untypedZoneRows: "unknown" as const };
  return (field, instance) => {
    const references = extractFieldGroupReferences(field);
    if (references.single === undefined && references.many === undefined) {
      return undefined;
    }
    return instanceFields(instance, references, lookup);
  };
}
