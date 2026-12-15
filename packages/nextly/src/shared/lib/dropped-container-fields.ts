/**
 * The fields a write drops with what holds them, for a field type that asked
 * to judge its value being emptied (`PluginFieldType.validateEmpty`).
 *
 * A repeater's rows and a group are written whole, and validation walks only
 * what a write sends: a row it leaves out, a group it clears, a row or group
 * written without the field, or a row of a repeater inside a row it keeps,
 * takes the field's stored value away without its validator ever running. Such
 * a type is told of each one here, as a write emptying the field is told of
 * it, with the value the newest stored form held there.
 *
 * The stored containers are read once for the whole write, on the write's own
 * connection (inside its transaction where it has one), and only where the
 * write sends a container holding such a field. Rows are matched by their id,
 * so a row a write moves is kept, not dropped. A container that can't be read
 * is reported as such, so the type refuses what it can't judge.
 *
 * @module shared/lib/dropped-container-fields
 */
import { isDeepStrictEqual } from "node:util";

import { getFieldType } from "../../domains/schema/field-types/field-type-registry";
import type {
  PluginDroppedValue,
  PluginStoredValue,
} from "../../plugins/contributions";

import { storedAtThisLevel } from "./field-level-registry";

/** A field as the walk reads it: the validation pass's own shape. */
interface ContainedField {
  readonly name?: string;
  readonly type: string;
  readonly fields?: readonly ContainedField[];
}

/** A field a write drops, where it was, and what it held. */
export interface DroppedField<F extends ContainedField = ContainedField> {
  readonly field: F;
  readonly path: string;
  readonly dropped: PluginDroppedValue;
}

/** The stored containers, by top-level name, or `unreadable` where a read was refused. */
export type StoredContainers =
  | ReadonlyMap<string, PluginStoredValue>
  | "unreadable";

type Values = Record<string, unknown>;

const UNREADABLE: PluginDroppedValue = { readable: false };

/** Whether the field's type asked to judge its value being emptied. */
function judgesEmptying(field: ContainedField): boolean {
  const type = getFieldType(field.type);
  return type?.validateEmpty === true && type.validate !== undefined;
}

/** The fields at a level, through unnamed groups that store theirs there. */
function atLevel(fields: readonly ContainedField[]): ContainedField[] {
  const found: ContainedField[] = [];
  for (const field of fields) {
    if (field.name) found.push(field);
    else if (field.fields && storedAtThisLevel(field)) {
      found.push(...atLevel(field.fields));
    }
  }
  return found;
}

/** Whether `field` is a repeater or group holding, at any depth, a field judging its emptying. */
function holdsJudged(field: ContainedField): boolean {
  if (field.type !== "repeater" && field.type !== "group") return false;
  return atLevel(field.fields ?? []).some(
    inner => judgesEmptying(inner) || holdsJudged(inner)
  );
}

function isValues(value: unknown): value is Values {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
 * The top-level containers a write sends that hold a field judging its
 * emptying: the names one stored read is asked for. None, and nothing is read.
 */
export function watchedContainers(
  data: Values,
  fields: readonly ContainedField[]
): string[] {
  return atLevel(fields)
    .filter(field => holdsJudged(field) && Object.hasOwn(data, field.name!))
    .map(field => field.name!);
}

/**
 * Every field judging its emptying that the write drops, read against the
 * stored containers `watchedContainers` named.
 */
export function droppedFields<F extends ContainedField>(
  data: Values,
  fields: readonly F[],
  stored: StoredContainers
): DroppedField<F>[] {
  const out: DroppedField[] = [];
  for (const field of atLevel(fields)) {
    const name = field.name!;
    if (!holdsJudged(field) || !Object.hasOwn(data, name)) continue;
    if (stored === "unreadable") {
      unreadableIn(field, name, out);
      continue;
    }
    const held = stored.get(name);
    if (held?.kind !== "value") continue;
    containerDrops(field, data[name], parsed(held.value), name, out);
  }
  return out as DroppedField<F>[];
}

/** What a written container drops of the stored one at `path`. */
function containerDrops(
  container: ContainedField,
  written: unknown,
  stored: unknown,
  path: string,
  out: DroppedField[]
): void {
  const fields = container.fields ?? [];
  if (container.type === "group") {
    if (!isValues(stored)) return;
    if (isValues(written)) levelDrops(fields, written, stored, path, out);
    else everythingIn(fields, stored, path, out);
    return;
  }
  if (!Array.isArray(stored)) return;
  const rows = Array.isArray(written) ? written : [];
  stored.forEach((row, index) => {
    if (!isValues(row)) return;
    const at = rows.findIndex(kept => sameRow(kept, row));
    if (at === -1) everythingIn(fields, row, `${path}[${index}]`, out);
    else levelDrops(fields, rows[at] as Values, row, `${path}[${at}]`, out);
  });
}

/**
 * Whether a written row is the stored one: by id where the stored row has
 * one, else only an identical row, so a row nothing can name counts as
 * dropped unless it is sent back as it was.
 */
function sameRow(written: unknown, stored: Values): boolean {
  if (!isValues(written)) return false;
  const id = stored.id;
  if (typeof id === "string" || typeof id === "number") {
    return String(written.id) === String(id);
  }
  return isDeepStrictEqual(written, stored);
}

/** What a written row or group drops of the stored one, field by field. */
function levelDrops(
  fields: readonly ContainedField[],
  written: Values,
  stored: Values,
  path: string,
  out: DroppedField[]
): void {
  for (const field of atLevel(fields)) {
    const name = field.name!;
    const at = `${path}.${name}`;
    // Sent: a judging field is judged by its own validator as written.
    if (Object.hasOwn(written, name)) {
      if (holdsJudged(field)) {
        containerDrops(field, written[name], parsed(stored[name]), at, out);
      }
      continue;
    }
    // Left out of a row or group written whole: dropped with what it held.
    dropsOf(field, parsed(stored[name]), at, out);
  }
}

/** Every judging field in a dropped row or group. */
function everythingIn(
  fields: readonly ContainedField[],
  stored: Values,
  path: string,
  out: DroppedField[]
): void {
  for (const field of atLevel(fields)) {
    dropsOf(field, parsed(stored[field.name!]), `${path}.${field.name!}`, out);
  }
}

/** One field dropped whole: itself if it judges its emptying, or what it holds. */
function dropsOf(
  field: ContainedField,
  stored: unknown,
  path: string,
  out: DroppedField[]
): void {
  if (judgesEmptying(field)) {
    // Nothing held, nothing dropped.
    if (!isEmpty(stored)) {
      out.push({ field, path, dropped: { readable: true, stored } });
    }
    return;
  }
  if (!holdsJudged(field)) return;
  if (field.type === "group") {
    if (isValues(stored)) everythingIn(field.fields ?? [], stored, path, out);
    return;
  }
  if (!Array.isArray(stored)) return;
  stored.forEach((row, index) => {
    if (isValues(row))
      everythingIn(field.fields ?? [], row, `${path}[${index}]`, out);
  });
}

/** Every judging field a container could hold, for one whose stored value can't be read. */
function unreadableIn(
  container: ContainedField,
  path: string,
  out: DroppedField[]
): void {
  const rows = container.type === "repeater" ? `${path}[]` : path;
  for (const field of atLevel(container.fields ?? [])) {
    const at = `${rows}.${field.name!}`;
    if (judgesEmptying(field))
      out.push({ field, path: at, dropped: UNREADABLE });
    else if (holdsJudged(field)) unreadableIn(field, at, out);
  }
}
