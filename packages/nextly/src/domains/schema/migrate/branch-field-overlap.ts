/**
 * What two branches both change among an entity's fields that its table's columns don't tell
 * (`overlapOf`). A group or a repeater is one column whatever fields are in it, so a move of a
 * field between two groups, or a field added inside one, changes no column, though a migration
 * moves the values there, or drops the column that holds them.
 *
 * Named are only changes whose files cannot run one after the other without losing values:
 *
 * - a field one branch moves that the other changes too: the second file finds nothing where the
 *   field was, and clears the place it goes to, or leaves the values where nothing reads them;
 * - a group or repeater one branch removes, or moves the last text out of, where the other changes
 *   what is inside: the column that goes holds the other's values.
 *
 * Different fields of one group are no change to the same thing, nor is a field both delete.
 *
 * @module domains/schema/migrate/branch-field-overlap
 */
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { keepsTranslationsInside } from "../../i18n/shared-structure";
import {
  everyField,
  fieldsThatLeft,
  moveCandidates,
} from "../field-moves/move-candidates";
import type { EntitySettingsRecord } from "../migrate-create/entity-settings";

import { recordedTablesOfEntities } from "./recorded-entity-tables";

type Path = readonly string[];

const keyOf = (path: Path) => path.join("\u0000");

/** Whether `path` is `at`, or inside it. */
const isWithin = (path: Path, at: Path) =>
  path.length >= at.length && at.every((name, index) => path[index] === name);

/** What a branch changes among one entity's fields. */
interface FieldChanges {
  /** Each field added, removed or given another type. */
  changed: Path[];
  /** Each field that stays and starts or stops keeping a value for each language. */
  reflagged: Path[];
  /** Each place a field of the branch's moves leaves or arrives at. */
  moved: Path[];
  /** Each group or repeater that is gone, or is another kind of field. */
  removed: Path[];
  /** Each group or repeater on the entity's row whose last text the branch moved out of it. */
  emptied: Path[];
}

/** The fields of one entity, and the table that keeps it. */
interface EntityFields {
  table: string;
  fields: readonly FieldDefinition[];
}

/** Each entity's fields as a snapshot records them, by its kind and slug. */
export type RecordedFields = ReadonlyMap<string, EntityFields>;

/** A branch of a history: the fields where it started from, and where it ends. */
export interface FieldSide {
  from: readonly RecordedFields[];
  end: RecordedFields;
}

/** The fields `entities` records, each entity's table among `tables`; none where it records none. */
export function recordedFieldsOf(
  entities: EntitySettingsRecord | undefined,
  tables: ReadonlySet<string>
): RecordedFields {
  return new Map(
    recordedTablesOfEntities(entities, tables).flatMap(
      ({ entity, table, settings }) =>
        table !== undefined && Array.isArray(settings.fields)
          ? [
              [
                entity,
                {
                  table,
                  fields: settings.fields as unknown as FieldDefinition[],
                },
              ] as const,
            ]
          : []
    )
  );
}

const innerOf = (field: FieldDefinition): readonly FieldDefinition[] => {
  const { fields } = field as { fields?: unknown };
  return Array.isArray(fields) ? (fields as FieldDefinition[]) : [];
};

const holdsFields = (field: FieldDefinition) =>
  Array.isArray((field as { fields?: unknown }).fields);

const localizedOf = (field: FieldDefinition): unknown =>
  (field as { localized?: unknown }).localized;

const keepsText = (field: FieldDefinition | undefined) =>
  field !== undefined && keepsTranslationsInside(field, true);

function changesBetween(
  before: readonly FieldDefinition[],
  after: readonly FieldDefinition[]
): FieldChanges {
  const now = new Map(
    everyField(after).map(({ path, field }) => [keyOf(path), field])
  );
  const was = everyField(before);
  const kept = was.flatMap(({ path, field }) => {
    const after = now.get(keyOf(path));
    return after === undefined ? [] : [{ path, field, after }];
  });
  const retyped = kept.filter(({ field, after }) => after.type !== field.type);
  const left = fieldsThatLeft(before, after);
  const moves = moveCandidates(before, after);
  return {
    changed: [...left, ...fieldsThatLeft(after, before), ...retyped].map(
      each => each.path
    ),
    reflagged: kept
      .filter(({ field, after }) => localizedOf(after) !== localizedOf(field))
      .map(each => each.path),
    moved: moves.flatMap(({ from, to }) => [from, to]),
    removed: [...left, ...retyped]
      .filter(each => holdsFields(each.field))
      .map(each => each.path),
    emptied: was
      .filter(
        ({ path, field }) =>
          path.length === 1 &&
          keepsText(field) &&
          now.has(keyOf(path)) &&
          !keepsText(now.get(keyOf(path))) &&
          moves.some(({ from }) => from.length > 1 && isWithin(from, path))
      )
      .map(each => each.path),
  };
}

/** What both `one` and `other` name, for a branch compared with more than one start. */
function inBoth(one: FieldChanges, other: FieldChanges): FieldChanges {
  const both = (mine: Path[], theirs: Path[]) => {
    const named = new Set(theirs.map(keyOf));
    return mine.filter(path => named.has(keyOf(path)));
  };
  return {
    changed: both(one.changed, other.changed),
    reflagged: both(one.reflagged, other.reflagged),
    moved: both(one.moved, other.moved),
    removed: both(one.removed, other.removed),
    emptied: both(one.emptied, other.emptied),
  };
}

/**
 * Whether the container at `at` of `end` holds a text that none of `added` being there, it would
 * not: one the branch put there.
 */
function gainsText(
  end: readonly FieldDefinition[],
  at: Path,
  added: readonly Path[]
): boolean {
  const names = new Set(added.map(keyOf));
  const kept = (field: FieldDefinition, path: Path): FieldDefinition[] => {
    if (names.has(keyOf(path))) return [field];
    const inner = innerOf(field).flatMap(child => {
      const { name } = child as { name?: unknown };
      // A group with no name is looked through: its fields are at the level it is on.
      return kept(child, typeof name === "string" ? [...path, name] : path);
    });
    return inner.length === 0 ? [] : [{ ...field, fields: inner }];
  };
  const container = everyField(end).find(
    each => keyOf(each.path) === keyOf(at)
  );
  return (
    container !== undefined &&
    kept(container.field, at).some(field => keepsText(field))
  );
}

/** The paths of `mine` that `theirs` changes too, each in a way no order of their files keeps. */
function clashes(
  mine: FieldChanges,
  theirs: FieldChanges,
  theirEnd: readonly FieldDefinition[]
): Path[] {
  const there = new Set(everyField(theirEnd).map(each => keyOf(each.path)));
  const changedInside = (at: Path) =>
    theirs.changed.filter(path => isWithin(path, at));
  const gone = [
    // Only what they leave in it can be lost with it: a field they delete there is gone as well.
    ...mine.removed.filter(
      at =>
        there.has(keyOf(at)) &&
        changedInside(at).some(
          path => path.length > at.length && there.has(keyOf(path))
        )
    ),
    ...mine.emptied.filter(
      at =>
        there.has(keyOf(at)) &&
        gainsText(theirEnd, at, [
          ...changedInside(at),
          ...theirs.reflagged.filter(path => isWithin(path, at)),
        ])
    ),
  ];
  const named = [
    ...gone,
    ...mine.moved.filter(at => changedInside(at).length > 0),
  ];
  // A group named whole says it for what is inside it.
  return named.filter(
    path => !gone.some(at => at.length < path.length && isWithin(path, at))
  );
}

/** What a branch changes in `entity`, or undefined where it was not there when the branch began. */
function changesOfSide(
  { from, end }: FieldSide,
  entity: string
): FieldChanges | undefined {
  const after = end.get(entity);
  if (after === undefined) return undefined;
  const changes = from.flatMap(each => {
    const before = each.get(entity);
    return before === undefined
      ? []
      : [changesBetween(before.fields, after.fields)];
  });
  return changes.length === 0 ? undefined : changes.reduce(inBoth);
}

/** What `one` and `other` both change among the fields of their entities, as `table.group.field`. */
export function fieldsBothChange(one: FieldSide, other: FieldSide): string[] {
  const shared = new Set<string>();
  for (const [entity, { table, fields: mine }] of one.end) {
    const theirs = other.end.get(entity)?.fields;
    const mineChanges = changesOfSide(one, entity);
    const theirChanges = changesOfSide(other, entity);
    if (!theirs || !mineChanges || !theirChanges) continue;
    for (const path of [
      ...clashes(mineChanges, theirChanges, theirs),
      ...clashes(theirChanges, mineChanges, mine),
    ]) {
      // A field on the row is a column, which the tables are compared by.
      if (path.length > 1 || holdsGroupAt(mine, theirs, path)) {
        shared.add([table, ...path].join("."));
      }
    }
  }
  return [...shared];
}

/** Whether a group or a repeater is at `path` on either side. */
function holdsGroupAt(
  one: readonly FieldDefinition[],
  other: readonly FieldDefinition[],
  path: Path
): boolean {
  return [...everyField(one), ...everyField(other)].some(
    each => keyOf(each.path) === keyOf(path) && holdsFields(each.field)
  );
}
