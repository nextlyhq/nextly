/**
 * What a field's column, and its table, carry that depends on the column, judged for a type change
 * before any statement runs, on each database: the default, the indexes and unique keys, the keys
 * (another table's that point at it included), checks, triggers, views, generated columns and
 * policies that read it, and its collation and character set.
 *
 * Asked of the repair command's plan for converting a column (`buildColumnConversion`), which
 * reads the live table and says what the new type cannot keep, so a repair and a type change name
 * the same element for the same reason. Three things a type change answers its own way:
 *
 * - **A unique key** is weighed by the pair's own conversion rule, not by the database's cast:
 *   it is kept where the new column treats two converted values as equal exactly when the old one
 *   treated the values they came from as equal. Two values the rule makes one are the values'
 *   own judgement (`repeated`); here it is the column's way of comparing them. SQLite keeps JSON
 *   as text, so its index would compare each value's writing where the old column compared the
 *   value; PostgreSQL's `jsonb` compares strings exactly, which a text under a nondeterministic
 *   collation did not. MySQL's JSON column takes no unique index, and its TEXT column one only on a
 *   prefix, which the plan says itself.
 * - **The field's default** is converted by the pair's rule, as a stored value would be: one the
 *   rule would lose or block blocks the change.
 * - **What the field's own type sets and the pair removes** is part of the change, named and never
 *   blocking: a relationship's foreign key once it keeps several targets as a list, a one-to-one's
 *   uniqueness, and a list's plain index.
 *
 * A character set or collation the new type has no place for is named as not carried, and blocks
 * nothing: no stored value depends on it.
 *
 * @module domains/schema/value-conversion/type-change/column-carries
 */
import { sql } from "drizzle-orm";

import { builderColumnIsUnique } from "../../field-rules";
import { SchemaOwnersRepository } from "../../ownership/schema-owners-repository";
import { querySqlRows } from "../../pipeline/classifier/count-helpers";
import type { TableSpec } from "../../pipeline/diff/types";
import { buildColumnConversion } from "../../repair-columns/conversion";
import type { CannotCarry } from "../../repair-columns/conversion/types";
import type { ColumnState } from "../../repair-columns/types";
import type { SupportedDialect } from "../../services/field-column-descriptor";
import {
  indexNameForColumn,
  uniqueIndexNameForColumn,
} from "../../services/index-name";

import { decodeStored } from "./decode-stored";
import type { FieldTypeChange } from "./field-type-changes";
import { judgeValue } from "./judge";

/** One element the new type cannot keep, which blocks the change. */
export interface CarriedBlock {
  /** What it is: a default, an index, a key, a check, a trigger, a view, a collation. */
  property: string;
  /** Its name, or the field's for its default. */
  name: string;
  /** Who holds it: the field itself, a plugin, the app, or no owner Nextly records. */
  owner: string;
  /** Why the new type cannot keep it, in plain words. */
  reason: string;
  /** What its owner can change so that the field's type can change. */
  ownerCan: string;
}

/** One element the change does not carry, which is named and blocks nothing. */
export interface CarriedNote {
  property: string;
  name: string;
  /** What the change does to it. */
  outcome: "not carried" | "removed with the change";
}

/** What one changed column carries: what blocks the change, and what it only names. */
export interface WhatTheColumnCarries {
  blocks: CarriedBlock[];
  notes: CarriedNote[];
}

/** Nothing carried that the change affects. */
export const CARRIES_NOTHING: WhatTheColumnCarries = { blocks: [], notes: [] };

/** How a refusal names a field's own element's owner. */
const THE_FIELD = "the field";

/** How a refusal names an element no registry row and no field accounts for. */
const NO_RECORDED_OWNER = "no owner Nextly records";

/**
 * The field's default the change carries over, judged by the pair's rule: a default the save
 * keeps as it was is converted as a stored value would be, so one the rule would lose or block
 * blocks the change. A save that gives the field another default, or none, carries nothing: the
 * new default is the new field's own, held to its own rules. Null where nothing blocks.
 */
export function carriedDefaultBlock(
  change: FieldTypeChange
): CarriedBlock | null {
  const before = change.from.defaultValue;
  const after = change.to.defaultValue;
  if (before === undefined || before === null) return null;
  if (typeof before === "function") return null;
  if (JSON.stringify(after) !== JSON.stringify(before)) return null;
  const verdict = judgeValue(
    change.fromType,
    change.toType,
    decodeStored(change.fromType, {
      text: storedWritingOf(before),
      exactReal: null,
    })
  );
  if (verdict.outcome !== "lost" && verdict.outcome !== "blocked") {
    return null;
  }
  const written = JSON.stringify(before);
  return {
    property: "default",
    name: change.to.name,
    owner: THE_FIELD,
    reason:
      verdict.outcome === "lost"
        ? `its default ${written} would be lost converting to ${change.to.type}`
        : `its default ${written} cannot be held by ${change.to.type}`,
    ownerCan: `give the field a default ${change.to.type} holds, or none`,
  };
}

/** A default as a column would store it: a text as it is, anything else as its JSON. */
function storedWritingOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The unique keys over one column, by name, as the live table holds them. */
export function uniqueKeysOn(
  table: TableSpec | undefined,
  column: string
): string[] {
  const named = column.toLowerCase();
  return (table?.indexes ?? [])
    .filter(
      index =>
        index.unique &&
        index.expression === undefined &&
        index.columns.some(c => c.toLowerCase() === named)
    )
    .map(index => index.name);
}

/** The collation a column compares by, and whether it compares characters as they are. */
export interface ColumnCollation {
  name: string;
  deterministic: boolean;
}

/**
 * The unique keys over the column the pair's own rule cannot keep, on `dialect`: where the new
 * column would compare two converted values otherwise than the old one compared the values they
 * came from. MySQL's own refusals (no unique index on JSON, a prefix only on TEXT) come from the
 * repair plan; these are the comparisons no plan of a cast can see.
 */
export function uniqueKeyBlocks(
  change: FieldTypeChange,
  dialect: SupportedDialect,
  keys: readonly string[],
  collation: ColumnCollation | undefined
): CarriedBlock[] {
  if (keys.length === 0) return [];
  const becomesJson =
    change.toType.family === "json" && change.fromType.family !== "json";
  if (!becomesJson) return [];
  const reason =
    dialect === "sqlite"
      ? "SQLite keeps JSON as text, so the unique index would compare each value's writing where it compared the value: two writings of one value would both be held"
      : dialect === "postgresql" &&
          collation !== undefined &&
          !collation.deterministic
        ? `the column's collation ${collation.name} treats different characters as equal, and jsonb compares strings exactly, so the unique index would hold apart values it held as one`
        : null;
  if (reason === null) return [];
  return keys.map(name => ({
    property: "unique index",
    name,
    owner: NO_RECORDED_OWNER,
    reason,
    ownerCan:
      "drop the unique setting before changing the type, or keep the field's type",
  }));
}

/**
 * Whether a relationship keeping one id stops keeping one: its column keeps a list of ids, a
 * reference naming its collection, or another type, so the foreign key one id was keyed by goes.
 */
function keepsOneIdNoMore(change: FieldTypeChange): boolean {
  const { fromType: from, toType: to } = change;
  return (
    from.family === "relationship" &&
    from.relation?.kept === "one" &&
    (to.family !== "relationship" || to.relation?.kept !== "one")
  );
}

/**
 * Whether the plan's element is the field's own, set by its type and removed by the pair itself,
 * so it is named and does not block: a relationship's foreign key once it keeps its targets as a
 * list, the uniqueness of a one-to-one that stops being one, and a list's plain index.
 */
export function removedWithTheChange(
  change: FieldTypeChange,
  element: CannotCarry,
  live: {
    foreignKeys: ReadonlySet<string>;
    uniqueKeys: ReadonlySet<string>;
    /** The plain index Nextly gives the field's column (`indexNameForColumn`). */
    ownIndex?: string;
  }
): boolean {
  const to = change.toType;
  const toList = to.family === "list" || to.relation?.kept === "list";
  if (keepsOneIdNoMore(change)) {
    // Its key, and the index that serves it (MySQL names the two alike) or that its column was
    // given for joins (`indexNameForColumn`): another owner's index on the column still blocks.
    if (element.property === "key" && live.foreignKeys.has(element.name)) {
      return true;
    }
    if (
      element.property === "index" &&
      (live.foreignKeys.has(element.name) ||
        live.ownIndex?.toLowerCase() === element.name.toLowerCase())
    ) {
      return true;
    }
  }
  // A one-to-one's uniqueness is its own (`builderColumnIsUnique`), and goes once it is one no more.
  if (
    change.from.type === "relationship" &&
    builderColumnIsUnique(change.from) &&
    !builderColumnIsUnique(change.to) &&
    live.uniqueKeys.has(element.name)
  ) {
    return true;
  }
  return toList && element.property === "index";
}

/**
 * Who holds each element on `table`, by name: the field's own index and unique index, then the
 * rows `nextly_schema_owners` records for elements a plugin or the app added. A database whose
 * registry has not been created yet records none.
 */
export async function ownersOn(
  db: unknown,
  dialect: SupportedDialect,
  table: string,
  column: string,
  registryExists: boolean
): Promise<(name: string) => string> {
  const own = new Set([
    uniqueIndexNameForColumn(table, column).toLowerCase(),
    indexNameForColumn(table, column).toLowerCase(),
  ]);
  const recorded = new Map<string, string>();
  if (registryExists) {
    for (const row of await new SchemaOwnersRepository(db, dialect).read([
      table,
    ])) {
      const kind = row.elementKind ?? "table";
      if (kind === "table" || !row.elementName) continue;
      recorded.set(
        row.elementName.toLowerCase(),
        row.ownerKind === "app" ? "the app" : `the plugin '${row.ownerId}'`
      );
    }
  }
  return name =>
    recorded.get(name.toLowerCase()) ??
    (own.has(name.toLowerCase()) ? THE_FIELD : NO_RECORDED_OWNER);
}

/**
 * A PostgreSQL text column's collation, and whether it is deterministic. Undefined on the other
 * databases, which have no nondeterministic collation, and where the column takes none.
 */
export async function columnCollationOf(
  db: unknown,
  dialect: SupportedDialect,
  table: string,
  column: string
): Promise<ColumnCollation | undefined> {
  if (dialect !== "postgresql") return undefined;
  const [row] = await querySqlRows<{ name: unknown; deterministic: unknown }>(
    db,
    dialect,
    sql`SELECT c.collname AS name, c.collisdeterministic AS deterministic FROM pg_attribute a JOIN pg_collation c ON c.oid = a.attcollation WHERE a.attrelid = to_regclass(${`"${table}"`}) AND a.attname = ${column}`
  );
  if (row === undefined || typeof row.name !== "string") return undefined;
  return {
    name: row.name,
    deterministic: row.deterministic !== false && row.deterministic !== "f",
  };
}

/** What `whatTheColumnCarries` is asked of one changed column. */
export interface CarriedColumn {
  db: unknown;
  dialect: SupportedDialect;
  table: string;
  column: string;
  change: FieldTypeChange;
  /** The table as the database holds it, read once for the judgement of its values. */
  live: TableSpec | undefined;
  /** The column the new field's type is kept in: its type and nullability. */
  to: ColumnState;
  /** Whether `nextly_schema_owners` exists on this database, to read the owners it records. */
  registryExists: boolean;
}

/**
 * Everything `args.column` carries that the change affects: what blocks it, by the repair plan of
 * converting the column, the unique keys the pair's rule weighs and the default it carries over;
 * and what it only names, the collation or character set the new type has no place for and what
 * the pair itself removes. Reads the live table for the plan once per changed column.
 */
export async function whatTheColumnCarries(
  args: CarriedColumn
): Promise<WhatTheColumnCarries> {
  const { change, live } = args;
  const spec = live?.columns.find(
    c => c.name.toLowerCase() === args.column.toLowerCase()
  );
  const keys = uniqueKeysOn(live, args.column);
  const ownerOf = await ownersOn(
    args.db,
    args.dialect,
    args.table,
    args.column,
    args.registryExists
  );
  const blocks: CarriedBlock[] = [];
  const notes: CarriedNote[] = [];
  const fromDefault = carriedDefaultBlock(change);
  if (fromDefault !== null) blocks.push(fromDefault);
  if (spec !== undefined) {
    const from: ColumnState = {
      type: spec.type,
      nullable: spec.nullable,
      ...(spec.typeModifier !== undefined
        ? { typeModifier: spec.typeModifier }
        : {}),
    };
    const plan = await buildColumnConversion(args.db, {
      dialect: args.dialect,
      table: args.table,
      column: args.column,
      from,
      to: args.to,
      equalityJudged: true,
    });
    const liveSets = {
      foreignKeys: new Set(
        (live?.foreignKeys ?? [])
          .filter(fk =>
            fk.columns.some(c => c.toLowerCase() === args.column.toLowerCase())
          )
          .map(fk => fk.name)
      ),
      uniqueKeys: new Set(keys),
      ownIndex: indexNameForColumn(args.table, args.column),
    };
    for (const element of plan.cannotCarry) {
      if (removedWithTheChange(change, element, liveSets)) {
        notes.push({
          property: element.property,
          name: element.name,
          outcome: "removed with the change",
        });
        continue;
      }
      // Named as what it is to the person: a unique key is the unique index their setting made.
      const property =
        liveSets.uniqueKeys.has(element.name) &&
        (element.property === "index" || element.property === "key")
          ? "unique index"
          : element.property;
      const owner = ownerOf(element.name);
      blocks.push({
        property,
        name: element.name,
        owner,
        reason: element.reason,
        ownerCan: typeChangeFix(property, owner),
      });
    }
    // A relationship that stops keeping one id loses its own foreign key whatever the plan asks
    // of the column (SQLite and MySQL keep the column's affinity or type for it), so each key the
    // live table holds on the column is named, once.
    if (keepsOneIdNoMore(change)) {
      const named = new Set(notes.map(note => note.name));
      for (const key of liveSets.foreignKeys) {
        if (named.has(key)) continue;
        notes.push({
          property: "key",
          name: key,
          outcome: "removed with the change",
        });
      }
    }
    for (const property of plan.notCarried) {
      notes.push({
        property:
          property.property === "characterSet"
            ? "character set"
            : property.property,
        name: property.value,
        outcome: "not carried",
      });
    }
  }
  const collation =
    keys.length > 0 && change.toType.family === "json"
      ? await columnCollationOf(args.db, args.dialect, args.table, args.column)
      : undefined;
  for (const block of uniqueKeyBlocks(change, args.dialect, keys, collation)) {
    const owner = ownerOf(block.name);
    blocks.push({
      ...block,
      owner,
      ownerCan: typeChangeFix(block.property, owner),
    });
  }
  return { blocks, notes };
}

/**
 * What the person can do about one element so the field's type can change, by who holds it: the
 * field's own setting is theirs to turn off, another owner's element is that owner's to change,
 * and one no owner records needs a migration written by hand. Keeping the type is always open.
 */
export function typeChangeFix(property: string, owner: string): string {
  if (owner === THE_FIELD) {
    return property === "unique index"
      ? "turn off Unique first, or keep the field's type"
      : property === "index"
        ? "turn off the field's Index setting first, or keep its type"
        : "change the field's setting first, or keep its type";
  }
  if (owner === NO_RECORDED_OWNER) {
    return "drop or change it in a migration written by hand first (nextly migrate:create --blank), or keep the field's type";
  }
  return `ask ${owner} to drop or change it first, or keep the field's type`;
}

/** The sentence a refusal gives for one blocking element. */
export function carriedBlockSentence(block: CarriedBlock): string {
  const owner =
    block.owner === THE_FIELD ? "the field's own" : `held by ${block.owner}`;
  return `Its ${block.property} '${block.name}' (${owner}) can't be kept: ${block.reason}. To change the type, ${block.ownerCan}.`;
}

/** The line a review gives for one element the change only names. */
export function carriedNoteLine(field: string, note: CarriedNote): string {
  return `Field '${field}': its ${note.property} '${note.name}' is ${note.outcome}.`;
}
