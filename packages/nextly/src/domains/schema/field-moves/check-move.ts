/**
 * Moving a field between containers: where its values are stored before and after, and whether a
 * move keeps them. A move into or out of a group keeps each entry's value, carried from a column
 * to a key in the group's JSON or back; every move a group cannot hold is refused before anything
 * changes, with the reason it gives the person:
 *
 * - a field the database keeps unique into a group or repeater, at any depth, whose JSON value cannot
 *   be kept unique (one moved out of a group into a unique column is moved, its repeats counted
 *   first);
 * - a move into repeating rows (not available yet) or out of them (an entry's many rows cannot
 *   become one value);
 * - a move into or out of a field group, which is changed only in its own editor (named with every
 *   collection, Single and field group using it), or a blocks field, which holds blocks declared in
 *   code;
 * - a move that would change whether the field keeps a value for each language, which a group
 *   kept the same for every language cannot hold;
 * - a move made in the same save as a change of the field's type;
 * - a field with no column of its own (a virtual field, a field group, a many-to-many
 *   relationship), whose values are not on the entry's row to move.
 *
 * A field is named by its path: the names of the named containers above it, outermost first, then
 * its own. A group with no name is not on the path, since its fields are stored beside it.
 *
 * @module domains/schema/field-moves/check-move
 */
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { addressableFields } from "../../../shared/addressable-fields";
import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "../../field-groups/storage/field-group-field-type";
import { fieldGroupUsersClause } from "../../field-groups/storage/field-group-users-clause";
import { isFieldLocalized } from "../../i18n/classify-fields";
import { keepsTranslationsInside } from "../../i18n/shared-structure";
import { builderColumnIsUnique, toSnakeCase } from "../field-rules";
import {
  classifyFieldKind,
  fieldProducesColumn,
  getColumnDescriptor,
  isTextStorageKind,
} from "../services/field-column-descriptor";
import { sameRelationTarget } from "../services/relationship-key-target";

import type { FieldGroupUsers } from "./field-group-users";

/** Where a field's values are: a column of their own, or a key inside a container's JSON column. */
export type StoragePlace =
  | { kind: "column"; column: string }
  | { kind: "json"; column: string; keys: readonly string[] };

/** A field at a path: the field, the named containers above it, and where its values are. */
export interface PlacedField {
  field: FieldDefinition;
  containers: readonly FieldDefinition[];
  place: StoragePlace;
}

/** A move as asked: the field's path before, and its path after. */
export interface FieldMoveRequest {
  from: readonly string[];
  to: readonly string[];
}

/**
 * How a moved field keeps its values across languages, where it stands:
 * - `shared`: once for every language, on the entity's own row (or in the structure there);
 * - `per-language`: each language's own, in the entity's translations table, a field inside a
 *   group in that group's column there beside the structure on the row;
 * - `whole-group`: inside a container carrying its own `localized` flag, which keeps its whole
 *   value for each language, the storage translated groups had before each field's text was split
 *   out of the structure.
 */
export type MoveLanguages = "shared" | "per-language" | "whole-group";

/** A move that keeps every value: the field as it is after, and the two places. */
export interface PlannedMove {
  field: FieldDefinition;
  from: StoragePlace;
  to: StoragePlace;
  /** How the values are kept across languages, where the field stands before the move. */
  languages: MoveLanguages;
  /**
   * The values are kept for each language, so they move in the language table, each row's own:
   * `languages` other than `shared`, the one answer it is derived from.
   */
  perLanguage: boolean;
}

export type MoveRefusalReason =
  | "not-found"
  | "type-changed"
  | "no-column"
  | "unique"
  | "into-repeater"
  | "within-repeater"
  | "out-of-repeater"
  | "field-group"
  | "blocks"
  | "translation-changes"
  | "translated-container";

export type MoveCheck =
  | { ok: true; move: PlannedMove }
  | { ok: false; reason: MoveRefusalReason; message: string };

/** What the entity says of translation, which decides where a translated field's values are. */
export interface MoveEntity {
  localized?: boolean;
  /**
   * Who uses each field group, by slug, which a refused move into or out of one names. Absent, or
   * answering nothing for a slug, the refusal names the field group alone.
   */
  fieldGroupUsers?: (slug: string) => FieldGroupUsers | undefined;
}

function nameOf(field: FieldDefinition): string | undefined {
  const { name } = field as { name?: unknown };
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

function childrenOf(field: FieldDefinition): readonly FieldDefinition[] {
  const { fields } = field as { fields?: unknown };
  return Array.isArray(fields) ? (fields as FieldDefinition[]) : [];
}

/**
 * The field at `path` in `fields`, with the named containers above it and where its values are
 * stored, or null when no field is there. A group with no name is looked through.
 */
export function placeOf(
  fields: readonly FieldDefinition[],
  path: readonly string[]
): PlacedField | null {
  let level = fields;
  const containers: FieldDefinition[] = [];
  for (const [at, segment] of path.entries()) {
    const found = (
      addressableFields(level) as unknown as FieldDefinition[]
    ).find(field => nameOf(field) === segment);
    if (!found) return null;
    if (at === path.length - 1) {
      const [outermost, ...inner] = [...containers, found];
      const column = toSnakeCase(nameOf(outermost) ?? segment);
      const place: StoragePlace =
        containers.length === 0
          ? { kind: "column", column }
          : {
              kind: "json",
              column,
              keys: [...inner].map(each => nameOf(each) ?? ""),
            };
      return { field: found, containers, place };
    }
    containers.push(found);
    level = childrenOf(found);
  }
  return null;
}

/** Whether a move keeps its field's path, as written: into or out of a group with no name. */
export const samePath = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((segment, at) => segment === b[at]);
/**
 * `fields` without the field at `path`, found as a move's place is (`placeOf`): by name at each
 * level, looking through a group with no name, whose fields sit at the level it is on.
 */
function withoutFieldAt(
  fields: readonly FieldDefinition[],
  path: readonly string[]
): FieldDefinition[] {
  const [name, ...rest] = path;
  return fields.flatMap(field => {
    const { name: own, fields: children } = field as {
      name?: unknown;
      fields?: unknown;
    };
    const named = typeof own === "string" && own.length > 0;
    if (!named || own === name) {
      if (named && rest.length === 0) return [];
      return Array.isArray(children)
        ? [
            {
              ...field,
              fields: withoutFieldAt(
                children as FieldDefinition[],
                named ? rest : path
              ),
            },
          ]
        : [field];
    }
    return [field];
  });
}

/**
 * The fields before and after a save as its translations table's own steps judge them: without
 * each field the save moves, at its place on either side. A moved field's text is carried by the
 * save's own statements, the columns it needs added and the ones it leaves dropped there, so a step
 * that plans the translations table from the definitions alone (its drops of removed fields, a
 * group left keeping no text) leaves it out. A step that reads the table as the database holds it
 * after the file has run takes the fields as they are.
 */
export function withoutMovedFields(
  fields: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
  },
  moves: readonly FieldMoveRequest[]
): { before: FieldDefinition[]; after: FieldDefinition[] } {
  const travelling = moves.filter(move => !samePath(move.from, move.to));
  return {
    before: travelling.reduce(
      (list, move) => withoutFieldAt(list, move.from),
      [...fields.before]
    ),
    after: travelling.reduce(
      (list, move) => withoutFieldAt(list, move.to),
      [...fields.after]
    ),
  };
}

/**
 * The first field above `path`'s last name that is a field group's reference or a blocks field,
 * if any: a definition holds neither's fields, so a path through one names nothing it holds.
 */
function holderOnPath(
  fields: readonly FieldDefinition[],
  path: readonly string[]
): FieldDefinition | undefined {
  let level = fields;
  for (const segment of path.slice(0, -1)) {
    const found = (
      addressableFields(level) as unknown as FieldDefinition[]
    ).find(field => nameOf(field) === segment);
    if (!found) return undefined;
    // A blocks field is a plugin's type, so its name is compared as the text it is.
    if (String(found.type) === "blocks" || isFieldGroupFieldType(found.type)) {
      return found;
    }
    level = childrenOf(found);
  }
  return undefined;
}

/**
 * How a field keeps its values across languages where it stands, decided from its whole path. A
 * container on the path carrying its own `localized` flag keeps its whole value one way, the
 * outermost such one deciding for everything inside it: for each language (`whole-group`), or
 * once for every language. Otherwise a group keeps one structure on the row and each language's
 * text beside it (`keepsTranslationsInside`), so the field's own translation decides, as it does
 * for a field on the row.
 */
export function languagesOf(
  placed: PlacedField,
  entity: MoveEntity
): MoveLanguages {
  const localized = entity.localized === true;
  const flagged = placed.containers.find(
    container => (container as { localized?: unknown }).localized !== undefined
  );
  if (flagged !== undefined) {
    return isFieldLocalized(flagged, localized) ? "whole-group" : "shared";
  }
  return isFieldLocalized(placed.field, localized) ? "per-language" : "shared";
}

/** Whether a field's values are kept for each language where it stands (`languagesOf`). */
function keptPerLanguage(placed: PlacedField, entity: MoveEntity): boolean {
  return languagesOf(placed, entity) !== "shared";
}

/** What a message calls a field: its label, or its name where it has none. */
export function label(field: FieldDefinition): string {
  const { label: given } = field as { label?: unknown };
  return typeof given === "string" && given.length > 0
    ? given
    : (nameOf(field) ?? "This field");
}

function refuse(reason: MoveRefusalReason, message: string): MoveCheck {
  return { ok: false, reason, message };
}

/**
 * The refusal of a move into or out of a field group: named by the field groups the field places
 * (its label where it names none), with everyone using each, as `entity` knows them.
 */
function fieldGroupRefusal(
  fieldName: string,
  fieldGroup: FieldDefinition,
  entity: MoveEntity
): MoveCheck {
  const { single, many } = extractFieldGroupReferences(fieldGroup);
  const slugs = [...(single === undefined ? [] : [single]), ...(many ?? [])];
  const name = slugs.length > 0 ? slugs.join(" or ") : label(fieldGroup);
  // Named in the words the Schema Builder's refusal of the same gesture uses.
  const used = slugs.flatMap(slug => {
    const users = entity.fieldGroupUsers?.(slug);
    const clause =
      users === undefined
        ? ""
        : fieldGroupUsersClause(users.uses, users.complete);
    return clause === "" ? [] : [clause];
  });
  return refuse(
    "field-group",
    [
      `${fieldName} cannot be moved into or out of the field group ${name}: a field group is changed only in its own editor.`,
      ...used,
    ].join(" ")
  );
}

/** The refusal of crossing a container a field's values cannot move into or out of, if any. */
function crossingRefusal(
  field: FieldDefinition,
  left: readonly FieldDefinition[],
  entered: readonly FieldDefinition[],
  entity: MoveEntity
): MoveCheck | null {
  const kinds = (list: readonly FieldDefinition[], type: string) =>
    list.find(each => each.type === type);
  const fieldGroup = [...left, ...entered].find(each =>
    isFieldGroupFieldType(each.type)
  );
  if (fieldGroup) return fieldGroupRefusal(label(field), fieldGroup, entity);
  const blocks = kinds(left, "blocks") ?? kinds(entered, "blocks");
  if (blocks) {
    return refuse(
      "blocks",
      `${label(field)} cannot be moved into or out of ${label(blocks)}: a blocks field holds blocks declared in code, not fields.`
    );
  }
  const rowsLeft = kinds(left, "repeater");
  if (rowsLeft) {
    return refuse(
      "out-of-repeater",
      `${label(field)} cannot be moved out of the repeating rows ${label(rowsLeft)}: each entry may hold several rows of it, which one field cannot keep. Add a new field instead.`
    );
  }
  const rowsEntered = kinds(entered, "repeater");
  if (rowsEntered) {
    return refuse(
      "into-repeater",
      `Moving ${label(field)} into the repeating rows ${label(rowsEntered)} is not available yet.`
    );
  }
  return null;
}

/**
 * Whether moving the field at `request.from` in `before` to `request.to` in `after` keeps its
 * values, and how: the planned move, or the refusal with its message.
 */
export function checkMove(
  before: readonly FieldDefinition[],
  after: readonly FieldDefinition[],
  request: FieldMoveRequest,
  entity: MoveEntity = {}
): MoveCheck {
  const from = placeOf(before, request.from);
  const to = placeOf(after, request.to);
  if (!from || !to) {
    // A path through a field group's reference or a blocks field, neither of which holds the
    // fields there, is refused for what it goes through.
    const holder =
      holderOnPath(before, request.from) ?? holderOnPath(after, request.to);
    const named = request.to.at(-1) ?? request.from.at(-1) ?? "This field";
    if (holder && isFieldGroupFieldType(holder.type)) {
      return fieldGroupRefusal(named, holder, entity);
    }
    if (holder) {
      return refuse(
        "blocks",
        `${named} cannot be moved into or out of ${label(holder)}: a blocks field holds blocks declared in code, not fields.`
      );
    }
    return refuse(
      "not-found",
      `The move names a field that is not at ${(from ? request.to : request.from).join(".")}.`
    );
  }
  const refusal =
    storageRefusal(from, to) ??
    uniqueRefusal(from, to) ??
    placesRefusal(from, to, entity) ??
    // After what says why a move cannot be made: this one waits, and the order decides only which
    // message a refused move gets, never whether it is refused.
    translatedContainerRefusal(from, to, entity) ??
    unnamedGroupRefusal(before, after, request, { from, to }, entity) ??
    valuesRefusal(from, to, entity);
  if (refusal) return refusal;
  // Into or out of a container keeping its whole value for each language, the move is of that
  // earlier storage, whichever side it is on.
  const sides = [languagesOf(from, entity), languagesOf(to, entity)];
  const languages = sides.includes("whole-group") ? "whole-group" : sides[0];
  return {
    ok: true,
    move: {
      field: to.field,
      from: from.place,
      to: to.place,
      languages,
      perLanguage: languages !== "shared",
    },
  };
}

/**
 * The refusals whose message the two field lists decide alone, with nothing the database or the
 * reader says: what `checkMove` refuses a move for wherever its road is.
 */
const DECIDED_BY_DEFINITIONS: ReadonlySet<MoveRefusalReason> =
  new Set<MoveRefusalReason>([
    "unique",
    "into-repeater",
    "within-repeater",
    "out-of-repeater",
    "blocks",
  ]);

/**
 * What refuses a move that can never be made as it is sent, where a road that would refuse it
 * anyway, for a reason of its own, would say it waits: the message `checkMove` gives for a move
 * its definitions alone refuse (`DECIDED_BY_DEFINITIONS`), and for a field group's, where the
 * users it names are given. None for a move `checkMove` allows, or one it refuses for what the
 * road already tells, which stays the road's to answer.
 */
export function definitionRefusal(
  before: readonly FieldDefinition[],
  after: readonly FieldDefinition[],
  request: FieldMoveRequest,
  entity: MoveEntity = {}
): string | undefined {
  const checked = checkMove(before, after, request, entity);
  if (checked.ok) return undefined;
  const decided =
    DECIDED_BY_DEFINITIONS.has(checked.reason) ||
    (checked.reason === "field-group" && entity.fieldGroupUsers !== undefined);
  return decided ? checked.message : undefined;
}

/**
 * The refusal of a move into or out of a repeater or group that keeps one structure in every
 * language with each language's text beside it (`keepsTranslationsInside`), of a container that
 * keeps such text inside it too: moving it would carry its structure's values and its text in two
 * different ways at once, which a move does not do yet. Asked of the outermost container on either
 * side, which holds the translations. A field of its own is planned by how it keeps its values
 * (`languagesOf`): once for every language in the structure, or each language's in the group's
 * column in the translations table, which the move carries row by row.
 */
function translatedContainerRefusal(
  from: PlacedField,
  to: PlacedField,
  entity: MoveEntity
): MoveCheck | null {
  // A container keeping text of its own apart from its structure: a group or repeater holding
  // translated text, which is moved whole.
  const keepsText = (field: FieldDefinition) =>
    keepsTranslationsInside(field, true);
  if (!keepsText(from.field) && !keepsText(to.field)) return null;
  const localized = entity.localized === true;
  const holder = [from.containers[0], to.containers[0]].find(
    container =>
      container !== undefined && keepsTranslationsInside(container, localized)
  );
  if (!holder) return null;
  return refuse(
    "translated-container",
    `${label(to.field)} cannot be moved into or out of ${label(holder)}: ${label(holder)} keeps the text inside it for each language, and the move would leave those translations behind. This is not available yet.`
  );
}

/**
 * Whether the field at `path` sits inside a group with no name at some level: `placeOf` looks
 * through one, so a name it found that the level does not hold itself is inside one.
 */
function insideUnnamedGroup(
  fields: readonly FieldDefinition[],
  path: readonly string[]
): boolean {
  let level = fields;
  for (const segment of path) {
    const direct = level.find(field => nameOf(field) === segment);
    if (direct === undefined) return true;
    level = childrenOf(direct);
  }
  return false;
}

/**
 * The refusal of moving text the entity keeps for each language into or out of a group with no
 * name: the translations table keeps no column for such a group's fields, so their text is held
 * once, where a field of the same kind on the row keeps each language's own.
 */
function unnamedGroupRefusal(
  before: readonly FieldDefinition[],
  after: readonly FieldDefinition[],
  request: FieldMoveRequest,
  placed: { from: PlacedField; to: PlacedField },
  entity: MoveEntity
): MoveCheck | null {
  const localized = entity.localized === true;
  const inside = [
    { side: placed.from, unnamed: insideUnnamedGroup(before, request.from) },
    { side: placed.to, unnamed: insideUnnamedGroup(after, request.to) },
  ].find(
    ({ side, unnamed }) => unnamed && isFieldLocalized(side.field, localized)
  );
  if (inside === undefined) return null;
  return refuse(
    "translation-changes",
    `${label(inside.side.field)} is in a group with no name, where its text has no place of its own for each language yet. Move it out of that group first.`
  );
}

/** The refusal of a field whose storage changes with the move, or that has no column to move. */
function storageRefusal(from: PlacedField, to: PlacedField): MoveCheck | null {
  if (from.field.type !== to.field.type || !sameStorage(from.field, to.field)) {
    return refuse(
      "type-changed",
      `${label(to.field)} is moved and changes type, or how its values are stored, in the same save. Move it and make that change in separate saves.`
    );
  }
  // A relationship's stored ids name entries of the collection it relates to: moved while that
  // changes, each would name an entry of a collection it was never chosen from. The target is
  // read as reads take it, `relationTo` before `options.target` (`sameRelationTarget`).
  if (!sameRelationTarget(from.field, to.field)) {
    return refuse(
      "type-changed",
      `${label(to.field)} is moved and changes what it relates to in the same save. Move it and change what it relates to in separate saves.`
    );
  }
  if (!fieldProducesColumn(from.field) || !fieldProducesColumn(to.field)) {
    return refuse(
      "no-column",
      `${label(to.field)} keeps its values outside the entry's row, so it is not moved into or out of a group.`
    );
  }
  return null;
}

/**
 * The refusal of a field the database keeps unique moved into a group or a repeater, at any depth,
 * named by the first one it enters: its values would sit in one JSON value, which no index keeps
 * unique. Judged before the containers themselves, so a repeater's "not available yet" never
 * stands in for it. Never for a move another refusal stands against whatever the field is: it
 * would advise a change that helps nothing. Unique before the move or after it: a move that also
 * drops the uniqueness is two changes, and the uniqueness is changed in a save of its own first.
 */
function uniqueRefusal(from: PlacedField, to: PlacedField): MoveCheck | null {
  if (to.place.kind !== "json") return null;
  if (!builderColumnIsUnique(from.field) && !builderColumnIsUnique(to.field)) {
    return null;
  }
  if (refusedWhateverItIs(from, to)) return null;
  const holder =
    to.containers.slice(sharedDepth(from.containers, to.containers))[0] ??
    to.containers[0];
  if (holder.type !== "group" && holder.type !== "repeater") return null;
  const noun = holder.type === "repeater" ? "repeater" : "group";
  return refuse(
    "unique",
    `${label(to.field)} cannot be moved into the ${noun} ${label(holder)}: a ${noun} keeps its values in one JSON value, which cannot be kept unique. It can be moved once it is no longer unique (a one-to-one changed to many-to-one, or its unique setting removed), as a change of its own.`
  );
}

/**
 * Whether a move is refused whatever its field is (`placesRefusal`): from inside a repeater for its
 * rows, and through a field group, a blocks field or a container that stores nothing, on either
 * side. Taking the field's uniqueness away would change none of them.
 */
function refusedWhateverItIs(from: PlacedField, to: PlacedField): boolean {
  return (
    from.containers.some(each => each.type === "repeater") ||
    [...from.containers, ...to.containers].some(
      each =>
        isFieldGroupFieldType(each.type) ||
        // A blocks field is a plugin's type, so its name is compared as the text it is.
        String(each.type) === "blocks" ||
        !fieldProducesColumn(each)
    )
  );
}

/** The refusal of a move between places its values cannot be carried between. */
function placesRefusal(
  from: PlacedField,
  to: PlacedField,
  entity: MoveEntity
): MoveCheck | null {
  const shared = sharedDepth(from.containers, to.containers);
  // A move that stays inside repeating rows would have to move the value in every row of the
  // list its column holds, which these statements do not do yet.
  const rowsAround = from.containers
    .slice(0, shared)
    .find(each => each.type === "repeater");
  if (rowsAround) {
    return refuse(
      "within-repeater",
      `Moving ${label(to.field)} within the repeating rows ${label(rowsAround)} is not available yet.`
    );
  }
  // Only the containers the move leaves or enters are judged here, not those it stays inside.
  const crossing = crossingRefusal(
    to.field,
    from.containers.slice(shared),
    to.containers.slice(shared),
    entity
  );
  if (crossing) return crossing;
  // A container that stores nothing (a virtual group, or one a field group holds), anywhere on
  // either path, has no column or key for its fields' values to be in.
  const emptyHolder = [...from.containers, ...to.containers].find(
    holder => !fieldProducesColumn(holder)
  );
  return emptyHolder
    ? refuse(
        "no-column",
        `${label(to.field)} cannot be moved into or out of ${label(emptyHolder)}: it stores no values of its own.`
      )
    : null;
}

/** The refusal of a move whose destination cannot keep what the field's values are. */
function valuesRefusal(
  from: PlacedField,
  to: PlacedField,
  entity: MoveEntity
): MoveCheck | null {
  // Out of a group into a unique column is moved: its repeats are counted before anything is
  // written, and its file stops over any the database it runs on holds (`repeatedValuesStop`).
  const perLanguage = keptPerLanguage(from, entity);
  if (perLanguage === keptPerLanguage(to, entity)) return null;
  return refuse(
    "translation-changes",
    perLanguage
      ? `${label(to.field)} keeps a value for each language, and the group it would move into keeps one value for every language, so moving it would lose languages. This is not available yet.`
      : `${label(to.field)} keeps one value for every language, and where it would move keeps a value for each language. This is not available yet.`
  );
}

/**
 * Whether a field stores its values the same way before and after: the canonical column kind,
 * with every text width counted as text (inside JSON a string has no width). A field that keeps
 * its type but changes how it is stored (a number becoming a list of numbers) is not one move.
 */
function sameStorage(before: FieldDefinition, after: FieldDefinition): boolean {
  const a = classifyFieldKind(before, "collection");
  const b = classifyFieldKind(after, "collection");
  if (a === "decimal" && b === "decimal") return sameDecimalSize(before, after);
  return a === b || (isTextStorageKind(a) && isTextStorageKind(b));
}

/**
 * Whether two decimal fields keep the same digits, with the defaults the column takes where one
 * states none: a copy into a column with fewer would round each value, as the column's own
 * descriptor sizes it.
 */
function sameDecimalSize(
  before: FieldDefinition,
  after: FieldDefinition
): boolean {
  const size = (field: FieldDefinition) => {
    const column = getColumnDescriptor(field, "postgresql", "collection");
    return `${column?.precision},${column?.scale}`;
  };
  return size(before) === size(after);
}

/**
 * How many containers, outermost first, the two paths share: the same name and the same type. A
 * container that kept its name but changed type (repeating rows become a group) stores its fields
 * differently, so a move out of it is judged as leaving it.
 */
function sharedDepth(
  a: readonly FieldDefinition[],
  b: readonly FieldDefinition[]
): number {
  let at = 0;
  while (
    at < a.length &&
    at < b.length &&
    nameOf(a[at]) === nameOf(b[at]) &&
    a[at].type === b[at].type
  ) {
    at += 1;
  }
  return at;
}
