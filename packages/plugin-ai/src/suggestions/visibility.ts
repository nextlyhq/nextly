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
 * The shape of `field` in `collection`, read from the collection's record
 * as the system reads it: what the site records of it, not its content. A
 * field the record doesn't list is judged as a container of unknown
 * children, the strictest reading. Found among the fields core addresses at
 * the entry's level, a presentational group's included, as the run that
 * proposed it found it.
 */
export async function fieldShapeOf(
  ctx: PluginRouteContext,
  collection: string,
  field: string
): Promise<ValueShape> {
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
  return isRecord(config) ? shapeOfConfig(config) : UNKNOWN;
}

/**
 * Whether `proposed` shows nothing beyond `shown`, the caller's read of the
 * field, by `shape`: one value is shown whole; in a container, every key it
 * holds is one the read answers there, and each is judged by its own shape.
 * A list's rows are judged one by one, since a row's read rules see that
 * row alone: a proposed row against each of the read's rows with the same id
 * (a repeater keeps the ids its rows declare, and two may share one), and a
 * row with none (or one the read doesn't show) against each row of the read,
 * every one of them judged alone, at every depth. Where the read holds nothing to judge a container by (an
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
    return proposed.every(row => {
      const id = isRecord(row) ? row["id"] : undefined;
      const same =
        typeof id === "string" || typeof id === "number"
          ? byId.get(String(id))
          : undefined;
      // Every row it could be: those sharing its id, else every row of the
      // read. It may show only what each of them shows, each judged alone, so
      // what one row's rules show (at its top, or in a list it holds) never
      // lends anything to another's. With no row to judge it by, it can't be
      // shown to be readable.
      const candidates: readonly unknown[] = same ?? shown;
      return candidates.length === 0
        ? shownWithin(row, undefined, shape)
        : candidates.every(candidate => shownWithin(row, candidate, shape));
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
