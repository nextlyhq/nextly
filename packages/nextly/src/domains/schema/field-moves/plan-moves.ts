/**
 * A save's moves of fields between containers, planned whole for its migration file: each one
 * checked against the definitions before and after (`checkMove`), refused before anything is
 * written where its values could not be kept, and otherwise turned into the statements that keep
 * them (`moveDataStatements`), placed where the file keeps every value:
 *
 * - into a group: the copy runs first, before the file drops the column it leaves;
 * - out of a group: the copy and the clearing of the key run last, after the file adds the column;
 * - from one group to another: copied and cleared first, neither column changing.
 *
 * The file's way down undoes each the same way round. Whatever the moves, the stops of every one of
 * them run before any of them writes, each way. A move into a group the same save creates,
 * or out of one it deletes, has no place in the file between the group's column and the field's,
 * and is refused; saved as two changes, each keeps the values.
 *
 * @module domains/schema/field-moves/plan-moves
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { FieldConfig } from "../../../collections/fields/types";
import { NextlyError } from "../../../errors/nextly-error";
import { getPrebuiltHook } from "../../../hooks/prebuilt";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { asRowBackedRelationFields } from "../../field-groups/services/field-group-utils";
import { keepsTranslationsInside } from "../../i18n/shared-structure";
import { builderColumnIsUnique } from "../field-rules";
import {
  classifyFieldKind,
  fieldProducesColumn,
  fieldsStoredOnRow,
  getColumnDescriptor,
  systemColumnsForFields,
  toSnakeCase,
  type ColumnOrigin,
} from "../services/field-column-descriptor";

import {
  checkMove,
  label,
  placeOf,
  samePath,
  withoutMovedFields,
  type FieldMoveRequest,
  type MoveEntity,
  type PlannedMove,
  type StoragePlace,
} from "./check-move";
import { fieldsThatLeft } from "./move-candidates";
import {
  emptiedContainers,
  mediaUsePathStatement,
  sourceTextPathStatements,
  missingValuesStop,
  moveDataStatements,
  repeatedValuesStop,
  type MoveColumn,
} from "./move-statements";
import { placeTranslatedMoves } from "./translated-moves";

/**
 * Statements for one direction of a migration file: each move's stops, which lead the file ahead of
 * every move's writes, whichever entity's, so a run one of them stops has changed nothing; the
 * writes at its start, and the ones at its end.
 */
interface Placed {
  stops: string[];
  first: string[];
  last: string[];
}

/** Nothing for one direction of a migration file. */
const nothingPlaced = (): Placed => ({ stops: [], first: [], last: [] });

/** A save's moves as its migration file carries them. */
export interface EntityMoves {
  up: Placed;
  down: Placed;
  /**
   * The translations table's columns the save's moves of text kept for each language add and drop
   * on the way up (`placeTranslatedMoves`): the file's own, so nothing else adds or drops them again.
   * `sources` are the columns those moves read each language's text from, which must stand.
   */
  translationColumns: { added: string[]; dropped: string[]; sources: string[] };
  /** Each column the save drops because its field moved into a group, and the group it went to. */
  movedColumns: { table: string; column: string; into: string }[];
  /**
   * Each column the save adds because its field moved out of a group, which the file's last
   * statements fill from the group: added without NOT NULL, and made required once they have.
   */
  refilledColumns: {
    table: string;
    column: string;
    /** The field's name, for a refusal to name it. */
    field: string;
    /** Whether the field is required, so every entry needs a value to move. */
    required: boolean;
    /** Whether the column is unique, so no two entries may hold one value to move. */
    unique: boolean;
    /** The column's kind, which says what a value from the group must be to be read into it. */
    kind: MoveColumn["kind"];
    /** The column's SQL type and a decimal's digits, which bound what it keeps (`keptValuesOf`). */
    columnType: string;
    precision?: number;
    scale?: number;
    /** Where the values come from: the group's column and the keys inside it. */
    source: { column: string; keys: readonly string[] };
  }[];
}

/** The refusal of a move, as the save reports it. */
function refused(request: FieldMoveRequest, message: string): NextlyError {
  return NextlyError.validation({
    errors: [
      { path: request.to.join("."), code: "FIELD_MOVE_REFUSED", message },
    ],
    logContext: { from: request.from, to: request.to },
  });
}

/** The columns a field list keeps on its row: a field that makes none (a virtual group) has none. */
function rowColumns(fields: readonly FieldDefinition[]): Set<string> {
  return new Set(
    fieldsStoredOnRow(fields)
      .filter(field => fieldProducesColumn(field))
      .map(field => (field as { name?: unknown }).name)
      .filter((name): name is string => typeof name === "string")
      .map(toSnakeCase)
  );
}

/** Where a planned move's statements go in the file, in each direction. */
function placed(
  move: PlannedMove,
  target: MoveColumn,
  beside: Beside
): { up: Placed; down: Placed } {
  const forth = moveDataStatements(move, target);
  const back = moveDataStatements({ from: move.to, to: move.from }, target);
  const way = {
    up: [...forth.copy, ...forth.clearSource, ...beside.up],
    down: [...back.copy, ...back.clearSource, ...beside.undo, ...beside.down],
  };
  if (move.from.kind === "column") {
    // Into a group: copied before the column is dropped; back after the way down adds it again.
    return {
      up: { stops: forth.stop, first: way.up, last: [] },
      down: {
        stops: [...back.stop, ...beside.downStops],
        first: [],
        last: way.down,
      },
    };
  }
  if (move.to.kind === "column") {
    // Out of a group: copied after the column is added; back before the way down drops it.
    return {
      up: {
        stops: [...forth.stop, ...beside.stops],
        first: [],
        last: way.up,
      },
      down: { stops: back.stop, first: way.down, last: [] },
    };
  }
  // Between two groups, whose columns stand throughout.
  return {
    up: { stops: [], first: way.up, last: [] },
    down: { stops: [], first: way.down, last: [] },
  };
}

/**
 * What a move's statements carry beside its values: the media library's record of each use moved
 * with the field's path, both ways, and on the way back from a group, the containers the way in
 * made, removed again once empty (`emptiedContainers`).
 */
interface Beside {
  up: string[];
  down: string[];
  undo: string[];
  /** Stops on the way up: a required field's entries without a value, a unique one's repeats. */
  stops: string[];
  /** The first of them on the way back, where the column it restores is required. */
  downStops: string[];
}

function besideOf(
  move: PlannedMove,
  request: FieldMoveRequest,
  target: MoveColumn,
  args: {
    before: readonly FieldDefinition[];
    localized: boolean;
    mediaUses?: { kind: "collection" | "single"; slug: string };
    filledColumns?: readonly string[];
  }
): Beside {
  const uses = args.mediaUses;
  const { from, to } = move;
  // A field required where it moves out to needs a value on every entry of the database the file
  // runs on, unless the save fills the column first; one unique there needs no value held twice.
  const stops =
    from.kind === "json" && to.kind === "column"
      ? [
          ...((move.field as { required?: unknown }).required === true &&
          !(args.filledColumns ?? []).includes(to.column)
            ? missingValuesStop(target, from, to.column)
            : []),
          ...(builderColumnIsUnique(move.field)
            ? repeatedValuesStop(target, from, to.column)
            : []),
        ]
      : [];
  // The way back restores the definition before the save: its column is required again where
  // the field was, and the group is nullable where it was, whatever this save made of either.
  const downStops =
    from.kind === "column" &&
    to.kind === "json" &&
    rowFieldIsRequired(args.before, from.column)
      ? missingValuesStop(target, to, from.column)
      : [];
  const undo = to.kind === "json" ? emptiedOnTheWayBack(to, target, args) : [];
  return {
    up: uses
      ? [mediaUsePathStatement(target.dialect, uses, request.from, request.to)]
      : [],
    down: uses
      ? [mediaUsePathStatement(target.dialect, uses, request.to, request.from)]
      : [],
    undo,
    stops,
    downStops,
  };
}

/**
 * The containers the way in made, removed again on the way back (`emptiedContainers`), where the
 * group keeps all it holds in them. A group keeping its text for each language has that text on
 * the language table, read only while the group and each container inside it is an object, so one
 * with no keys of its own may still hold text, and every container stays. The language table is
 * not asked which of them do: another file of the same run, or a later save, may have taken the
 * group's column from it, and a statement naming it would then stop the way back. An entry that
 * had no group value is left with an empty one, which shows any text a language still keeps for it.
 *
 * Asked of the fields as declared, as the language table is built: a group inside one with no
 * name keeps its text in its own structure.
 */
function emptiedOnTheWayBack(
  to: Extract<StoragePlace, { kind: "json" }>,
  target: MoveColumn,
  args: Parameters<typeof besideOf>[3]
): string[] {
  const textBeside = args.before.some(
    field =>
      // First, as it answers no for a group with no name, which has none to compare.
      keepsTranslationsInside(field, args.localized) &&
      toSnakeCase(field.name) === to.column
  );
  if (textBeside) return [];
  return emptiedContainers(
    to,
    target,
    !rowFieldIsRequired(args.before, to.column, "group")
  );
}

/**
 * Whether the field on the row whose column is `column` (a group, with `kind`) is required, so its
 * column is never NULL.
 */
function rowFieldIsRequired(
  fields: readonly FieldDefinition[],
  column: string,
  kind?: "group"
): boolean {
  return fieldsStoredOnRow(fields).some(
    field =>
      (kind === undefined || field.type === kind) &&
      toSnakeCase(field.name) === column &&
      field.required === true
  );
}

/**
 * Refuses a move with no place in the file: into a group the same save creates, whose column the
 * file adds after it drops the field's, or out of one it deletes, whose column goes first.
 */
/**
 * Refuses a move that is not its field's own: a field keeps its name as it moves, so two moves
 * whose places were swapped, or one whose field the save also renames, would carry one field's
 * values into another's place. Each is a change of its own: the move, then the rename.
 */
function refuseUnbound(request: FieldMoveRequest): void {
  const name = request.from.at(-1) ?? "";
  if (request.to.at(-1) !== name) {
    throw refused(
      request,
      `${request.from.join(".")} moves to ${request.to.join(".")}, a field of another name. A field keeps its name as it moves: move it, then rename it in a later save.`
    );
  }
}

/**
 * Refuses two moves of fields of one name in the same save: with names kept, fields of one name
 * in different groups are told apart only by their paths, so a swap of their places would pass as
 * two moves. Saved one at a time, each move's field is the only one of its name.
 */
function refuseSameNames(moves: readonly FieldMoveRequest[]): void {
  const seen = new Set<string>();
  for (const request of moves) {
    const name = request.from.at(-1) ?? "";
    if (seen.has(name)) {
      throw refused(
        request,
        `Two fields named ${name} move in this save. Move each in a save of its own.`
      );
    }
    seen.add(name);
  }
}

/**
 * Refuses a move whose field's name another field also leaves its place with, or also arrives
 * with, in a save that gives that field no move of its own: which field moved where is not known
 * from the definitions. A rival that left would keep its values at a place nothing reads; a rival
 * that arrived could be handed values that belong to the field the move names.
 */
function refuseUnpairedNames(
  given: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
    moves: readonly FieldMoveRequest[];
  },
  renames: readonly { from: string; to: string }[]
): void {
  // A field the save renames leaves its place under one name and arrives under another, at the
  // top of the entity; no move takes either.
  const unrenamed = (side: "from" | "to") => {
    const names = new Set(renames.map(r => toSnakeCase(r[side])));
    return (each: { path: readonly string[] }) =>
      !(each.path.length === 1 && names.has(toSnakeCase(each.path[0])));
  };
  const sides = [
    {
      verb: "leaves its place",
      unpaired: fieldsThatLeft(given.before, given.after).filter(
        unrenamed("from")
      ),
      paired: new Set(given.moves.map(request => request.from.join("."))),
    },
    {
      verb: "arrives",
      unpaired: fieldsThatLeft(given.after, given.before).filter(
        unrenamed("to")
      ),
      paired: new Set(given.moves.map(request => request.to.join("."))),
    },
  ];
  for (const request of given.moves) {
    if (samePath(request.from, request.to)) continue;
    const name = request.from.at(-1) ?? "";
    // A move that changes the name is refused on its own (`refuseUnbound`), with that reason.
    if (request.to.at(-1) !== name) continue;
    for (const side of sides) {
      const rival = side.unpaired.find(
        each =>
          each.path.at(-1) === name && !side.paired.has(each.path.join("."))
      );
      if (rival === undefined) continue;
      throw refused(
        request,
        `Another field named ${name} (${rival.path.join(".")}) also ${side.verb} in this save, so which one moves here is not certain. Move ${name} in a save of its own.`
      );
    }
  }
}

/**
 * Refuses a move whose column the same save also renames: the copy and the rename would act on
 * one column. Renames name columns, so only a move's own columns are matched: a field moving
 * between groups has none.
 */
function refuseRenamedColumns(
  request: FieldMoveRequest,
  move: PlannedMove,
  renames: readonly { from: string; to: string }[]
): void {
  const columns = new Set(
    [move.from, move.to].flatMap(place =>
      place.kind === "column" ? [place.column] : []
    )
  );
  const renamed = renames.find(
    r => columns.has(toSnakeCase(r.from)) || columns.has(toSnakeCase(r.to))
  );
  if (renamed !== undefined) {
    throw refused(
      request,
      `${request.from.at(-1) ?? ""} is moved in this save and also renamed (${renamed.from} to ${renamed.to}). Move it first, then rename it in a later save.`
    );
  }
}

/**
 * Refuses an optional field made required as it moves into a group: the move carries each empty
 * value as a null the required field refuses, so the change waits for a save of its own.
 */
function refuseMadeRequired(
  request: FieldMoveRequest,
  move: PlannedMove,
  before: readonly FieldDefinition[]
): void {
  const required = (field: FieldDefinition | undefined) =>
    (field as { required?: unknown } | undefined)?.required === true;
  if (
    move.to.kind === "json" &&
    required(move.field) &&
    !required(placeOf(before, request.from)?.field)
  ) {
    throw refused(
      request,
      `${request.from.at(-1) ?? ""} is made required as it moves into a group. Move it first, then make it required in a later save.`
    );
  }
}

/**
 * Refuses a move whose group was another kind of field on the other side of the save: a JSON field
 * or a repeater of the same name keeps a value of its own there, which the group's statements
 * would leave or overwrite rather than carry.
 */
function refuseHoldersNotGroups(
  request: FieldMoveRequest,
  move: PlannedMove,
  fields: {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
  }
): void {
  // A name with no field on that side is a group the save makes or deletes, refused with its own
  // reason (`refuseUnplaceable`); here only one another kind of field holds.
  // Every container on the path, not only the outermost: a nested one changes kind as well.
  const otherKind = (
    list: readonly FieldDefinition[],
    path: readonly string[],
    column: string
  ): string | undefined =>
    path
      .slice(0, -1)
      .map((_, at) => path.slice(0, at + 1))
      .find(prefix => {
        const placed = placeOf(list, prefix);
        return placed !== null && placed.field.type !== "group";
      })
      ?.join(".") ??
    // A field of another kind on the group's column under another spelling (`seoMeta` beside
    // `seo_meta`): its JSON value stays in the column the group's statements write to.
    (columnHeldByOtherKind(list, column) ? path[0] : undefined);
  const into =
    move.to.kind === "json"
      ? otherKind(fields.before, request.to, move.to.column)
      : undefined;
  if (into !== undefined) {
    throw refused(
      request,
      `${into} was not a group before this save. Save it as a group first, then move the field into it.`
    );
  }
  const outOf =
    move.from.kind === "json"
      ? otherKind(fields.after, request.from, move.from.column)
      : undefined;
  if (outOf !== undefined) {
    throw refused(
      request,
      `${outOf} is not a group after this save. Move the field out first, then change ${outOf}.`
    );
  }
}

/** The admin settings that name a top-level field, as the definition file holds them. */
interface AdminReferences {
  useAsTitle?: string;
  defaultColumns?: readonly string[];
}

/**
 * Refuses moving into a group a top-level field the admin settings name: the definition file
 * holds them beside the fields and is read only where each names a top-level field, so the save
 * would leave it unreadable.
 */
function refuseNamedByAdmin(
  request: FieldMoveRequest,
  admin: AdminReferences | undefined
): void {
  if (request.from.length !== 1 || request.to.length === 1) return;
  const name = request.from[0] ?? "";
  const setting =
    admin?.useAsTitle === name
      ? "useAsTitle"
      : admin?.defaultColumns?.includes(name) === true
        ? "defaultColumns"
        : undefined;
  if (setting === undefined) return;
  throw refused(
    request,
    `${name} is named in the admin settings (${setting}), which name only top-level fields. Choose another field there first, then move ${name}.`
  );
}

/** A hook the entity's definition stores, as the stored-hook executor reads it. */
interface StoredHookReference {
  hookId: string;
  enabled: boolean;
  config: Readonly<Record<string, unknown>>;
}

/**
 * Refuses moving into a group a top-level field an enabled stored hook names, as the admin
 * settings' refusal does: the executor hands each hook its stored config as it stands, and the
 * hook reads and writes the entry's top-level keys by those names (auto-slug's `sourceField`), so
 * it would stop finding the field without saying so. A hook the executor does not know is skipped
 * there, and here.
 */
function refuseNamedByHook(
  request: FieldMoveRequest,
  hooks: readonly StoredHookReference[] | undefined
): void {
  if (request.from.length !== 1 || request.to.length === 1) return;
  const name = request.from[0] ?? "";
  for (const stored of hooks ?? []) {
    const hook = stored.enabled ? getPrebuiltHook(stored.hookId) : undefined;
    if (hook === undefined) continue;
    const setting = Object.keys(stored.config).find(
      key => stored.config[key] === name
    );
    if (setting === undefined) continue;
    throw refused(
      request,
      `${name} is named by the ${hook.name} hook (${setting}), which reads and writes only top-level fields. Update the hook first, then move ${name}.`
    );
  }
}

/** Whether a field on the row that is not a group keeps its values in `column`. */
function columnHeldByOtherKind(
  fields: readonly FieldDefinition[],
  column: string
): boolean {
  return fieldsStoredOnRow(fields).some(field => {
    const { name } = field as { name?: unknown };
    return (
      field.type !== "group" &&
      typeof name === "string" &&
      fieldProducesColumn(field) &&
      toSnakeCase(name) === column
    );
  });
}

/**
 * Refuses a move whose values are kept for each language that this save cannot carry: one inside a
 * container carrying its own `localized` flag, which keeps its whole value for each language
 * (`whole-group`, the earlier storage), always; and one whose text the translations table keeps
 * (`per-language`) where the road passes no translations to run its statements in.
 */
function refusePerLanguage(
  request: FieldMoveRequest,
  move: PlannedMove,
  translations: boolean
): void {
  if (move.languages === "shared") return;
  if (move.languages === "per-language" && translations) return;
  throw refused(
    request,
    `${request.from.at(-1) ?? "This field"}'s values are kept for each language, and moving it with them is not available yet for this kind of entity.`
  );
}

/**
 * Refuses, ahead of the steps that judge a save's translations table from its definitions, a move
 * of text kept for each language that the same save would leave in a table it changes around the
 * move (`refuseTextChangingBeside`): asked by a road before those steps, whose refusal of the same
 * save says less of why. A move refused for another reason is left to the planner, which tells it.
 */
export function refuseTranslatedMovesBeside(args: {
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
  moves: readonly FieldMoveRequest[];
  /** Whether the entity keeps its values per language. */
  localized: boolean;
}): void {
  const travelling = args.moves.filter(
    request => !samePath(request.from, request.to)
  );
  for (const request of travelling) {
    const checked = checkMove(args.before, args.after, request, {
      localized: args.localized,
    });
    if (!checked.ok || checked.move.languages !== "per-language") continue;
    refuseTextChangingBeside(request, checked.move, args, travelling);
  }
}

/**
 * Refuses a move of text kept for each language that the same save would leave in a translations
 * table it changes around the move: a group the field leaves or enters that also starts or stops
 * keeping other text for each language, whose column there both the move and the translations
 * table's own step would add or drop; or a place on the row kept unique within each language, whose
 * index would stand before the text arrives.
 */
function refuseTextChangingBeside(
  request: FieldMoveRequest,
  move: PlannedMove,
  args: Pick<
    Parameters<typeof planEntityMoves>[0],
    "before" | "after" | "localized"
  >,
  /** Every move of the save: a field another move brings or takes is not other text. */
  all: readonly FieldMoveRequest[]
): void {
  const named = label(move.field);
  if (move.to.kind === "column" && builderColumnIsUnique(move.field)) {
    throw refused(
      request,
      `${named} is unique where it moves to, within each language. Move it first, then make it unique in a later save.`
    );
  }
  const { before, after } = withoutMovedFields(
    { before: args.before, after: args.after },
    all
  );
  const groups = new Set(
    [request.from, request.to].flatMap(path =>
      path.length > 1 ? [path[0]] : []
    )
  );
  for (const name of groups) {
    const was = placeOf(before, [name])?.field;
    const is = placeOf(after, [name])?.field;
    if (was === undefined || is === undefined) continue;
    if (
      keepsTranslationsInside(was, args.localized) !==
      keepsTranslationsInside(is, args.localized)
    ) {
      throw refused(
        request,
        `${label(is)} also starts or stops keeping other text for each language in this save. Save that change first, then move ${named}.`
      );
    }
  }
}

function refuseUnplaceable(
  request: FieldMoveRequest,
  move: PlannedMove,
  columns: { before: Set<string>; after: Set<string> }
): void {
  if (move.to.kind === "json" && !columns.before.has(move.to.column)) {
    throw refused(
      request,
      "The group this field moves into is new in this save. Save the new group first, then move the field into it."
    );
  }
  // A column another field holds on the far side: the field deleted beside a move out onto its
  // column, whose values the copy would leave on every entry without one to carry, or one added
  // beside a move in, which would show the moved field's values as its own.
  if (move.to.kind === "column" && columns.before.has(move.to.column)) {
    throw refused(
      request,
      "The column this field moves to still holds another field before this save. Save that change first, then move the field."
    );
  }
  if (move.from.kind === "column" && columns.after.has(move.from.column)) {
    throw refused(
      request,
      "The column this field moves from is taken by another field in this save. Move the field first, then add the other one."
    );
  }
  if (move.from.kind === "json" && !columns.after.has(move.from.column)) {
    throw refused(
      request,
      "The group this field moves out of is deleted in this save. Move the field out first, then delete the group."
    );
  }
}

/** Whether `outer` is `inner` or a group above it. */
const reaches = (outer: readonly string[], inner: readonly string[]): boolean =>
  outer.length <= inner.length &&
  outer.every((segment, at) => segment === inner[at]);

/**
 * Refuses moves that reach the same field: a group and a field inside it, or one field twice.
 * Each move's statements copy and then clear, so one clearing a place another still copies from
 * would strand that value; saved apart, each keeps its values.
 */
function refuseOverlapping(moves: readonly FieldMoveRequest[]): void {
  for (const [at, one] of moves.entries()) {
    for (const other of moves.slice(at + 1)) {
      const overlaps =
        reaches(one.from, other.from) ||
        reaches(other.from, one.from) ||
        reaches(one.to, other.to) ||
        reaches(other.to, one.to);
      if (overlaps) {
        throw refused(
          other,
          "This save moves a group and a field inside it, or one field twice. Save each move on its own."
        );
      }
    }
  }
}

/**
 * Refuses a field moved inside its own place, one path holding the other (`g.a` to `g.a.a`, or
 * back): the group made there, or taken away, would replace the value in the group's JSON before
 * the copy reads it. Asked before the paths are matched, so the person is told what to do.
 */
function refuseInsideOwnPlace(request: FieldMoveRequest): void {
  if (
    !reaches(request.from, request.to) &&
    !reaches(request.to, request.from)
  ) {
    return;
  }
  const name = request.from.at(-1) ?? request.from.join(".");
  throw refused(
    request,
    `${name} cannot be moved from ${request.from.join(".")} to ${request.to.join(".")}, inside its own place: the group there would replace its value before the value is copied. Move ${name} somewhere else first, then into its new place in a later save.`
  );
}

/**
 * Refuses a move the save's fields do not show: a field still at the place it moves from, or one
 * already at the place it moves to. A move is the request's word for which field went where, so
 * one naming another field would copy that field's values over the wrong place.
 */
function refuseUnmatched(
  before: readonly FieldDefinition[],
  after: readonly FieldDefinition[],
  request: FieldMoveRequest
): void {
  if (
    placeOf(after, request.from) !== null ||
    placeOf(before, request.to) !== null
  ) {
    throw refused(
      request,
      `The move from ${request.from.join(".")} to ${request.to.join(".")} does not match the save's fields: a field is still at the first place, or was already at the second.`
    );
  }
}

/** The moved field's column on `table`: its kind, and its type as the dialect declares it. */
function moveColumn(
  move: PlannedMove,
  table: string,
  dialect: SupportedDialect,
  builtBy: ColumnOrigin
): MoveColumn {
  const descriptor = getColumnDescriptor(move.field, dialect, builtBy);
  return {
    table,
    dialect,
    kind: classifyFieldKind(move.field, builtBy),
    columnType: descriptor?.dialectType ?? "text",
    ...(descriptor?.precision === undefined
      ? {}
      : { precision: descriptor.precision }),
    ...(descriptor?.scale === undefined ? {} : { scale: descriptor.scale }),
  };
}

/**
 * The statements a save's `moves` need, or the refusal of the first that cannot keep its values,
 * thrown before anything is written.
 */
export function planEntityMoves(given: {
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
  moves: readonly FieldMoveRequest[];
  /** The fields the save renames, by name: a moved field may not be one of them. */
  renames?: readonly { from: string; to: string }[];
  /** Whether the entity keeps its values per language. */
  localized: boolean;
  table: string;
  dialect: SupportedDialect;
  /**
   * What the entity is, which decides its table's own columns: a field group's table keeps its
   * parent's pointer and order and stores a many-to-many on its row, a Single's keeps no owner,
   * whichever generator made it.
   */
  kind: "collection" | "single" | "fieldGroup";
  /** Which generator made the table, which decides each field's column (`ColumnOrigin`). */
  builtBy?: ColumnOrigin;
  /** The entity's admin settings after the save, which name top-level fields. */
  admin?: AdminReferences;
  /** The hooks the entity's definition stores after the save, whose settings name fields. */
  hooks?: readonly StoredHookReference[];
  /** Whose record of media uses the moved fields' paths are kept in, where the entity has one. */
  mediaUses?: { kind: "collection" | "single"; slug: string };
  /** The columns the save fills before its copies (a `fill` answer), which need no stop. */
  filledColumns?: readonly string[];
  /**
   * Who uses each field group, by slug, so a move into or out of one is refused naming them
   * (`checkMove`). Absent, the refusal names the field group alone.
   */
  fieldGroupUsers?: MoveEntity["fieldGroupUsers"];
  /**
   * The entity's translations, which a move of text kept for each language runs in: its slug, its
   * default language and whether its translations rows carry a status. Absent, such a move is
   * refused, as it waits for a road that passes them.
   */
  translations?: { slug: string; defaultLocale?: string; status: boolean };
}): EntityMoves {
  const args = asStoredByRow(given);
  const result: EntityMoves = {
    up: nothingPlaced(),
    down: nothingPlaced(),
    movedColumns: [],
    refilledColumns: [],
    translationColumns: { added: [], dropped: [], sources: [] },
  };
  const columns = {
    before: rowColumns(args.before),
    after: rowColumns(args.after),
  };
  const system = systemColumnSets(args);
  // A field that keeps its path (moved into or out of a group with no name) keeps its place, so
  // its hint takes no part in the checks of the moves together either.
  const moves = args.moves.filter(
    request => !samePath(request.from, request.to)
  );
  refuseOverlapping(moves);
  refuseSameNames(moves);
  refuseUnpairedNames({ ...args, moves }, args.renames ?? []);
  // The moves of text kept for each language, placed together once every move is checked.
  const perLanguage: { move: PlannedMove; request: FieldMoveRequest }[] = [];
  for (const request of moves) {
    const move = checkedMove(request, args, columns, system, moves);
    if (move.languages === "per-language") {
      perLanguage.push({ move, request });
      continue;
    }
    // A field moving between places on one level (a group with no name) keeps its column, and
    // one whose group only changes its spelling (`seoMeta` to `seo_meta`) keeps its column and
    // key: a copy onto itself, then the clear of the place it left, would delete every value.
    if (move.from.kind === "column" && move.to.kind === "column") continue;
    if (sameJsonPlace(move.from, move.to)) continue;
    const target = moveColumn(
      move,
      args.table,
      args.dialect,
      args.builtBy ?? "collection"
    );
    const statements = placed(
      move,
      target,
      besideOf(move, request, target, args)
    );
    for (const way of ["up", "down"] as const) {
      result[way].stops.push(...statements[way].stops);
      result[way].first.push(...statements[way].first);
      result[way].last.push(...statements[way].last);
    }
    recordColumns(result, move, request, target);
  }
  placePerLanguage(result, perLanguage, args);
  return result;
}

/**
 * The save's moves of text kept for each language, placed together in `result` after its other
 * moves (`placeTranslatedMoves`), with the translations columns they add, drop and read from.
 * Nothing where there are none, or where the road passes no translations, which refuses them first.
 */
function placePerLanguage(
  result: EntityMoves,
  perLanguage: readonly { move: PlannedMove; request: FieldMoveRequest }[],
  args: Parameters<typeof planEntityMoves>[0]
): void {
  if (perLanguage.length === 0 || args.translations === undefined) return;
  const placedHere = placeTranslatedMoves(
    perLanguage.map(({ move }) => move),
    { before: args.before, after: args.after },
    {
      ...args.translations,
      table: args.table,
      dialect: args.dialect,
      builtBy: args.builtBy ?? "collection",
    }
  );
  for (const way of ["up", "down"] as const) {
    result[way].stops.push(...placedHere[way].stops);
    result[way].first.push(...placedHere[way].first);
    result[way].first.push(
      ...perLanguage.flatMap(({ request }) =>
        recordsMovedWith(
          args,
          way === "up" ? request : { from: request.to, to: request.from }
        )
      )
    );
  }
  result.translationColumns = {
    added: placedHere.added,
    dropped: placedHere.dropped,
    sources: [...new Set(perLanguage.map(({ move }) => move.from.column))],
  };
}

/**
 * The records a field's path names that move with it once its text has: the media library's
 * record of its uses, and the source text its translations were made from, both kept by the path
 * under a collection or Single. A field group's are kept under each entity that uses it, so none
 * are moved with it, as for a move of a value kept once.
 */
function recordsMovedWith(
  args: Pick<Parameters<typeof planEntityMoves>[0], "dialect" | "mediaUses">,
  move: FieldMoveRequest
): string[] {
  const subject = args.mediaUses;
  if (subject === undefined) return [];
  return [
    mediaUsePathStatement(args.dialect, subject, move.from, move.to),
    ...sourceTextPathStatements(args.dialect, subject, move.from, move.to),
  ];
}

/**
 * The planner's arguments with the fields as the table's row stores them: a field group's row keeps
 * a many-to-many as a list in a column of its own, where a collection keeps it in a junction table.
 */
function asStoredByRow<
  A extends {
    before: readonly FieldDefinition[];
    after: readonly FieldDefinition[];
    kind: "collection" | "single" | "fieldGroup";
  },
>(given: A): A {
  return given.kind === "fieldGroup"
    ? {
        ...given,
        before: asFieldGroupRow(given.before),
        after: asFieldGroupRow(given.after),
      }
    : given;
}

/** One requested move, checked against both definitions and refused before anything is written. */
function checkedMove(
  request: FieldMoveRequest,
  args: Parameters<typeof planEntityMoves>[0],
  columns: { before: Set<string>; after: Set<string> },
  system: { before: Set<string>; after: Set<string> },
  /** Every move of the save, whose fields a group's other text leaves out. */
  all: readonly FieldMoveRequest[]
): PlannedMove {
  refuseInsideOwnPlace(request);
  refuseUnbound(request);
  refuseNamedByAdmin(request, args.admin);
  refuseNamedByHook(request, args.hooks);
  refuseUnmatched(args.before, args.after, request);
  const checked = checkMove(args.before, args.after, request, {
    localized: args.localized,
    ...(args.fieldGroupUsers === undefined
      ? {}
      : { fieldGroupUsers: args.fieldGroupUsers }),
  });
  if (!checked.ok) throw refused(request, checked.message);
  const { move } = checked;
  refusePerLanguage(request, move, args.translations !== undefined);
  if (move.languages === "per-language") {
    refuseTextChangingBeside(request, move, args, all);
  }
  refuseHoldersNotGroups(request, move, args);
  refuseRenamedColumns(request, move, args.renames ?? []);
  refuseMadeRequired(request, move, args.before);
  refuseUnplaceable(request, move, columns);
  refuseSystemColumn(request, move, system);
  return move;
}

/**
 * A field group's fields as its row stores them, at every level: a many-to-many as the list
 * relationship it is there (`asRowBackedRelationFields`), every other field as it is.
 */
function asFieldGroupRow(
  fields: readonly FieldDefinition[]
): FieldDefinition[] {
  const rowBacked = asRowBackedRelationFields(
    fields as unknown as FieldConfig[]
  ) as unknown as FieldDefinition[];
  return rowBacked.map(field => {
    const { fields: children } = field as { fields?: unknown };
    return Array.isArray(children)
      ? {
          ...field,
          fields: asFieldGroupRow(children as FieldDefinition[]),
        }
      : field;
  });
}

/**
 * The system columns the table holds before the save and after it, `title` and `slug` among them
 * while no field takes their name, and `created_by` on a collection's alone. A field group's table
 * keeps its own columns (`_parent_id`, `_order`...), none a field can take, so no move onto or off
 * one of them is in question there. Asked of the entity's kind, not of the generator that made the
 * table: a code-first field group's table is a field group's all the same.
 */
function systemColumnSets(args: {
  before: readonly FieldDefinition[];
  after: readonly FieldDefinition[];
  dialect: SupportedDialect;
  kind: "collection" | "single" | "fieldGroup";
  builtBy?: ColumnOrigin;
}): { before: Set<string>; after: Set<string> } {
  const systemOf = (fields: readonly FieldDefinition[]): Set<string> =>
    args.kind === "fieldGroup"
      ? new Set()
      : new Set(
          systemColumnsForFields(fields, args.dialect, {
            builtBy: args.builtBy ?? "collection",
            isSingle: args.kind === "single",
          }).map(column => column.name)
        );
  return { before: systemOf(args.before), after: systemOf(args.after) };
}

/**
 * Refuses a move onto or off a column the table keeps for itself while no field takes its name,
 * such as `title` or `slug`. Out of a group onto one, every entry already holds its own value
 * there, which the copy would write over. Into a group off one, the table takes the column back
 * for itself, under the same name.
 */
function refuseSystemColumn(
  request: FieldMoveRequest,
  move: PlannedMove,
  system: { before: ReadonlySet<string>; after: ReadonlySet<string> }
): void {
  const name = request.from.at(-1) ?? "This field";
  if (move.to.kind === "column" && system.before.has(move.to.column)) {
    throw refused(
      request,
      `Every entry already keeps its own ${move.to.column} while no field is named ${move.to.column}, and moving ${name} there would write over it. Rename ${name} inside the group first, then move it out.`
    );
  }
  // The other way: a field leaving a column the table takes back for itself once no field is
  // named so. Its own values would then fill that column again, and the way back would turn them
  // into the field's type before the group's values reach it.
  if (move.from.kind === "column" && system.after.has(move.from.column)) {
    throw refused(
      request,
      `${name} leaves the ${move.from.column} column, which every entry keeps for its own ${move.from.column} once no field is named ${move.from.column}. Rename ${name} first, then move it into the group.`
    );
  }
}

/** Whether two places are one key of one JSON column, each read as the database stores it. */
function sameJsonPlace(a: StoragePlace, b: StoragePlace): boolean {
  return (
    a.kind === "json" &&
    b.kind === "json" &&
    a.column === b.column &&
    a.keys.length === b.keys.length &&
    a.keys.every((key, at) => key === b.keys[at])
  );
}

/** The column a move adds and fills from its group, or the one it drops into a group, recorded. */
function recordColumns(
  result: EntityMoves,
  move: PlannedMove,
  request: FieldMoveRequest,
  target: MoveColumn
): void {
  const { table } = target;
  const { from, to } = move;
  if (from.kind === "json" && to.kind === "column") {
    result.refilledColumns.push({
      table,
      column: to.column,
      field: request.to.join("."),
      required: (move.field as { required?: unknown }).required === true,
      unique: builderColumnIsUnique(move.field),
      kind: target.kind,
      columnType: target.columnType,
      ...(target.precision === undefined
        ? {}
        : { precision: target.precision }),
      ...(target.scale === undefined ? {} : { scale: target.scale }),
      source: { column: from.column, keys: from.keys },
    });
  }
  if (from.kind === "column" && to.kind === "json") {
    result.movedColumns.push({ table, column: from.column, into: to.column });
  }
}
