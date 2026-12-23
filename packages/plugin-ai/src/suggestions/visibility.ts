/**
 * Whether a suggestion's proposal shows nothing beyond what the caller's own
 * read of its field shows, judged by the field's configuration: a group's or
 * a list's configured child fields each have read rules of their own, so a
 * value for a child the read leaves out is hidden; any other field's value
 * (text, a number, JSON) is one value, readable whole by whoever may read the
 * field, whatever properties it holds.
 *
 * @module suggestions/visibility
 */
import {
  addressableFields,
  NextlyError,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

/**
 * How a field's value is judged: as one value, as a container of configured
 * child fields (each judged by its own shape), or as a container whose
 * children can't be read here (a component's), every key of which must be
 * one the caller's read shows.
 */
export type ValueShape =
  | { readonly kind: "value" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "fields";
      readonly children: ReadonlyMap<string, ValueShape>;
    };

const ONE_VALUE: ValueShape = { kind: "value" };
const UNKNOWN: ValueShape = { kind: "unknown" };

/** Field types whose value holds configured child fields under `fields`. */
const WITH_CHILD_FIELDS = new Set(["group", "repeater", "array"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One field's shape, from its configuration as the site records it. */
function shapeOfConfig(field: Record<string, unknown>): ValueShape {
  const type = field["type"];
  if (typeof type === "string" && WITH_CHILD_FIELDS.has(type)) {
    return { kind: "fields", children: childShapesOf(field["fields"]) };
  }
  return holdsComponent(field) ? UNKNOWN : ONE_VALUE;
}

/**
 * A container's children by name, each with its own shape, as core stores
 * them: a presentational group's fields sit beside their siblings, so they
 * are children here too.
 */
function childShapesOf(fields: unknown): Map<string, ValueShape> {
  const children = new Map<string, ValueShape>();
  for (const child of addressableFields(fields)) {
    if (isRecord(child) && typeof child["name"] === "string") {
      children.set(child["name"], shapeOfConfig(child));
    }
  }
  return children;
}

/** Whether a field holds a component's value, whose fields live in the components registry, not here. */
function holdsComponent(field: Record<string, unknown>): boolean {
  return (
    field["type"] === "component" ||
    field["type"] === "fieldGroup" ||
    field["component"] !== undefined ||
    field["components"] !== undefined
  );
}

/**
 * The configuration of `field` in `collection`, read from the collection's
 * record as the system reads it: what the site records of it, not its
 * content. Found among the fields core addresses at the entry's level, a
 * presentational group's included, as the run that proposed it found it;
 * undefined where the record doesn't list it.
 */
export async function fieldConfigOf(
  ctx: PluginRouteContext,
  collection: string,
  field: string
): Promise<Record<string, unknown> | undefined> {
  const record: unknown = await ctx.services.collections
    .getCollection(collection, {})
    .catch((error: unknown) => {
      if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
      throw error;
    });
  const fields = isRecord(record) ? record["fields"] : undefined;
  const config = addressableFields(fields).find(
    (each: unknown) => isRecord(each) && each["name"] === field
  );
  return isRecord(config) ? config : undefined;
}

/**
 * The shape of `field` in `collection`, from its configuration
 * ({@link fieldConfigOf}). A field the record doesn't list is judged as a
 * container of unknown children, the strictest reading.
 */
export async function fieldShapeOf(
  ctx: PluginRouteContext,
  collection: string,
  field: string
): Promise<ValueShape> {
  const config = await fieldConfigOf(ctx, collection, field);
  return config === undefined ? UNKNOWN : shapeOfConfig(config);
}

/**
 * Whether `proposed` shows nothing beyond `shown`, the caller's read of the
 * field, by `shape`: one value is shown whole; in a container, every key it
 * holds is one the read answers there, and each is judged by its own shape.
 * A list's rows are judged one by one, since a row's read rules see that
 * row alone: a proposed row against the read's rows with the same id (what
 * every one of them shows, since a repeater keeps the ids its rows declare
 * and two may share one), and a row with none (or one the read doesn't show)
 * against the keys every row of the read answers. Where the read holds nothing to judge a container by (an
 * empty list, no value) a proposal that adds keys is held back: it can't be
 * shown to be readable.
 */
export function shownWithin(
  proposed: unknown,
  shown: unknown,
  shape: ValueShape
): boolean {
  if (shape.kind === "value") return true;
  if (Array.isArray(proposed)) {
    if (!Array.isArray(shown)) return proposed.length === 0;
    const byId = shownRowsById(shown);
    const common = keysEveryRowShows(shown);
    return proposed.every(row => {
      const id = isRecord(row) ? row["id"] : undefined;
      const same =
        typeof id === "string" || typeof id === "number"
          ? byId.get(String(id))
          : undefined;
      // Rows sharing the id are all it could be: it may show only what every
      // one of them shows, never what the last of them happens to.
      return shownWithin(
        row,
        same === undefined ? common : shownByEvery(same),
        shape
      );
    });
  }
  if (isRecord(proposed)) {
    if (!isRecord(shown)) return Object.keys(proposed).length === 0;
    return Object.entries(proposed).every(
      ([key, value]) =>
        Object.hasOwn(shown, key) &&
        shownWithin(value, shown[key], childShape(shape, key))
    );
  }
  return true;
}

/** The shape of a container's key: its configured child's, else unknown. */
function childShape(shape: ValueShape, key: string): ValueShape {
  return shape.kind === "fields"
    ? (shape.children.get(key) ?? UNKNOWN)
    : UNKNOWN;
}

/**
 * The read's rows by their id, every row holding each, for a proposed row to
 * be judged against its own: a repeater keeps the ids its rows declare, so
 * one id may name several rows.
 */
function shownRowsById(
  rows: readonly unknown[]
): Map<string, Record<string, unknown>[]> {
  const byId = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = row["id"];
    if (typeof id === "string" || typeof id === "number") {
      const key = String(id);
      byId.set(key, [...(byId.get(key) ?? []), row]);
    }
  }
  return byId;
}

/**
 * What every row of a list's read shows, at every depth: what a proposed row
 * no row of the read speaks for may hold. A key one row's rules leave out,
 * at its top or inside a group or a list it holds, is not in it, so a value
 * for it can't be shown to be readable in a new row.
 */
function keysEveryRowShows(rows: readonly unknown[]): unknown {
  return shownByEvery(rows);
}

/**
 * What every one of `values` shows: of objects, the keys all of them hold,
 * each with what all of their values show; of lists, their rows taken
 * together, as one list's are; of plain values, the first, which is judged
 * as one value; and of values of different kinds, nothing.
 */
function shownByEvery(values: readonly unknown[]): unknown {
  if (values.length === 0) return undefined;
  if (values.every(isRecord)) {
    const records = values as Record<string, unknown>[];
    const [first, ...rest] = records;
    const common: Record<string, unknown> = {};
    for (const key of Object.keys(first ?? {})) {
      if (rest.every(record => Object.hasOwn(record, key))) {
        common[key] = shownByEvery(records.map(record => record[key]));
      }
    }
    return common;
  }
  if (values.every(Array.isArray)) return (values as unknown[][]).flat();
  if (values.some(value => isRecord(value) || Array.isArray(value))) {
    return undefined;
  }
  return values[0];
}
