/**
 * System columns a client must never write.
 *
 * These are not declared fields, so field validation passes them straight through to the row.
 * Stripping them on every write is what keeps the service authoritative: the generated id, the
 * owner stamp, the timestamps and the first-publication marker are decided here, not by whatever
 * a caller put in the body.
 *
 * The set is a projection of the system-column declarations rather than a list of its own. The
 * collection writer had a list and the single writer did not, so a marker a caller supplied
 * survived into a single's row on the same request a collection rejected.
 *
 * It is NOT "every system column". `title`, `slug` and `status` are system-injected and fully
 * writable: they are content and lifecycle, not provenance. Only the columns the service alone
 * decides are closed, which is exactly what `writableByClient` records.
 *
 * A column a schema hook contributed to the entity's table is closed for the same reason: it is a
 * real column that is no field, so nothing before the write removes it, and its contributor writes
 * it through `ctx.db.contributed`, which reaches that column and no other. It is dropped rather
 * than refused because that is what happens to every other real column that is not a field here,
 * and a caller round-tripping a document cannot have read it in the first place.
 *
 * @module lib/immutable-system-fields
 */

import { isVirtualField } from "../collections/fields/virtual";
import { WITHOUT_REVIEW_KEY } from "../domains/collections/services/save-door-gate";
import { COMPANION_STRUCTURAL_COLUMNS } from "../domains/i18n/companion-columns";
import { TRANSLATION_OVERVIEW_KEY } from "../domains/i18n/companion-join";
import { fieldProducesColumn } from "../domains/schema/services/field-column-descriptor";
import { NextlyError } from "../errors";
import { addressableFields } from "../shared/addressable-fields";
import { hiddenColumnMatcher } from "../shared/lib/password-fields";

import { toSnakeCase } from "./case-conversion";
import {
  DOCUMENT_OVERWRITE_KEY,
  DOCUMENT_RESTORED_FROM_KEY,
  DOCUMENT_VERSION_KEY,
  immutableSystemColumnNames,
  immutableSystemColumnNamesAnyEntity,
  systemColumnNames,
  type SystemColumnEntity,
} from "./system-columns";

/** Which entity is being written. The owner column exists on only one of them. */
export type WritableEntityKind = SystemColumnEntity;

/**
 * Built once per entity, because the answer cannot change at runtime and every write asks it.
 *
 * A single is one global row with no per-user owner, so no `created_by` column is
 * injected onto its table — which leaves `created_by` an ordinary, legal field name for a single
 * to declare. Stripping it there would silently discard the author's own column on every update,
 * so the reservation follows the column, which is what `appliesTo` on the declaration expresses.
 */
const IMMUTABLE_BY_ENTITY: Readonly<
  Record<WritableEntityKind, ReadonlySet<string>>
> = {
  // The published version is no column, but a client re-saving what it read sends it, and it is
  // the server's to decide like every column here. The overwrite choice beside it says how the
  // version is judged and is never stored either, so a body naming only the status beside them
  // is still a status-only write ({@link isStatusOnlyWrite}).
  collection: new Set([
    ...immutableSystemColumnNames("collection"),
    DOCUMENT_VERSION_KEY,
    DOCUMENT_OVERWRITE_KEY,
  ]),
  single: new Set([
    ...immutableSystemColumnNames("single"),
    DOCUMENT_VERSION_KEY,
    DOCUMENT_OVERWRITE_KEY,
  ]),
};

/**
 * The columns closed to clients on any entity at all.
 *
 * For callers that protect both kinds at once rather than one at a time: a restore refuses to
 * carry the owner column back even for a single, where it is not a system column.
 */
export const IMMUTABLE_SYSTEM_FIELDS_ANY_ENTITY: ReadonlySet<string> = new Set([
  ...immutableSystemColumnNamesAnyEntity(),
  DOCUMENT_VERSION_KEY,
  DOCUMENT_OVERWRITE_KEY,
]);

/** The names a client may not write for the given entity. */
export function immutableSystemFieldsFor(
  entity: WritableEntityKind
): ReadonlySet<string> {
  return IMMUTABLE_BY_ENTITY[entity];
}

/**
 * The gate a status-only write is judged by: `publish` for `"published"`, the
 * one value that puts an entry live, and `unpublish` for any other, which can
 * only take a published entry down.
 */
export function statusGate(status: unknown): "publish" | "unpublish" {
  return status === "published" ? "publish" : "unpublish";
}

/**
 * The gate a write is judged by: where its body changes only the status of an
 * entry with a lifecycle ({@link isStatusOnlyWrite}), the `publish` or
 * `unpublish` its status names ({@link statusGate}), whether or not the status
 * moves; otherwise `update`. `hasLifecycle` is asked only for a status-only
 * body, so an ordinary edit never reads it.
 */
export async function writeGateFor(
  body: Record<string, unknown>,
  entity: WritableEntityKind,
  /** The SQL table the body is written to, whose contributed columns it may name. */
  tableName: string,
  hasLifecycle: () => boolean | Promise<boolean>
): Promise<"update" | "publish" | "unpublish"> {
  // A contributed column is never written, so naming one makes the body no edit: the gate is
  // asked of the body as the write will store it.
  const stored = withoutContributedColumns(body, tableName);
  return isStatusOnlyWrite(stored, entity) && (await hasLifecycle())
    ? statusGate(stored.status)
    : "update";
}

/**
 * Whether `key` names a column a schema hook contributed to `tableName`, in either spelling: a
 * key every write accepts and none stores, matched by the predicate the row strip and the read
 * responses use, so the write, its gate and its response cannot disagree about such a column.
 */
function contributedColumnOf(tableName: string): (key: string) => boolean {
  return hiddenColumnMatcher(tableName);
}

/**
 * `body` without the columns schema hooks contributed to `tableName`: what a write of it stores
 * and what its gate is asked of. The one place a write leaves such a column behind before
 * anything judges or stores the body.
 */
export function withoutContributedColumns(
  body: Record<string, unknown>,
  tableName: string
): Record<string, unknown> {
  const isContributed = contributedColumnOf(tableName);
  if (!Object.keys(body).some(isContributed)) return body;
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => !isContributed(key))
  );
}

/**
 * Whether a write's body changes nothing but the entry's status: it names
 * `status`, and every other key it names is a system column the write never
 * stores from a body ({@link immutableSystemFieldsFor}). Such a write is a
 * publish or an unpublish alone, judged by that permission and rule.
 *
 * Judged by the keys the body names, never their values: a body naming any
 * other field, even at its stored value, edits the entry and needs update. A
 * declared field with no column of its own counts as an edit too, since hooks
 * may still read it.
 */
export function isStatusOnlyWrite(
  body: Record<string, unknown>,
  entity: WritableEntityKind
): boolean {
  // Only a key the body owns: a `status` its prototype supplies is no key it
  // names, and the write reads only its own keys.
  if (!Object.prototype.hasOwnProperty.call(body, "status")) return false;
  // A status left `undefined` names none: the write drops it as it drops any
  // undefined status, so it is judged as the write it is.
  if (body.status === undefined) return false;
  const neverStored = immutableSystemFieldsFor(entity);
  return Object.keys(body).every(
    key => key === "status" || neverStored.has(key)
  );
}

/**
 * The keys of a write's body that name values it writes: every key but `status`, the system
 * columns a write never stores from a body ({@link immutableSystemFieldsFor}) and the publish
 * without review a save names beside its values. What the publish gate is told a save writes
 * beside its status, so a save that publishes new values is judged as putting them live.
 *
 * Judged by the keys the body names, never their values, as {@link isStatusOnlyWrite} judges an
 * edit: a key sent at its stored value still names a value the write stores.
 */
export function valueKeysOf(
  body: Record<string, unknown>,
  entity: WritableEntityKind
): string[] {
  const neverStored = immutableSystemFieldsFor(entity);
  return Object.keys(body).filter(
    key =>
      key !== "status" && key !== WITHOUT_REVIEW_KEY && !neverStored.has(key)
  );
}

/**
 * The payload keys that name a declared field with no column on the entity's own row.
 *
 * Asked of `fieldProducesColumn`, the descriptor's answer to which fields become columns, so the
 * write cannot disagree with the table the pipeline generated. A virtual field is the case this
 * exists for: it is declared, validated and hooked like any other, and a document computed on read
 * carries it back on the next write. Component and many-to-many fields are column-less too; every
 * write path moves their values to their own tables before the row is built, so matching them here
 * only ever removes a key that could not have been written.
 *
 * Both spellings, because a payload reaches the strip camelCased on some paths and snake_cased on
 * others — the snake form by the same conversion the write paths use to build column keys. A name that is itself one of the entity's system columns is left alone: a column-less
 * field does not claim the column (the generator still injects it beside the field), so the key
 * addresses that column.
 */
function columnlessFieldKeys(
  fields: Iterable<DeclaredField | null | undefined>,
  entity: WritableEntityKind
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const field of fields) {
    if (!field || typeof field.name !== "string") continue;
    if (fieldProducesColumn(field)) continue;
    keys.add(field.name);
    keys.add(toSnakeCase(field.name));
  }
  for (const column of SYSTEM_COLUMN_KEYS_BY_ENTITY[entity])
    keys.delete(column);
  return keys;
}

/** Every spelling of every system column each entity's table carries. */
const SYSTEM_COLUMN_KEYS_BY_ENTITY: Readonly<
  Record<WritableEntityKind, readonly string[]>
> = {
  collection: systemColumnNames(column =>
    column.appliesTo.includes("collection")
  ),
  single: systemColumnNames(column => column.appliesTo.includes("single")),
};

/** The loose shape of a declared field this module reads; see `fieldProducesColumn`. */
type DeclaredField = {
  name?: unknown;
  type?: unknown;
  options?: unknown;
  virtual?: unknown;
};

/**
 * A copy of `data` holding only what may be written to that entity's row: without its immutable
 * system columns, the columns schema hooks contributed to it, and any declared field that has no
 * column there.
 *
 * Returns a new object rather than mutating, so a caller can keep the original for hooks or
 * event payloads that legitimately describe what was requested.
 *
 * The contributed set is matched by the same predicate `stripServerOnlyColumns` uses on
 * responses, so the read and the write cannot disagree about which columns are hidden. It is
 * asked per TABLE, as that read is: a contributed name is not namespaced, and a field of the same
 * name on another entity is that entity's own.
 *
 * `fields` is required rather than optional because a caller that forgot it would reach the
 * adapter with a virtual field's value, which names a column the table does not have and fails
 * the whole write.
 */
export function stripImmutableSystemFields(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  /** The SQL table the payload is written to. */
  tableName: string,
  /** The entity's declared top-level fields. */
  fields: Iterable<DeclaredField | null | undefined>
): Record<string, unknown> {
  const reserved = immutableSystemFieldsFor(entity);
  const isHidden = hiddenColumnMatcher(tableName);
  const columnless = columnlessFieldKeys(fields, entity);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (reserved.has(key) || isHidden(key) || columnless.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * A copy of `data` holding what a restore writes to that entity's row: every system column it
 * names, as given, and each declared field that has a column there. Without the columns schema
 * hooks contributed to the table, any declared field with no column there, and the keys that say
 * how a person's write is judged (`_rev`, `_overwrite`, `_restoredFrom`), which name no column.
 *
 * Only the restore write uses it. A restore puts an entry back exactly as it was, so the id,
 * dates, author, revision and changer it carries are the values to store, where every other
 * write decides them itself and strips them from its body ({@link stripImmutableSystemFields}).
 */
export function restorableRowOf(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  /** The SQL table the row is written to. */
  tableName: string,
  /** The entity's declared top-level fields. */
  fields: Iterable<DeclaredField | null | undefined>
): Record<string, unknown> {
  const isHidden = hiddenColumnMatcher(tableName);
  const columnless = columnlessFieldKeys(fields, entity);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (WRITE_JUDGEMENT_KEYS.has(key) || isHidden(key) || columnless.has(key)) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** The keys that say how a person's write is judged: none is a column. */
const WRITE_JUDGEMENT_KEYS: ReadonlySet<string> = new Set([
  DOCUMENT_VERSION_KEY,
  DOCUMENT_OVERWRITE_KEY,
  DOCUMENT_RESTORED_FROM_KEY,
]);

/**
 * The keys of `data` an update of that entity stores nowhere: those
 * {@link stripImmutableSystemFields} takes out of its row, except a declared
 * field the update keeps in a table of its own (a field group's, or a
 * many-to-many's junction), which the write paths take out of the payload and
 * write there before the row strip runs. What is left is an immutable system
 * column, a column schema hooks contributed, or a field stored nowhere (a
 * virtual one).
 *
 * Asked of the strip itself and of {@link fieldProducesColumn}'s own causes,
 * so neither can drift from this answer: a field it gives no column, and that
 * is not virtual, keeps its values in its own table.
 */
export function keysNoUpdateStores(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  /** The SQL table the payload is written to. */
  tableName: string,
  /** The entity's declared top-level fields. */
  fields: Iterable<DeclaredField | null | undefined>
): string[] {
  const declared = [...fields];
  const kept = stripImmutableSystemFields(data, entity, tableName, declared);
  const ownTable = keptInOwnTable(declared);
  return Object.keys(data).filter(
    key => !Object.hasOwn(kept, key) && !ownTable.has(key)
  );
}

/**
 * The name of each declared field whose values live in a table of its own,
 * spelt exactly as declared: the write paths take such a value out of the
 * payload by `field.name` alone, so any other spelling of it reaches the row
 * strip and is stored nowhere.
 */
function keptInOwnTable(
  fields: readonly (DeclaredField | null | undefined)[]
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const field of fields) {
    if (!field || typeof field.name !== "string") continue;
    if (fieldProducesColumn(field) || isVirtualField(field)) continue;
    keys.add(field.name);
  }
  return keys;
}

/**
 * The keys a read adds to a document of its own (the translation overview, whether the document
 * shown is a pending change, whether the shared part holds one, and whether those shared changes
 * wait in the language's own change kept whole). A client sending back what it read sends them
 * too; a write accepts them and stores none.
 */
const READ_RESPONSE_KEYS: ReadonlySet<string> = new Set([
  TRANSLATION_OVERVIEW_KEY,
  "_isWorkingDraft",
  "_sharedChangesPending",
  "_sharedChangesKeptWhole",
]);

/**
 * The keys a save names beside its values to say how it is made, read off the body before it is
 * written and never stored: a publish made without review, which the publish gate is told.
 */
const WRITE_OPTION_KEYS: ReadonlySet<string> = new Set([WITHOUT_REVIEW_KEY]);

/** The keys a write accepts and takes off its body before anything reads it as values. */
const NOT_STORED_KEYS: ReadonlySet<string> = new Set([
  ...READ_RESPONSE_KEYS,
  ...WRITE_OPTION_KEYS,
]);

/** Whether a field is declared under exactly `name`. */
function declaresField(fields: unknown, name: string): boolean {
  return addressableFields(fields).some(field => field.name === name);
}

/**
 * The keys of a write's body that name nothing a write of that entity may carry: no declared
 * field under its declared name, no system column of the entity, none of the keys that say how
 * to write (`_rev`, `_overwrite`, `_restoredFrom`) and none a read adds.
 *
 * Such a key has nowhere to go but a column of the same name: on the entity's own row, where a
 * name that is no column fails the statement, or on a language's row, where it would be stored.
 * A field's column name is no second name for it: field rules, validation and hooks look a field
 * up by its declared name, so a value under its column's name would pass them by.
 */
function undeclaredWriteKeys(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  /** The entity's declared fields, as configured. */
  fields: unknown
): string[] {
  const allowed = new Set<string>([
    ...systemColumnNames(column => column.appliesTo.includes(entity)),
    DOCUMENT_VERSION_KEY,
    DOCUMENT_OVERWRITE_KEY,
    DOCUMENT_RESTORED_FROM_KEY,
    ...NOT_STORED_KEYS,
  ]);
  let statusIsAField = false;
  for (const field of addressableFields(fields)) {
    if (typeof field.name !== "string") continue;
    allowed.add(field.name);
    statusIsAField ||=
      toSnakeCase(field.name) === "status" && fieldProducesColumn(field);
  }
  // A field declared `Status` is stored in the column `status`, which is then that field's and no
  // lifecycle's (with one, the configuration refuses the field). A body names that field as it is
  // declared, as it names any other, unless a field is declared as `status` too.
  if (statusIsAField && !declaresField(fields, "status")) {
    allowed.delete("status");
  }
  return Object.keys(data).filter(key => !allowed.has(key));
}

/**
 * A write's body as the write handles it: refused, with one validation issue per key, where it
 * names a key it may not carry ({@link undeclaredWriteKeys}); otherwise without the keys a read
 * adds, which say nothing about what to write. Called once the write's access has been judged and
 * before any hook runs, so nothing of a refused key is ever written.
 */
export function writableBodyOf(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown,
  /** The SQL table the body is written to, whose schema-hook columns it may name. */
  tableName: string,
  answerFor?: RefusedKeysAnswer
): Record<string, unknown> {
  // A column a schema hook contributed to the table is a known key, not an unknown one: a body
  // that carries it is accepted and the column left unwritten, as the row strip leaves it
  // (`stripImmutableSystemFields`, by the same predicate). Any other key is still refused.
  const isContributed = contributedColumnOf(tableName);
  const keys = undeclaredWriteKeys(data, entity, fields).filter(
    key => !isContributed(key)
  );
  if (keys.length > 0) throw refusedKeys(keys, entity, answerFor);
  return withoutKeys(
    data,
    key => NOT_STORED_KEYS.has(key) || isContributed(key)
  );
}

/**
 * `data` without the keys `leaves` names; itself where it holds none. A copy keeps what is under a
 * symbol: a plugin marks a row it writes that way, for its own hook to read.
 */
function withoutKeys(
  data: Record<string, unknown>,
  leaves: (key: string) => boolean
): Record<string, unknown> {
  const left = Object.keys(data).filter(leaves);
  if (left.length === 0) return data;
  const out = { ...data };
  for (const key of left) delete out[key];
  return out;
}

/**
 * What a copy of a document read from `entity` hands its create: the document without the keys a
 * read hook added, which no field declares and nobody sent, and without what `overrides` give in
 * its place, by whichever spelling they name it.
 */
export function copyableBodyOf(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const added = new Set(undeclaredWriteKeys(data, entity, fields));
  const names = namesByColumn(fields);
  const given = new Set(
    Object.keys(overrides).map(key => columnOf(key, names))
  );
  return withoutKeys(
    data,
    key => added.has(key) || given.has(columnOf(key, names))
  );
}

/** What a save naming `key`, which is no field of the entity, is refused with. */
function unknownFieldIssue(key: string, entity: WritableEntityKind) {
  const kind = entity === "single" ? "Single" : "collection";
  return {
    path: key,
    code: "UNKNOWN_FIELD",
    message: `"${key}" is not a field of this ${kind}, so a save cannot set it.`,
  };
}

/**
 * What a write refused for `keys` is answered with instead of UNKNOWN_FIELD, or undefined where
 * that answer stands ({@link unmigratedFieldAmong}).
 */
export type RefusedKeysAnswer = (keys: readonly string[]) => Error | undefined;

/** What a write naming `keys`, none of them a field of the entity, is refused with. */
function refusedKeys(
  keys: readonly string[],
  entity: WritableEntityKind,
  answerFor: RefusedKeysAnswer | undefined
): Error {
  return (
    answerFor?.(keys) ??
    NextlyError.validation({
      errors: keys.map(key => unknownFieldIssue(key, entity)),
    })
  );
}

/**
 * The first field one of `keys` names, by its name or by its column ({@link columnOf}), of those
 * the running configuration declares (`declared`) and the entity's registry row does not hold
 * (`inRow`): a field of the build that runs, which the database has not been migrated for.
 *
 * `keys` are ones a write was refused for. A field declared by a system column's name is none of
 * these, and neither is another spelling of a column that a field of the row is stored in.
 */
export function unmigratedFieldAmong(
  keys: readonly string[],
  entity: WritableEntityKind,
  declared: unknown,
  inRow: unknown
): string | undefined {
  const rowNames = new Set(addressableFields(inRow).map(({ name }) => name));
  const rowColumns = namesByColumn(inRow);
  const system = {
    has: (column: string) =>
      SYSTEM_COLUMN_KEYS_BY_ENTITY[entity].includes(column),
  };
  const lacking = namesByColumn(
    addressableFields(declared).filter(
      ({ name }) =>
        typeof name === "string" &&
        !rowNames.has(name) &&
        !system.has(columnOf(name, system))
    )
  );
  for (const key of keys) {
    const column = columnOf(key, lacking);
    const names = lacking.get(column);
    if (names?.includes(key)) return key;
    if (names !== undefined && !rowColumns.has(column)) return names[0];
  }
  return undefined;
}

/** What a save naming one field by two keys, `key` and `name`, is refused with. */
function sameFieldIssue(key: string, name: string) {
  return {
    path: key,
    code: "UNKNOWN_FIELD",
    message: `"${key}" and "${name}" set the same field, so a save can carry only "${name}".`,
  };
}

/**
 * The column a create stores `key` in, of those `known`. A create names it by {@link toSnakeCase};
 * one in a caller's transaction hands the key on as it is, and a database compares a column's name
 * without regard to case, so `STATUS` reaches `status` there. Every question of which column a key
 * reaches is this one's: what a body names, two keys for one column, what the hooks left, and what
 * the row's status is judged by.
 */
function columnOf(
  key: string,
  known: { has: (column: string) => boolean }
): string {
  const column = toSnakeCase(key);
  if (known.has(column)) return column;
  const asNamed = key.toLowerCase();
  return known.has(asNamed) ? asNamed : column;
}

/** The value `row` stores in `column`, by whichever key names it; the last one where two do. */
export function storedIn(row: object, column: string): unknown {
  const known = new Set([column]);
  return Object.entries(row).findLast(
    ([key]) => columnOf(key, known) === column
  )?.[1];
}

/** The names of the declared fields stored in each column ({@link columnOf}): one, as a rule. */
function namesByColumn(fields: unknown): ReadonlyMap<string, string[]> {
  const names = new Map<string, string[]>();
  for (const field of addressableFields(fields)) {
    if (typeof field.name !== "string") continue;
    const column = toSnakeCase(field.name);
    names.set(column, [...(names.get(column) ?? []), field.name]);
  }
  return names;
}

/** `_status` and `__Status` alike: a reserved name's letters alone. */
const lettersOf = (name: string): string =>
  name.replaceAll("_", "").toLowerCase();

/** The reserved names that start with an underscore and are no main-row column of an entity. */
const UNDERSCORED_NAMES: ReadonlySet<string> = new Set(
  [
    ...COMPANION_STRUCTURAL_COLUMNS,
    ...NOT_STORED_KEYS,
    DOCUMENT_VERSION_KEY,
    DOCUMENT_OVERWRITE_KEY,
    DOCUMENT_RESTORED_FROM_KEY,
  ].map(lettersOf)
);

/**
 * Whether `key`, which no declared field and no known key of a write is named by, is another
 * spelling of a name the server keeps for itself: a system column of the entity, a column a schema
 * hook contributed, a column every translation row has, or an option of a write.
 */
function spellsReservedName(
  key: string,
  entity: WritableEntityKind,
  isContributed: (key: string) => boolean
): boolean {
  const reserved = {
    has: (column: string) =>
      SYSTEM_COLUMN_KEYS_BY_ENTITY[entity].includes(column) ||
      isContributed(column),
  };
  return (
    reserved.has(columnOf(key, reserved)) ||
    (key.startsWith("_") && UNDERSCORED_NAMES.has(lettersOf(key)))
  );
}

/**
 * Why a body may not carry `key`, a name no declared field goes by, or undefined where it may:
 * where it reaches one field's column (`reached`) that the body names no other way, and where it
 * reaches none and spells no name the server keeps for itself.
 */
function spellingIssue(
  key: string,
  entity: WritableEntityKind,
  /** The declared names of the fields stored in the column `key` reaches. */
  reached: readonly string[],
  body: {
    isContributed: (key: string) => boolean;
    /** Whether the body gives a field's value under its name, or under a key before this one. */
    isGiven: (name: string) => boolean;
  }
): ReturnType<typeof sameFieldIssue> | undefined {
  const [name, ...others] = reached;
  if (name === undefined) {
    return spellsReservedName(key, entity, body.isContributed)
      ? unknownFieldIssue(key, entity)
      : undefined;
  }
  if (others.length > 0) return unknownFieldIssue(key, entity);
  return body.isGiven(name) ? sameFieldIssue(key, name) : undefined;
}

/**
 * A create's body as it goes to the collection's hooks, every value under the name its field
 * declares. Called once the write's access has been judged and before a field rule, a validator or
 * a hook reads the body, since each of them looks a field up by that name.
 *
 * A key in another spelling of a declared field's name (`coverImage` for `cover_image`,
 * `meta_title` for `metaTitle`), one that would be stored in that field's column, is moved to the
 * declared name and judged as the field. A body that names the field both ways is refused, since
 * only one of the two values can be stored, and so is one naming a system column, a contributed
 * column, a translation row's column or a write's option in another spelling.
 *
 * A key that is no column's stays: a hook may read it and take it out (a captcha's token). What no
 * hook took out is refused before the entry is stored ({@link refuseUnknownFields}).
 */
export function declaredBodyOf(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown,
  /** The SQL table the body is written to, whose schema-hook columns it may name. */
  tableName: string
): Record<string, unknown> {
  const isContributed = contributedColumnOf(tableName);
  const names = namesByColumn(fields);
  const issues: ReturnType<typeof sameFieldIssue>[] = [];
  // Each value to move, by the declared name it goes to.
  const moves = new Map<string, string>();
  for (const key of undeclaredWriteKeys(data, entity, fields)) {
    if (isContributed(key)) continue;
    const reached = names.get(columnOf(key, names)) ?? [];
    const issue = spellingIssue(key, entity, reached, {
      isContributed,
      isGiven: name => Object.hasOwn(data, name) || moves.has(name),
    });
    if (issue) issues.push(issue);
    else if (reached[0] !== undefined) moves.set(reached[0], key);
  }
  if (issues.length > 0) throw NextlyError.validation({ errors: issues });
  return withoutKeys(
    withMoved(data, moves),
    key => NOT_STORED_KEYS.has(key) || isContributed(key)
  );
}

/**
 * `data` with the value of each key of `moves` under the name it goes to; itself where there is
 * none. A copy keeps what is under a symbol, as {@link withoutKeys} does.
 */
function withMoved(
  data: Record<string, unknown>,
  moves: ReadonlyMap<string, string>
): Record<string, unknown> {
  if (moves.size === 0) return data;
  const named = { ...data };
  for (const [name, key] of moves) {
    named[name] = data[key];
    delete named[key];
  }
  return named;
}

/**
 * Refuse a write whose data, once its last hook has run, still holds a key that names no field and
 * no column the server fills: it has nowhere to be stored. The list is of what may be stored, so
 * nothing else reaches a statement, whatever column a table may hold.
 *
 * A create's hooks have had every spelling settled ({@link settleColumnNames}), so any left is
 * refused. An update's are not, and what one wrote under another spelling of a column is the
 * site's own: `"leave"` lets that key be.
 */
export function refuseUnknownFields(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown,
  tableName: string,
  otherSpellings: "refuse" | "leave" = "refuse",
  answerFor?: RefusedKeysAnswer
): void {
  const isContributed = contributedColumnOf(tableName);
  const nameFor = nameOfColumnIn(entity, fields, tableName);
  const left = undeclaredWriteKeys(data, entity, fields).filter(
    key =>
      !isContributed(key) &&
      (otherSpellings === "refuse" || nameFor(key) === undefined)
  );
  if (left.length > 0) throw refusedKeys(left, entity, answerFor);
  for (const key of NOT_STORED_KEYS) delete data[key];
}

/**
 * Put every value a create's hooks left in `data` under the one name that says which column it is
 * stored in, in place: a declared field's name, or a system column's. Every later step reads a
 * value under that name. Called after each phase that runs hooks, before anything judges what they
 * left.
 *
 * A hook is the site's own code: a value it writes under another spelling replaces the field's,
 * where the key stands after the field's own, as it would in the row. A spelling that was in
 * `handed`, what the hooks were given, is no hook's: beside the field's own name it is refused, so
 * what a caller sends never replaces what a hook set. A key for a column only the server writes is
 * taken out, as the row strip takes out that column's own spellings. A key that is no column's at
 * all is left as it is.
 */
export function settleColumnNames(
  data: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown,
  tableName: string,
  /** The keys the data held when it was handed to the hooks. */
  handed: ReadonlySet<string>
): void {
  const nameFor = nameOfColumnIn(entity, fields, tableName);
  const issues: ReturnType<typeof sameFieldIssue>[] = [];
  const order = Object.keys(data);
  /** Whether the value under `key` is the one its column would have been left with. */
  const isLast = (key: string, name: string) =>
    !Object.hasOwn(data, name) || order.indexOf(key) > order.indexOf(name);
  for (const key of undeclaredWriteKeys(data, entity, fields)) {
    const name = nameFor(key);
    if (name === undefined) continue;
    if (name !== null) {
      if (Object.hasOwn(data, name) && handed.has(key)) {
        issues.push(sameFieldIssue(key, name));
      } else if (isLast(key, name)) {
        data[name] = data[key];
      }
    }
    delete data[key];
  }
  if (issues.length > 0) throw NextlyError.validation({ errors: issues });
}

/**
 * What a value under another key is to be named by, from the column it reaches ({@link columnOf}):
 * the one field declared there, else the system column itself; `null` where only the server or a
 * schema hook writes the column, and undefined where the key reaches none.
 */
function nameOfColumnIn(
  entity: WritableEntityKind,
  fields: unknown,
  tableName: string
): (key: string) => string | null | undefined {
  const system = new Set(SYSTEM_COLUMN_KEYS_BY_ENTITY[entity]);
  const serverOnly = immutableSystemFieldsFor(entity);
  const isContributed = contributedColumnOf(tableName);
  const names = namesByColumn(fields);
  const known = {
    has: (column: string) =>
      names.has(column) || system.has(column) || isContributed(column),
  };
  return key => {
    const column = columnOf(key, known);
    const [name, ...others] = names.get(column) ?? [];
    if (name !== undefined && others.length === 0) return name;
    if (serverOnly.has(column) || isContributed(column)) return null;
    return system.has(column) ? column : undefined;
  };
}

/**
 * `values` keyed by the column each is stored in. Two keys that make one column are refused
 * rather than written one over the other: what was judged must be what is stored.
 */
export function rowByColumn(
  values: Record<string, unknown>,
  entity: WritableEntityKind,
  fields: unknown
): Record<string, unknown> {
  // Every column the row may have, not those met so far: `subTitle` is stored beside `subtitle`
  // where a collection declares both.
  const known = new Set([
    ...namesByColumn(fields).keys(),
    ...SYSTEM_COLUMN_KEYS_BY_ENTITY[entity],
  ]);
  const row: Record<string, unknown> = {};
  const from = new Map<string, string>();
  for (const [key, value] of Object.entries(values)) {
    const column = columnOf(key, known);
    const other = from.get(column);
    if (other !== undefined) {
      throw NextlyError.validation({ errors: [sameFieldIssue(key, other)] });
    }
    from.set(column, key);
    row[column] = value;
  }
  return row;
}
